import {
  CAPSULE_NAME,
  COMMANDER_NAME,
  ENDING_DETAILS,
  checkTerminalConditions,
  clampTelemetry,
  createInitialSubsystems,
  createInitialTelemetry,
  deriveCommanderMood,
  evaluateDeterministicVoiceTurn,
  applyDtmfCommand,
  getWelcomeGreeting
} from './missionStory.ts';
import {
  type CapsuleTelemetry,
  type CommanderMood,
  type ConversationRelayInbound,
  type ConversationRelayOutbound,
  type EndingId,
  type MissionHandoffPayload,
  type MissionSnapshot,
  type OpsFeedEvent,
  type SubsystemFlags,
  type TelemetrySample,
  type TranscriptEntry,
  type WireFrameLog,
  maskPhoneNumber,
  scrubString,
  serializeHandoffData
} from './protocol.ts';

export interface LlmAdapter {
  name: string;
  generateReply(input: {
    prompt: string;
    snapshot: MissionSnapshot;
    recentTranscript: TranscriptEntry[];
    signal?: AbortSignal;
  }): Promise<string | null>;
}

export interface EngineCallbacks {
  onOutboundFrame: (frame: ConversationRelayOutbound) => void;
  onOpsEvent?: (event: OpsFeedEvent) => void;
}

export interface EngineOptions {
  tokenDelayMs?: number;
  llmAdapter?: LlmAdapter | null;
}

function nowTimeLabel(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createEnvLlmAdapter(): LlmAdapter | null {
  const geminiKey = typeof process !== 'undefined' ? process.env?.GEMINI_API_KEY : undefined;
  const openAiKey = typeof process !== 'undefined' ? process.env?.OPENAI_API_KEY : undefined;
  const anthropicKey = typeof process !== 'undefined' ? process.env?.ANTHROPIC_API_KEY : undefined;

  if (geminiKey) {
    return {
      name: 'gemini-2.5-flash',
      async generateReply({ prompt, snapshot, signal }) {
        const system = [
          `You are ${COMMANDER_NAME} aboard ${CAPSULE_NAME}.`,
          `Telemetry: O2 ${snapshot.telemetry.oxygenPct}%, Bus ${snapshot.telemetry.busVolts}V, RCS ${snapshot.telemetry.rcsTempC}C, Attitude ${snapshot.telemetry.attitudeDeg} deg, Trust ${snapshot.telemetry.trustLevel}/100, Mood ${snapshot.mood}.`,
          `Reply in at most 2 urgent, concise spoken sentences for voice synthesis. Plain text only, no markdown, no emojis.`
        ].join(' ');
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: `${system}\n\nFlight Director: ${prompt}` }] }]
            })
          }
        );
        if (!res.ok) return null;
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
      }
    };
  }

  if (openAiKey) {
    return {
      name: 'gpt-4o-mini',
      async generateReply({ prompt, snapshot, signal }) {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openAiKey}`
          },
          signal,
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            max_tokens: 130,
            messages: [
              {
                role: 'system',
                content: `You are ${COMMANDER_NAME} aboard ${CAPSULE_NAME}. O2 ${snapshot.telemetry.oxygenPct}%, Bus ${snapshot.telemetry.busVolts}V, Pitch ${snapshot.telemetry.attitudeDeg} deg. Speak in 2 short plain-text sentences.`
              },
              { role: 'user', content: prompt }
            ]
          })
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return data.choices?.[0]?.message?.content?.trim() || null;
      }
    };
  }

  if (anthropicKey) {
    return {
      name: 'claude-3-5-haiku',
      async generateReply({ prompt, snapshot, signal }) {
        const res = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': anthropicKey,
            'anthropic-version': '2023-06-01'
          },
          signal,
          body: JSON.stringify({
            model: 'claude-3-5-haiku-20241022',
            max_tokens: 130,
            system: `You are ${COMMANDER_NAME} aboard ${CAPSULE_NAME}. O2 ${snapshot.telemetry.oxygenPct}%, Bus ${snapshot.telemetry.busVolts}V, Pitch ${snapshot.telemetry.attitudeDeg} deg. Speak in 2 short plain-text sentences.`,
            messages: [{ role: 'user', content: prompt }]
          })
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          content?: Array<{ text?: string }>;
        };
        return data.content?.[0]?.text?.trim() || null;
      }
    };
  }

  return null;
}

export class MissionRelayEngine {
  private callbacks: EngineCallbacks;
  private tokenDelayMs: number;
  private llmAdapter: LlmAdapter | null;

  private sessionId = 'm7-standby-001';
  private callSid = 'CA00000000000000000000000000000079';
  private callerMasked = '+1***0079';
  private status: MissionSnapshot['status'] = 'idle';
  private telemetry: CapsuleTelemetry = createInitialTelemetry();
  private subsystems: SubsystemFlags = createInitialSubsystems();
  private mood: CommanderMood = 'panicked';
  private history: TelemetrySample[] = [];
  private dtmfHistory: string[] = [];
  private panicChecklistActive = true;
  private bargeInCount = 0;
  private bargeInOverrideCount = 0;
  private pendingBargeInOverride = false;
  private turnCount = 0;
  private ending: EndingId | null = null;
  private endingReason: string | null = null;
  private handoffPayload: MissionHandoffPayload | null = null;
  private lastInterruptedUtterance: string | null = null;

  private wireSeq = 0;
  private transcript: TranscriptEntry[] = [];
  private wireFrames: WireFrameLog[] = [];
  private activeAbortController: AbortController | null = null;
  private streamedSoFar = '';

  constructor(callbacks: EngineCallbacks, options: EngineOptions = {}) {
    this.callbacks = callbacks;
    this.tokenDelayMs = options.tokenDelayMs ?? 22;
    this.llmAdapter = options.llmAdapter ?? null;
    this.history = [{ ...this.telemetry, turn: 0, event: 'STANDBY' }];
  }

  public getSnapshot(): MissionSnapshot {
    return {
      sessionId: this.sessionId,
      callSid: this.callSid,
      callerMasked: this.callerMasked,
      status: this.status,
      mood: this.mood,
      telemetry: { ...this.telemetry },
      subsystems: { ...this.subsystems },
      history: this.history.map((h) => ({ ...h })),
      dtmfHistory: [...this.dtmfHistory],
      panicChecklistActive: this.panicChecklistActive,
      bargeInCount: this.bargeInCount,
      bargeInOverrideCount: this.bargeInOverrideCount,
      turnCount: this.turnCount,
      ending: this.ending,
      endingReason: this.endingReason,
      handoffPayload: this.handoffPayload ? { ...this.handoffPayload } : null,
      lastInterruptedUtterance: this.lastInterruptedUtterance
    };
  }

  public getTranscript(): TranscriptEntry[] {
    return [...this.transcript];
  }

  public getWireFrames(): WireFrameLog[] {
    return [...this.wireFrames];
  }

  public getStreamedSoFar(): string {
    return this.streamedSoFar;
  }

  public isStreaming(): boolean {
    return this.activeAbortController !== null && !this.activeAbortController.signal.aborted;
  }

  public abortActiveSpeech(): boolean {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
      return true;
    }
    return false;
  }

  private emitSnapshot(): void {
    this.callbacks.onOpsEvent?.({
      kind: 'snapshot',
      sessionId: this.sessionId,
      snapshot: this.getSnapshot()
    });
  }

  private recordWire(
    direction: 'in' | 'out',
    payload: ConversationRelayInbound | ConversationRelayOutbound
  ): void {
    const log: WireFrameLog = {
      id: uid('wire'),
      seq: ++this.wireSeq,
      direction,
      frameType: payload.type,
      payload,
      timestamp: nowTimeLabel()
    };
    this.wireFrames.push(log);
    if (this.wireFrames.length > 250) {
      this.wireFrames.shift();
    }
    this.callbacks.onOpsEvent?.({
      kind: 'wire',
      sessionId: this.sessionId,
      wireFrame: log
    });
  }

  private addTranscript(
    speaker: TranscriptEntry['speaker'],
    text: string,
    extra: Partial<TranscriptEntry> = {}
  ): void {
    const entry: TranscriptEntry = {
      id: uid('tr'),
      speaker,
      text: scrubString(text),
      timestamp: nowTimeLabel(),
      ...extra
    };
    this.transcript.push(entry);
    this.callbacks.onOpsEvent?.({
      kind: 'transcript',
      sessionId: this.sessionId,
      transcriptEntry: entry
    });
  }

  private sendOutbound(frame: ConversationRelayOutbound): void {
    this.recordWire('out', frame);
    this.callbacks.onOutboundFrame(frame);
  }

  private pushHistory(event: string): void {
    this.history.push({
      ...this.telemetry,
      turn: this.turnCount,
      event
    });
  }

  private async streamSpeech(
    fullText: string,
    interruptible = true,
    actionTag?: string
  ): Promise<boolean> {
    this.abortActiveSpeech();
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.streamedSoFar = '';
    this.emitSnapshot();

    const parts = fullText.split(/(\s+)/).filter((part) => part.length > 0);
    const chunks: string[] = [];
    for (let i = 0; i < parts.length; i += 2) {
      chunks.push(parts.slice(i, i + 2).join(''));
    }

    for (let i = 0; i < chunks.length; i++) {
      if (controller.signal.aborted) {
        return false;
      }
      const chunk = chunks[i];
      const isLast = i === chunks.length - 1;
      this.streamedSoFar += chunk;
      this.sendOutbound({
        type: 'text',
        token: chunk,
        last: isLast,
        interruptible,
        preemptible: true
      });
      if (!isLast && this.tokenDelayMs > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.tokenDelayMs);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true }
          );
        });
      }
    }

    if (controller.signal.aborted) {
      return false;
    }

    this.activeAbortController = null;
    this.addTranscript('park', fullText, { actionTag });
    this.emitSnapshot();
    return true;
  }

  private finalizeEnding(endingId: EndingId, reason: string): void {
    this.ending = endingId;
    this.endingReason = reason;
    this.status = 'ended';
    this.panicChecklistActive = false;

    const detail = ENDING_DETAILS[endingId];
    const handoff: MissionHandoffPayload = {
      outcome: endingId,
      capsule: CAPSULE_NAME,
      commander: COMMANDER_NAME,
      callSid: this.callSid,
      sessionId: this.sessionId,
      callerMasked: this.callerMasked,
      telemetry: { ...this.telemetry },
      subsystems: { ...this.subsystems },
      dtmfSequence: [...this.dtmfHistory],
      turnCount: this.turnCount,
      bargeInCount: this.bargeInCount,
      summary: `${detail.title} — ${reason}`,
      timestamp: new Date().toISOString()
    };

    this.handoffPayload = handoff;
    const serialized = serializeHandoffData(handoff);
    this.addTranscript('system', `Mission terminal state: ${detail.title} (${reason})`, {
      actionTag: endingId
    });
    this.sendOutbound({
      type: 'end',
      handoffData: serialized
    });
    this.callbacks.onOpsEvent?.({
      kind: 'handoff',
      sessionId: this.sessionId,
      handoff
    });
    this.emitSnapshot();
  }

  public async handleInbound(message: ConversationRelayInbound): Promise<void> {
    this.recordWire('in', message);

    if (message.type === 'setup') {
      this.abortActiveSpeech();
      this.sessionId = message.sessionId || uid('m7');
      this.callSid = message.callSid || this.callSid;
      this.callerMasked = maskPhoneNumber(message.from);
      this.status = 'live';
      this.telemetry = createInitialTelemetry();
      this.subsystems = createInitialSubsystems();
      this.panicChecklistActive = true;
      this.mood = deriveCommanderMood(this.telemetry, this.panicChecklistActive);
      this.dtmfHistory = [];
      this.bargeInCount = 0;
      this.bargeInOverrideCount = 0;
      this.pendingBargeInOverride = false;
      this.turnCount = 0;
      this.ending = null;
      this.endingReason = null;
      this.handoffPayload = null;
      this.lastInterruptedUtterance = null;
      this.transcript = [];
      this.history = [{ ...this.telemetry, turn: 0, event: 'SETUP' }];

      this.addTranscript('system', `VHF uplink acquired from ${this.callerMasked} (${this.callSid})`, {
        actionTag: 'SETUP'
      });
      this.emitSnapshot();
      await this.streamSpeech(getWelcomeGreeting(), true, 'WELCOME-ALERT');
      return;
    }

    if (this.status === 'ended') {
      return;
    }

    if (this.status === 'idle') {
      this.status = 'live';
    }

    if (message.type === 'interrupt') {
      const wasStreaming = this.abortActiveSpeech();
      this.bargeInCount += 1;
      const partial =
        (message.utteranceUntilInterrupt || this.streamedSoFar || '').trim() ||
        '(Park mid-checklist stream)';
      this.lastInterruptedUtterance = partial;

      if (this.pendingBargeInOverride && !wasStreaming) {
        this.telemetry = clampTelemetry({
          ...this.telemetry,
          trustLevel: this.telemetry.trustLevel - 5
        });
        this.addTranscript(
          'system',
          `Repeated barge-in without command (${message.durationUntilInterruptMs}ms). Trust reduced.`,
          { interrupted: true, actionTag: 'BARGE-IN-NOOP' }
        );
      } else {
        this.pendingBargeInOverride = true;
        this.bargeInOverrideCount += 1;
        this.addTranscript(
          'system',
          `Flight Director barge-in aborted Park TTS at ${message.durationUntilInterruptMs}ms: "${partial}"`,
          { interrupted: true, actionTag: 'ABORT-CONTROLLER' }
        );
      }
      this.mood = deriveCommanderMood(this.telemetry, this.panicChecklistActive);
      this.emitSnapshot();
      return;
    }

    if (message.type === 'error') {
      this.addTranscript('system', `Relay signal error: ${message.description}`, {
        actionTag: 'RELAY-ERROR'
      });
      this.emitSnapshot();
      return;
    }

    if (message.type === 'dtmf') {
      const digit = String(message.digit || '').trim();
      const bargeInSaved = this.pendingBargeInOverride;
      this.pendingBargeInOverride = false;
      this.turnCount += 1;
      this.dtmfHistory.push(digit);

      this.addTranscript('director', `Patch-bay DTMF signal [${digit}]`, {
        dtmf: digit,
        actionTag: `DTMF-${digit}`
      });

      const dtmfRes = applyDtmfCommand(
        digit,
        this.telemetry,
        this.subsystems,
        this.panicChecklistActive
      );
      this.telemetry = dtmfRes.telemetry;
      if (bargeInSaved) {
        this.telemetry = clampTelemetry({
          ...this.telemetry,
          trustLevel: this.telemetry.trustLevel + 4
        });
      }
      this.subsystems = dtmfRes.subsystems;
      this.panicChecklistActive = dtmfRes.panicChecklistActive;
      this.mood = deriveCommanderMood(this.telemetry, this.panicChecklistActive);
      this.pushHistory(dtmfRes.actionTag);
      this.emitSnapshot();

      await this.streamSpeech(dtmfRes.reply, !dtmfRes.ending, dtmfRes.actionTag);

      if (dtmfRes.ending && dtmfRes.endingReason) {
        this.finalizeEnding(dtmfRes.ending, dtmfRes.endingReason);
        return;
      }

      const terminal = checkTerminalConditions(this.telemetry, this.turnCount);
      if (terminal) {
        this.finalizeEnding(terminal.ending, terminal.reason);
      }
      return;
    }

    if (message.type === 'prompt') {
      const spoken = (message.voicePrompt || '').trim();
      if (!spoken) return;

      const bargeInSaved = this.pendingBargeInOverride;
      this.pendingBargeInOverride = false;
      this.turnCount += 1;

      this.addTranscript('director', spoken, {
        actionTag: bargeInSaved ? 'BARGE-IN-COMMAND' : 'VOICE-PROMPT'
      });

      const evalRes = evaluateDeterministicVoiceTurn({
        voicePrompt: spoken,
        telemetry: this.telemetry,
        subsystems: this.subsystems,
        panicChecklistActive: this.panicChecklistActive,
        turnCount: this.turnCount - 1,
        bargeInSaved
      });

      this.telemetry = evalRes.telemetry;
      this.subsystems = evalRes.subsystems;
      this.panicChecklistActive = evalRes.panicChecklistActive;
      this.mood = deriveCommanderMood(this.telemetry, this.panicChecklistActive);
      this.pushHistory(evalRes.actionTag);
      this.emitSnapshot();

      let finalReply = evalRes.reply;
      if (!evalRes.ending && this.llmAdapter) {
        const llmController = new AbortController();
        this.activeAbortController = llmController;
        try {
          const llmText = await this.llmAdapter.generateReply({
            prompt: spoken,
            snapshot: this.getSnapshot(),
            recentTranscript: this.transcript.slice(-6),
            signal: llmController.signal
          });
          if (llmText && !llmController.signal.aborted) {
            finalReply = llmText;
          }
        } catch {
          // Deterministic reply remains authoritative on timeout, abort, or offline
        } finally {
          if (this.activeAbortController === llmController) {
            this.activeAbortController = null;
          }
        }
      }

      const completed = await this.streamSpeech(
        finalReply,
        evalRes.interruptible,
        evalRes.actionTag
      );
      if (!completed) {
        return;
      }

      if (evalRes.ending && evalRes.endingReason) {
        this.finalizeEnding(evalRes.ending, evalRes.endingReason);
      }
    }
  }
}

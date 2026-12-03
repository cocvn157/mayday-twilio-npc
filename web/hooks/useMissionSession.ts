import { useCallback, useEffect, useRef, useState } from 'react';
import { MissionRelayEngine } from '../../shared/telemetryEngine.ts';
import {
  CAPSULE_NAME,
  COMMANDER_NAME,
  FLIGHT_CONTROL_NAME,
  createInitialSubsystems,
  createInitialTelemetry,
  getWelcomeGreeting
} from '../../shared/missionStory.ts';
import {
  type ConversationRelayInbound,
  type ConversationRelayOutbound,
  type MissionLogRecord,
  type MissionSnapshot,
  type OpsFeedEvent,
  type TranscriptEntry,
  type WireFrameLog,
  scrubMissionObject
} from '../../shared/protocol.ts';

const DEFAULT_SNAPSHOT: MissionSnapshot = {
  sessionId: 'm7-standby-001',
  callSid: 'CA00000000000000000000000000000079',
  callerMasked: '+1***0079',
  status: 'idle',
  mood: 'panicked',
  telemetry: createInitialTelemetry(),
  subsystems: createInitialSubsystems(),
  history: [{ ...createInitialTelemetry(), turn: 0, event: 'STANDBY' }],
  dtmfHistory: [],
  panicChecklistActive: true,
  bargeInCount: 0,
  bargeInOverrideCount: 0,
  turnCount: 0,
  ending: null,
  endingReason: null,
  handoffPayload: null,
  lastInterruptedUtterance: null
};

const FALLBACK_TWIML = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="https://mayday-capsule-79.onrender.com/mission-log" method="POST">
    <ConversationRelay url="wss://mayday-capsule-79.onrender.com/ws/conversation-relay" welcomeGreeting="${getWelcomeGreeting()}" dtmfDetection="true" interruptible="true" voice="Google.en-US-Chirp3-HD-Aoede" transcriptionProvider="Deepgram">
      <Parameter name="capsule" value="${CAPSULE_NAME}" />
      <Parameter name="commander" value="${COMMANDER_NAME}" />
      <Parameter name="flightControl" value="${FLIGHT_CONTROL_NAME}" />
    </ConversationRelay>
  </Connect>
</Response>`;

function nowStamp(): string {
  const d = new Date();
  return [
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0')
  ].join(':');
}

export interface MissionSessionHook {
  snapshot: MissionSnapshot;
  transcript: TranscriptEntry[];
  wireFrames: WireFrameLog[];
  missionLogs: MissionLogRecord[];
  streamingText: string;
  isStreaming: boolean;
  transportMode: 'live-ws' | 'browser-relay';
  twimlPreview: string;
  ttsEnabled: boolean;
  micEnabled: boolean;
  micSupported: boolean;
  setTtsEnabled: (next: boolean) => void;
  toggleMic: () => void;
  startCall: () => void;
  sendPrompt: (text: string) => void;
  sendDtmf: (digit: string) => void;
  triggerInterrupt: () => void;
  triggerOutboundTest: (phone: string) => Promise<string>;
}

export function useMissionSession(): MissionSessionHook {
  const [snapshot, setSnapshot] = useState<MissionSnapshot>(DEFAULT_SNAPSHOT);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [wireFrames, setWireFrames] = useState<WireFrameLog[]>([]);
  const [missionLogs, setMissionLogs] = useState<MissionLogRecord[]>([]);
  const [streamingText, setStreamingText] = useState<string>('');
  const [transportMode, setTransportMode] = useState<'live-ws' | 'browser-relay'>('browser-relay');
  const [twimlPreview, setTwimlPreview] = useState<string>(FALLBACK_TWIML);
  const [ttsEnabled, setTtsEnabledState] = useState<boolean>(false);
  const [micEnabled, setMicEnabled] = useState<boolean>(false);

  const wsRef = useRef<WebSocket | null>(null);
  const opsWsRef = useRef<WebSocket | null>(null);
  const localEngineRef = useRef<MissionRelayEngine | null>(null);
  const streamBufferRef = useRef<string>('');
  const streamStartAtRef = useRef<number>(0);
  const ttsEnabledRef = useRef<boolean>(false);
  const wireSeqRef = useRef<number>(0);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const lastLoggedSessionRef = useRef<string | null>(null);

  const micSupported =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
        (window as unknown as Record<string, unknown>).webkitSpeechRecognition
    );

  const speakText = useCallback((text: string) => {
    if (!ttsEnabledRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.02;
      utter.pitch = 1.04;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech synthesis errors in restricted environments
    }
  }, []);

  const cancelTts = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }, []);

  const setTtsEnabled = useCallback(
    (next: boolean) => {
      ttsEnabledRef.current = next;
      setTtsEnabledState(next);
      if (!next) {
        cancelTts();
      }
    },
    [cancelTts]
  );

  const archiveMissionDebrief = useCallback(
    async (handoff: NonNullable<MissionSnapshot['handoffPayload']>, mode: 'live-ws' | 'browser-relay') => {
      const logKey = `${handoff.sessionId}:${handoff.outcome}`;
      if (lastLoggedSessionRef.current === logKey) return;
      lastLoggedSessionRef.current = logKey;

      if (mode === 'live-ws') {
        try {
          const res = await fetch('/mission-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(handoff)
          });
          if (res.ok) {
            const data = (await res.json()) as { record?: MissionLogRecord };
            if (data.record) {
              setMissionLogs((prev) => [data.record!, ...prev].slice(0, 20));
              return;
            }
          }
        } catch {
          // Fall back to local archive entry
        }
      }

      setMissionLogs((prev) => [
        {
          missionId: `M79-${String(prev.length + 1).padStart(3, '0')}`,
          callSid: handoff.callSid,
          receivedAt: handoff.timestamp,
          debrief: scrubMissionObject(handoff as unknown as Record<string, unknown>)
        },
        ...prev
      ].slice(0, 20));
    },
    []
  );

  const initBrowserEngine = useCallback(() => {
    localEngineRef.current?.abortActiveSpeech();
    const engine = new MissionRelayEngine(
      {
        onOutboundFrame: (frame: ConversationRelayOutbound) => {
          if (frame.type === 'text') {
            if (!streamBufferRef.current) {
              streamStartAtRef.current = Date.now();
            }
            streamBufferRef.current += frame.token;
            setStreamingText(streamBufferRef.current);

            if (frame.last) {
              const completed = streamBufferRef.current;
              streamBufferRef.current = '';
              setStreamingText('');
              speakText(completed);
            }
          } else if (frame.type === 'end') {
            streamBufferRef.current = '';
            setStreamingText('');
          }
        },
        onOpsEvent: (ev: OpsFeedEvent) => {
          if (ev.kind === 'snapshot' && ev.snapshot) {
            setSnapshot(ev.snapshot);
          } else if (ev.kind === 'transcript' && ev.transcriptEntry) {
            setTranscript((prev) => [...prev, ev.transcriptEntry!]);
          } else if (ev.kind === 'wire' && ev.wireFrame) {
            setWireFrames((prev) => [...prev.slice(-119), ev.wireFrame!]);
          } else if (ev.kind === 'handoff' && ev.handoff) {
            void archiveMissionDebrief(ev.handoff, 'browser-relay');
          }
        }
      },
      { tokenDelayMs: 28 }
    );
    localEngineRef.current = engine;
    return engine;
  }, [archiveMissionDebrief, speakText]);

  useEffect(() => {
    let cancelled = false;
    const isStaticHost =
      typeof window !== 'undefined' &&
      (window.location.hostname.endsWith('github.io') || window.location.protocol === 'file:');

    if (isStaticHost) {
      initBrowserEngine();
      return;
    }

    const detectServer = async () => {
      try {
        const res = await fetch('/api/health', { signal: AbortSignal.timeout(1200) });
        if (!res.ok) throw new Error('Health not ok');
        if (cancelled) return;
        setTransportMode('live-ws');

        try {
          const twRes = await fetch('/twiml', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: 'CallSid=CA_CONSOLE_PREVIEW&From=%2B15550190079'
          });
          if (twRes.ok && !cancelled) {
            setTwimlPreview(await twRes.text());
          }
        } catch {
          // keep fallback TwiML
        }

        try {
          const logsRes = await fetch('/mission-log');
          if (logsRes.ok && !cancelled) {
            const payload = (await logsRes.json()) as { logs?: MissionLogRecord[] };
            if (payload.logs) setMissionLogs(payload.logs);
          }
        } catch {
          // ignore
        }

        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const opsWs = new WebSocket(`${wsProto}//${window.location.host}/ws/ops-feed`);
        opsWsRef.current = opsWs;
        opsWs.onmessage = (event) => {
          try {
            const ev = JSON.parse(event.data as string) as OpsFeedEvent;
            if (ev.kind === 'snapshot' && ev.snapshot) {
              setSnapshot(ev.snapshot);
            } else if (ev.kind === 'transcript' && ev.transcriptEntry) {
              setTranscript((prev) => [...prev, ev.transcriptEntry!]);
            } else if (ev.kind === 'wire' && ev.wireFrame) {
              setWireFrames((prev) => [...prev.slice(-119), ev.wireFrame!]);
            } else if (ev.kind === 'handoff' && ev.handoff) {
              void archiveMissionDebrief(ev.handoff, 'live-ws');
            }
          } catch {
            // ignore malformed frame
          }
        };
      } catch {
        if (!cancelled) {
          setTransportMode('browser-relay');
          initBrowserEngine();
        }
      }
    };

    void detectServer();

    return () => {
      cancelled = true;
      wsRef.current?.close();
      opsWsRef.current?.close();
      localEngineRef.current?.abortActiveSpeech();
      recognitionRef.current?.stop();
    };
  }, [archiveMissionDebrief, initBrowserEngine]);

  const sendLiveFrame = useCallback((frame: ConversationRelayInbound) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(frame));
    }
  }, []);

  const startCall = useCallback(() => {
    cancelTts();
    streamBufferRef.current = '';
    setStreamingText('');
    setTranscript([]);
    setWireFrames([]);
    lastLoggedSessionRef.current = null;

    const callSid = `CA${Date.now().toString(16).padEnd(32, '7').slice(0, 32)}`;
    const sessionId = `m79-${Math.random().toString(36).slice(2, 7)}`;
    const setupFrame: ConversationRelayInbound = {
      type: 'setup',
      sessionId,
      callSid,
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound',
      callerName: 'Flight Director'
    };

    if (transportMode === 'live-ws') {
      wsRef.current?.close();
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/conversation-relay`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify(setupFrame));
      };
      ws.onmessage = (event) => {
        try {
          const frame = JSON.parse(event.data as string) as ConversationRelayOutbound;
          if (frame.type === 'text') {
            if (!streamBufferRef.current) {
              streamStartAtRef.current = Date.now();
            }
            streamBufferRef.current += frame.token;
            setStreamingText(streamBufferRef.current);
            if (frame.last) {
              const completed = streamBufferRef.current;
              streamBufferRef.current = '';
              setStreamingText('');
              speakText(completed);
            }
          } else if (frame.type === 'end') {
            streamBufferRef.current = '';
            setStreamingText('');
          }
        } catch {
          // ignore
        }
      };
      return;
    }

    const engine = initBrowserEngine();
    void engine.handleInbound(setupFrame);
  }, [cancelTts, initBrowserEngine, speakText, transportMode]);

  const sendPrompt = useCallback(
    (text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      const frame: ConversationRelayInbound = {
        type: 'prompt',
        voicePrompt: cleaned,
        lang: 'en-US',
        last: true
      };
      if (transportMode === 'live-ws') {
        sendLiveFrame(frame);
      } else {
        const engine = localEngineRef.current ?? initBrowserEngine();
        void engine.handleInbound(frame);
      }
    },
    [initBrowserEngine, sendLiveFrame, transportMode]
  );

  const sendDtmf = useCallback(
    (digit: string) => {
      const frame: ConversationRelayInbound = {
        type: 'dtmf',
        digit
      };
      if (transportMode === 'live-ws') {
        sendLiveFrame(frame);
      } else {
        const engine = localEngineRef.current ?? initBrowserEngine();
        void engine.handleInbound(frame);
      }
    },
    [initBrowserEngine, sendLiveFrame, transportMode]
  );

  const triggerInterrupt = useCallback(() => {
    cancelTts();
    const partial = streamBufferRef.current || '(Park mid-checklist stream)';
    const duration = streamStartAtRef.current ? Math.max(120, Date.now() - streamStartAtRef.current) : 420;
    streamBufferRef.current = '';
    setStreamingText('');

    const frame: ConversationRelayInbound = {
      type: 'interrupt',
      utteranceUntilInterrupt: partial,
      durationUntilInterruptMs: duration
    };

    if (transportMode === 'live-ws') {
      sendLiveFrame(frame);
    } else {
      const engine = localEngineRef.current ?? initBrowserEngine();
      void engine.handleInbound(frame);
    }
  }, [cancelTts, initBrowserEngine, sendLiveFrame, transportMode]);

  const toggleMic = useCallback(() => {
    if (!micSupported) return;
    if (micEnabled) {
      recognitionRef.current?.stop();
      setMicEnabled(false);
      return;
    }

    const SpeechRecCtor = ((window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition) as
      | (new () => {
          lang: string;
          interimResults: boolean;
          continuous: boolean;
          onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
          stop: () => void;
        })
      | undefined;

    if (!SpeechRecCtor) return;
    const rec = new SpeechRecCtor();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.continuous = true;
    rec.onresult = (ev) => {
      const latest = ev.results[ev.results.length - 1];
      if (latest && latest.isFinal) {
        const spoken = latest[0]?.transcript?.trim();
        if (spoken) {
          if (streamBufferRef.current) {
            triggerInterrupt();
          }
          sendPrompt(spoken);
        }
      }
    };
    rec.onerror = () => setMicEnabled(false);
    rec.onend = () => setMicEnabled(false);
    recognitionRef.current = rec;
    rec.start();
    setMicEnabled(true);
  }, [micEnabled, micSupported, sendPrompt, triggerInterrupt]);

  const triggerOutboundTest = useCallback(
    async (phone: string): Promise<string> => {
      const cleaned = phone.trim();
      if (transportMode !== 'live-ws') {
        const wireLog: WireFrameLog = {
          id: `wire-dry-${Date.now()}`,
          seq: ++wireSeqRef.current,
          direction: 'out',
          frameType: 'outbound-dry-run',
          payload: {
            type: 'text',
            token: `Dry-run TwiML dispatch preview for ${cleaned || '+15550190079'}`,
            last: true
          },
          timestamp: nowStamp()
        };
        setWireFrames((prev) => [...prev.slice(-119), wireLog]);
        return 'Browser Relay mode: start local server to test /api/outbound-call.';
      }
      const res = await fetch('/api/outbound-call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: cleaned })
      });
      const data = (await res.json()) as { mode?: string; note?: string; error?: string };
      if (!res.ok) {
        return data.error || 'Outbound call validation failed.';
      }
      return data.note || `Dispatch mode: ${data.mode}`;
    },
    [transportMode]
  );

  return {
    snapshot,
    transcript,
    wireFrames,
    missionLogs,
    streamingText,
    isStreaming: streamingText.length > 0,
    transportMode,
    twimlPreview,
    ttsEnabled,
    micEnabled,
    micSupported,
    setTtsEnabled,
    toggleMic,
    startCall,
    sendPrompt,
    sendDtmf,
    triggerInterrupt,
    triggerOutboundTest
  };
}

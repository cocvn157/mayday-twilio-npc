import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createMaydayServer, type MaydayServerHandle } from '../server/index.ts';
import { MissionRelayEngine } from '../shared/telemetryEngine.ts';
import type { ConversationRelayOutbound, OpsFeedEvent } from '../shared/protocol.ts';

function waitForFrames<T>(
  list: T[],
  predicate: (items: T[]) => boolean,
  timeoutMs = 3000
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate(list)) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for frames; received ${list.length}`));
      }
    }, 15);
  });
}

describe('MissionRelayEngine AbortController & Live Server WS/HTTP', () => {
  const handles: MaydayServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) await h.close();
    }
  });

  it('aborts mid-stream TTS immediately via AbortController when interrupt arrives', async () => {
    const outbound: ConversationRelayOutbound[] = [];
    const engine = new MissionRelayEngine(
      { onOutboundFrame: (f) => outbound.push(f) },
      { tokenDelayMs: 40 }
    );

    const setupPromise = engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-abort-1',
      callSid: 'CA11111111111111111111111111111111',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });

    await new Promise((r) => setTimeout(r, 95));
    await engine.handleInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: 'Houston, this is Meridian-7',
      durationUntilInterruptMs: 95
    });
    await setupPromise;

    const textFrames = outbound.filter((f) => f.type === 'text');
    expect(textFrames.length).toBeGreaterThan(0);
    expect(textFrames.some((f) => f.type === 'text' && f.last === true)).toBe(false);
    expect(engine.getSnapshot().bargeInCount).toBe(1);
    expect(engine.getSnapshot().lastInterruptedUtterance).toContain('Meridian-7');
  });

  it('penalizes repeated interrupt spam without intervening command', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-spam',
      callSid: 'CA22222222222222222222222222222222',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    const trustBefore = engine.getSnapshot().telemetry.trustLevel;
    await engine.handleInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: 'Partial 1',
      durationUntilInterruptMs: 200
    });
    await engine.handleInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: 'Partial 2',
      durationUntilInterruptMs: 250
    });
    expect(engine.getSnapshot().telemetry.trustLevel).toBe(trustBefore - 5);
  });

  it('aborts in-flight LLM adapter via AbortSignal when interrupted', async () => {
    let abortedObserved = false;
    const engine = new MissionRelayEngine(
      { onOutboundFrame: () => {} },
      {
        tokenDelayMs: 5,
        llmAdapter: {
          name: 'slow-mock',
          generateReply: ({ signal }) =>
            new Promise((resolve) => {
              signal?.addEventListener('abort', () => {
                abortedObserved = true;
                resolve(null);
              });
              setTimeout(() => resolve('Delayed LLM text'), 2000);
            })
        }
      }
    );

    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-llm-abort',
      callSid: 'CA33333333333333333333333333333333',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });

    const promptPromise = engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Report status',
      last: true
    });
    await new Promise((r) => setTimeout(r, 40));
    await engine.handleInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: '',
      durationUntilInterruptMs: 40
    });
    await promptPromise;
    expect(abortedObserved).toBe(true);
  });

  it('falls back cleanly to deterministic response if LLM adapter fails', async () => {
    const outbound: ConversationRelayOutbound[] = [];
    const engine = new MissionRelayEngine(
      { onOutboundFrame: (f) => outbound.push(f) },
      {
        tokenDelayMs: 0,
        llmAdapter: {
          name: 'failing-mock',
          generateReply: async () => {
            throw new Error('upstream timeout');
          }
        }
      }
    );
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-llm-fallback',
      callSid: 'CA44444444444444444444444444444444',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Give me a telemetry readout',
      last: true
    });
    const spoken = outbound
      .filter((f): f is Extract<ConversationRelayOutbound, { type: 'text' }> => f.type === 'text')
      .map((f) => f.token)
      .join('');
    expect(spoken).toContain('Telemetry check');
  });

  it('serves /api/health, /twiml, /mission-log (JSON & Twilio form), and /api/outbound-call', async () => {
    const handle = await createMaydayServer({ port: 0, tokenDelayMs: 0 });
    handles.push(handle);
    const base = `http://127.0.0.1:${handle.port}`;

    const healthRes = await fetch(`${base}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; service: string };
    expect(health.status).toBe('ok');
    expect(health.service).toBe('mayday-capsule-79');

    const twimlRes = await fetch(`${base}/twiml`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'mayday-capsule-79.onrender.com'
      },
      body: 'CallSid=CA999&From=%2B15550190079'
    });
    expect(twimlRes.status).toBe(200);
    const twimlXml = await twimlRes.text();
    expect(twimlXml).toContain('wss://mayday-capsule-79.onrender.com/ws/conversation-relay');
    expect(twimlXml).toContain('action="https://mayday-capsule-79.onrender.com/mission-log"');

    // JSON debrief submission
    const jsonLogRes = await fetch(`${base}/mission-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callSid: 'CA999',
        sessionId: 'm7-json-1',
        outcome: 'SAFE_SPLASHDOWN',
        from: '+15550190079',
        authToken: 'should-redact'
      })
    });
    expect(jsonLogRes.status).toBe(201);
    const jsonLog = (await jsonLogRes.json()) as {
      missionId: string;
      record: { debrief: Record<string, unknown> };
    };
    expect(jsonLog.missionId).toBe('M79-001');
    expect(jsonLog.record.debrief.authToken).toBe('[REDACTED]');
    expect(jsonLog.record.debrief.from).toBe('+1***0079');

    // Twilio HandoffData form webhook
    const formLogRes = await fetch(`${base}/mission-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CallSid: 'CA888',
        HandoffData: JSON.stringify({ outcome: 'HEATSHIELD_ABORT', sessionId: 'm7-form-1' })
      }).toString()
    });
    expect(formLogRes.status).toBe(200);
    const formXml = await formLogRes.text();
    expect(formXml).toContain('<Response>');
    expect(formXml).toContain('thermal breach');

    // GET /mission-log archive
    const archiveRes = await fetch(`${base}/mission-log`);
    const archive = (await archiveRes.json()) as { logs: unknown[] };
    expect(archive.logs.length).toBe(2);

    // Outbound validation & dry-run
    const badOutbound = await fetch(`${base}/api/outbound-call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'invalid-phone' })
    });
    expect(badOutbound.status).toBe(400);

    const okOutbound = await fetch(`${base}/api/outbound-call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: '+15550190079' })
    });
    expect(okOutbound.status).toBe(200);
    const outPayload = (await okOutbound.json()) as { mode: string };
    expect(outPayload.mode).toBe('dry-run-preview');
  });

  it('runs complete SAFE_SPLASHDOWN mission over live WebSocket + ops-feed broadcast', async () => {
    const handle = await createMaydayServer({ port: 0, tokenDelayMs: 4 });
    handles.push(handle);

    const opsEvents: OpsFeedEvent[] = [];
    const opsWs = new WebSocket(`ws://127.0.0.1:${handle.port}/ws/ops-feed`);
    await new Promise<void>((resolve) => opsWs.once('open', () => resolve()));
    opsWs.on('message', (raw) => {
      opsEvents.push(JSON.parse(raw.toString('utf8')) as OpsFeedEvent);
    });

    const relayFrames: ConversationRelayOutbound[] = [];
    const relayWs = new WebSocket(`ws://127.0.0.1:${handle.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => relayWs.once('open', () => resolve()));
    relayWs.on('message', (raw) => {
      relayFrames.push(JSON.parse(raw.toString('utf8')) as ConversationRelayOutbound);
    });

    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'm7-live-ws',
        callSid: 'CA55555555555555555555555555555555',
        from: '+15550190079',
        to: '+15550100079',
        direction: 'inbound'
      })
    );
    await waitForFrames(
      relayFrames,
      (frames) => frames.some((f) => f.type === 'text' && f.last === true),
      3000
    );

    // Send DTMF 1, 2, 3, 9 sequentially
    for (const digit of ['1', '2', '3', '9']) {
      const beforeCount = relayFrames.filter((f) => f.type === 'text' && f.last === true).length;
      relayWs.send(JSON.stringify({ type: 'dtmf', digit }));
      await waitForFrames(
        relayFrames,
        (frames) =>
          frames.filter((f) => f.type === 'text' && f.last === true).length > beforeCount,
        3000
      );
    }

    await waitForFrames(relayFrames, (frames) => frames.some((f) => f.type === 'end'), 3000);
    const endFrame = relayFrames.find(
      (f): f is Extract<ConversationRelayOutbound, { type: 'end' }> => f.type === 'end'
    );
    expect(endFrame?.handoffData).toContain('SAFE_SPLASHDOWN');

    await waitForFrames(opsEvents, (evs) => evs.some((e) => e.kind === 'handoff'), 3000);
    const handoffEv = opsEvents.find((e) => e.kind === 'handoff');
    expect(handoffEv?.handoff?.outcome).toBe('SAFE_SPLASHDOWN');

    relayWs.close();
    opsWs.close();
  });

  it('aborts live WebSocket TTS stream mid-flight on interrupt frame', async () => {
    const handle = await createMaydayServer({ port: 0, tokenDelayMs: 45 });
    handles.push(handle);

    const relayFrames: ConversationRelayOutbound[] = [];
    const relayWs = new WebSocket(`ws://127.0.0.1:${handle.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => relayWs.once('open', () => resolve()));
    relayWs.on('message', (raw) => {
      relayFrames.push(JSON.parse(raw.toString('utf8')) as ConversationRelayOutbound);
    });

    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'm7-ws-interrupt',
        callSid: 'CA66666666666666666666666666666666',
        from: '+15550190079',
        to: '+15550100079',
        direction: 'inbound'
      })
    );

    await waitForFrames(relayFrames, (frames) => frames.length >= 2, 2000);
    relayWs.send(
      JSON.stringify({
        type: 'interrupt',
        utteranceUntilInterrupt: 'Houston, this is Meridian-7',
        durationUntilInterruptMs: 90
      })
    );
    await new Promise((r) => setTimeout(r, 120));

    const sessions = handle.getSessions();
    expect(sessions[0]?.bargeInCount).toBe(1);
    expect(relayFrames.some((f) => f.type === 'text' && f.last === true)).toBe(false);

    relayWs.close();
  });

  it('handles premature DTMF 9 over live WebSocket as HEATSHIELD_ABORT', async () => {
    const handle = await createMaydayServer({ port: 0, tokenDelayMs: 0 });
    handles.push(handle);

    const relayFrames: ConversationRelayOutbound[] = [];
    const relayWs = new WebSocket(`ws://127.0.0.1:${handle.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => relayWs.once('open', () => resolve()));
    relayWs.on('message', (raw) => {
      relayFrames.push(JSON.parse(raw.toString('utf8')) as ConversationRelayOutbound);
    });

    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'm7-ws-abort-ending',
        callSid: 'CA77777777777777777777777777777777',
        from: '+15550190079',
        to: '+15550100079',
        direction: 'inbound'
      })
    );
    await waitForFrames(relayFrames, (frames) => frames.some((f) => f.type === 'text' && f.last === true));

    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '9' }));
    await waitForFrames(relayFrames, (frames) => frames.some((f) => f.type === 'end'));

    const endFrame = relayFrames.find(
      (f): f is Extract<ConversationRelayOutbound, { type: 'end' }> => f.type === 'end'
    );
    expect(endFrame?.handoffData).toContain('HEATSHIELD_ABORT');
    relayWs.close();
  });
});

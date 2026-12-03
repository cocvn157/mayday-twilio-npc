import { describe, expect, it } from 'vitest';
import { MissionRelayEngine } from '../shared/telemetryEngine.ts';
import {
  CAPSULE_NAME,
  COMMANDER_NAME,
  DTMF_PATCH_COMMANDS,
  ENDING_DETAILS,
  FLIGHT_CONTROL_NAME,
  evaluateDeterministicVoiceTurn
} from '../shared/missionStory.ts';
import type { ConversationRelayOutbound } from '../shared/protocol.ts';

describe('Extended orbital mission scenarios & engine invariants', () => {
  it('completes full voice-only SAFE_SPLASHDOWN mission without DTMF', async () => {
    const outbound: ConversationRelayOutbound[] = [];
    const engine = new MissionRelayEngine({ onOutboundFrame: (f) => outbound.push(f) }, { tokenDelayMs: 0 });

    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-voice-only',
      callSid: 'CA00000000000000000000000000000001',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });

    await engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Flight Director directs purge Fuel Cell two now',
      last: true
    });
    await engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Transfer to AUX Bus B battery now',
      last: true
    });
    await engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Align Retro-RCS pitch to plus fourteen degrees',
      last: true
    });
    await engine.handleInbound({
      type: 'prompt',
      voicePrompt: 'Jettison service module and arm chutes',
      last: true
    });

    const snap = engine.getSnapshot();
    expect(snap.status).toBe('ended');
    expect(snap.ending).toBe('SAFE_SPLASHDOWN');
    expect(snap.subsystems).toEqual({
      fuelCellPurged: true,
      auxBusOnline: true,
      retroAligned: true,
      chutesArmed: true
    });
  });

  it('triggers ORBITAL_DRIFT_LOSS when caller sends confusing chatter repeatedly', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-drift',
      callSid: 'CA00000000000000000000000000000002',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });

    for (let i = 0; i < 8; i++) {
      if (engine.getSnapshot().status === 'ended') break;
      await engine.handleInbound({
        type: 'prompt',
        voicePrompt: 'xyzzy garbled noise check',
        last: true
      });
    }

    expect(engine.getSnapshot().status).toBe('ended');
    expect(engine.getSnapshot().ending).toBe('ORBITAL_DRIFT_LOSS');
  });

  it('ignores additional prompts or DTMF after mission has ended', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-ended',
      callSid: 'CA00000000000000000000000000000003',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await engine.handleInbound({ type: 'dtmf', digit: '9' });
    const turnsAtEnd = engine.getSnapshot().turnCount;
    await engine.handleInbound({ type: 'dtmf', digit: '1' });
    await engine.handleInbound({ type: 'prompt', voicePrompt: 'Report status', last: true });
    expect(engine.getSnapshot().turnCount).toBe(turnsAtEnd);
  });

  it('records telemetry sample history for every turn', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-history',
      callSid: 'CA00000000000000000000000000000004',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await engine.handleInbound({ type: 'dtmf', digit: '1' });
    await engine.handleInbound({ type: 'dtmf', digit: '2' });

    const snap = engine.getSnapshot();
    expect(snap.history.length).toBe(3);
    expect(snap.history[0].event).toBe('SETUP');
    expect(snap.history[1].event).toBe('FC2-PURGED');
    expect(snap.history[2].event).toBe('AUX-BUS-ONLINE');
  });

  it('logs error frames into transcript without crashing session', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-error-frame',
      callSid: 'CA00000000000000000000000000000005',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await engine.handleInbound({
      type: 'error',
      description: 'Deepgram interim timeout'
    });
    const transcript = engine.getTranscript();
    expect(transcript.some((t) => t.actionTag === 'RELAY-ERROR')).toBe(true);
    expect(engine.getSnapshot().status).toBe('live');
  });

  it('exposes wire frames and transcript entries with sequence numbers', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-wire',
      callSid: 'CA00000000000000000000000000000006',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    const wire = engine.getWireFrames();
    expect(wire[0].seq).toBe(1);
    expect(wire[0].direction).toBe('in');
    expect(wire[0].frameType).toBe('setup');
    expect(wire.some((w) => w.direction === 'out' && w.frameType === 'text')).toBe(true);
  });

  it('supports barge-in followed by immediate DTMF 1 command with bonus trust', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 35 });
    const setupP = engine.handleInbound({
      type: 'setup',
      sessionId: 'm7-barge-dtmf',
      callSid: 'CA00000000000000000000000000000007',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await new Promise((r) => setTimeout(r, 75));
    await engine.handleInbound({
      type: 'interrupt',
      utteranceUntilInterrupt: 'Houston, this is Meridian-7',
      durationUntilInterruptMs: 75
    });
    await setupP;

    await engine.handleInbound({ type: 'dtmf', digit: '1' });
    const snap = engine.getSnapshot();
    expect(snap.bargeInOverrideCount).toBe(1);
    expect(snap.subsystems.fuelCellPurged).toBe(true);
    expect(snap.telemetry.trustLevel).toBe(62);
  });

  it('requests confirmation if voice purge is issued at low trust without callsign', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'purge now',
      telemetry: {
        oxygenPct: 68,
        busVolts: 22.4,
        rcsTempC: 410,
        attitudeDeg: -6,
        trustLevel: 32
      },
      subsystems: {
        fuelCellPurged: false,
        auxBusOnline: false,
        retroAligned: false,
        chutesArmed: false
      },
      panicChecklistActive: true,
      turnCount: 1,
      bargeInSaved: false
    });
    expect(res.actionTag).toBe('CONFIRM-FC2');
    expect(res.subsystems.fuelCellPurged).toBe(false);
  });

  it('requests confirmation if voice aux bus transfer is issued at low trust', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'transfer aux bus',
      telemetry: {
        oxygenPct: 68,
        busVolts: 22.4,
        rcsTempC: 410,
        attitudeDeg: -6,
        trustLevel: 30
      },
      subsystems: {
        fuelCellPurged: false,
        auxBusOnline: false,
        retroAligned: false,
        chutesArmed: false
      },
      panicChecklistActive: true,
      turnCount: 1,
      bargeInSaved: false
    });
    expect(res.actionTag).toBe('CONFIRM-AUX-BUS');
    expect(res.subsystems.auxBusOnline).toBe(false);
  });

  it('requests confirmation if voice retro burn is issued at low trust', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'align retro 14',
      telemetry: {
        oxygenPct: 68,
        busVolts: 28.0,
        rcsTempC: 350,
        attitudeDeg: -6,
        trustLevel: 30
      },
      subsystems: {
        fuelCellPurged: true,
        auxBusOnline: true,
        retroAligned: false,
        chutesArmed: false
      },
      panicChecklistActive: false,
      turnCount: 2,
      bargeInSaved: false
    });
    expect(res.actionTag).toBe('CONFIRM-RETRO');
    expect(res.subsystems.retroAligned).toBe(false);
  });

  it('defines distinct 1979 orbital constants and 4 DTMF patch commands', () => {
    expect(CAPSULE_NAME).toContain('Meridian-7');
    expect(COMMANDER_NAME).toContain('Linnea Park');
    expect(FLIGHT_CONTROL_NAME).toContain('Houston');
    expect(DTMF_PATCH_COMMANDS.map((c) => c.digit)).toEqual(['1', '2', '3', '9']);
    expect(Object.keys(ENDING_DETAILS)).toEqual([
      'SAFE_SPLASHDOWN',
      'ORBITAL_DRIFT_LOSS',
      'HEATSHIELD_ABORT'
    ]);
  });

  it('triggers panic checklist loop when caller confirms identity without command', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'Meridian-7, Flight Director here, copy',
      telemetry: {
        oxygenPct: 68,
        busVolts: 22.4,
        rcsTempC: 410,
        attitudeDeg: -6,
        trustLevel: 48
      },
      subsystems: {
        fuelCellPurged: false,
        auxBusOnline: false,
        retroAligned: false,
        chutesArmed: false
      },
      panicChecklistActive: false,
      turnCount: 0
    });
    expect(res.panicChecklistActive).toBe(true);
    expect(res.actionTag).toBe('PANIC-CHECKLIST-LOOP');
  });

  it('auto-promotes idle engine to live if dtmf arrives before setup', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({ type: 'dtmf', digit: '1' });
    expect(engine.getSnapshot().status).toBe('live');
    expect(engine.getSnapshot().subsystems.fuelCellPurged).toBe(true);
  });

  it('resets session cleanly when setup arrives on an existing engine', async () => {
    const engine = new MissionRelayEngine({ onOutboundFrame: () => {} }, { tokenDelayMs: 0 });
    await engine.handleInbound({
      type: 'setup',
      sessionId: 'first-session',
      callSid: 'CA00000000000000000000000000000008',
      from: '+15550190079',
      to: '+15550100079',
      direction: 'inbound'
    });
    await engine.handleInbound({ type: 'dtmf', digit: '1' });
    expect(engine.getSnapshot().turnCount).toBe(1);

    await engine.handleInbound({
      type: 'setup',
      sessionId: 'second-session',
      callSid: 'CA00000000000000000000000000000009',
      from: '+15550190088',
      to: '+15550100079',
      direction: 'inbound'
    });
    const resetSnap = engine.getSnapshot();
    expect(resetSnap.sessionId).toBe('second-session');
    expect(resetSnap.turnCount).toBe(0);
    expect(resetSnap.subsystems.fuelCellPurged).toBe(false);
    expect(resetSnap.callerMasked).toBe('+1***0088');
  });
});

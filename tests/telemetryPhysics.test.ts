import { describe, expect, it } from 'vitest';
import {
  advanceTelemetryDrift,
  applyDtmfCommand,
  checkTerminalConditions,
  clampTelemetry,
  createInitialSubsystems,
  createInitialTelemetry,
  deriveCommanderMood,
  evaluateDeterministicVoiceTurn
} from '../shared/missionStory.ts';

describe('Orbital telemetry conservation & physics', () => {
  it('initializes Meridian-7 in pre-stabilization distress state', () => {
    const t = createInitialTelemetry();
    const s = createInitialSubsystems();
    expect(t.oxygenPct).toBe(68.0);
    expect(t.busVolts).toBe(22.4);
    expect(t.rcsTempC).toBe(410);
    expect(t.attitudeDeg).toBe(-6.0);
    expect(t.trustLevel).toBe(48);
    expect(s).toEqual({
      fuelCellPurged: false,
      auxBusOnline: false,
      retroAligned: false,
      chutesArmed: false
    });
  });

  it('clamps telemetry values within physical hardware limits', () => {
    const clamped = clampTelemetry({
      oxygenPct: 120.55,
      busVolts: -4.2,
      rcsTempC: 1999,
      attitudeDeg: -80,
      trustLevel: 140
    });
    expect(clamped).toEqual({
      oxygenPct: 100,
      busVolts: 0,
      rcsTempC: 1200,
      attitudeDeg: -30,
      trustLevel: 100
    });
  });

  it('drains O2 faster during panic checklist than after Fuel Cell #2 purge', () => {
    const base = createInitialTelemetry();
    const subUnpurged = createInitialSubsystems();
    const subPurged = { ...createInitialSubsystems(), fuelCellPurged: true };

    const panicDrift = advanceTelemetryDrift({
      telemetry: base,
      subsystems: subUnpurged,
      panicChecklistActive: true,
      turnCount: 1
    });
    const purgedDrift = advanceTelemetryDrift({
      telemetry: base,
      subsystems: subPurged,
      panicChecklistActive: false,
      turnCount: 1
    });

    expect(base.oxygenPct - panicDrift.oxygenPct).toBeCloseTo(6.2, 1);
    expect(base.oxygenPct - purgedDrift.oxygenPct).toBeCloseTo(2.0, 1);
  });

  it('credits O2 conservation relief when a barge-in cuts off checklist spiral', () => {
    const base = createInitialTelemetry();
    const sub = createInitialSubsystems();
    const normal = advanceTelemetryDrift({
      telemetry: base,
      subsystems: sub,
      panicChecklistActive: true,
      turnCount: 1,
      bargeInSaved: false
    });
    const barged = advanceTelemetryDrift({
      telemetry: base,
      subsystems: sub,
      panicChecklistActive: true,
      turnCount: 1,
      bargeInSaved: true
    });
    expect(barged.oxygenPct).toBeGreaterThan(normal.oxygenPct);
  });

  it('stabilizes bus voltage drain after AUX Bus B is online', () => {
    const base = createInitialTelemetry();
    const unstabilized = advanceTelemetryDrift({
      telemetry: base,
      subsystems: createInitialSubsystems(),
      panicChecklistActive: false,
      turnCount: 1
    });
    const stabilized = advanceTelemetryDrift({
      telemetry: base,
      subsystems: { ...createInitialSubsystems(), auxBusOnline: true },
      panicChecklistActive: false,
      turnCount: 1
    });
    expect(base.busVolts - unstabilized.busVolts).toBeCloseTo(0.9, 1);
    expect(base.busVolts - stabilized.busVolts).toBeCloseTo(0.2, 1);
  });

  it('stops attitude nose-down drift once Retro-RCS is aligned', () => {
    const base = { ...createInitialTelemetry(), attitudeDeg: 14.0 };
    const aligned = advanceTelemetryDrift({
      telemetry: base,
      subsystems: { ...createInitialSubsystems(), retroAligned: true },
      panicChecklistActive: false,
      turnCount: 2
    });
    expect(aligned.attitudeDeg).toBe(14.0);
  });
});

describe('DTMF patch-bay command sequence', () => {
  it('DTMF 1 purges Fuel Cell #2, drops RCS heat 110 C, and is idempotent on repeat', () => {
    const t0 = createInitialTelemetry();
    const s0 = createInitialSubsystems();
    const first = applyDtmfCommand('1', t0, s0, true);
    expect(first.subsystems.fuelCellPurged).toBe(true);
    expect(first.telemetry.rcsTempC).toBe(t0.rcsTempC - 110);
    expect(first.panicChecklistActive).toBe(false);
    expect(first.actionTag).toBe('FC2-PURGED');

    const second = applyDtmfCommand('1', first.telemetry, first.subsystems, false);
    expect(second.actionTag).toBe('DTMF-1-REPEAT');
    expect(second.telemetry.rcsTempC).toBe(first.telemetry.rcsTempC);
  });

  it('DTMF 2 transfers AUX Bus B and restores bus voltage +5.8V', () => {
    const t0 = createInitialTelemetry();
    const s0 = createInitialSubsystems();
    const res = applyDtmfCommand('2', t0, s0, true);
    expect(res.subsystems.auxBusOnline).toBe(true);
    expect(res.telemetry.busVolts).toBeCloseTo(28.2, 1);
    expect(res.actionTag).toBe('AUX-BUS-ONLINE');
  });

  it('DTMF 3 suffers low-voltage brownout if fired before AUX Bus B', () => {
    const t0 = createInitialTelemetry();
    const s0 = createInitialSubsystems();
    const res = applyDtmfCommand('3', t0, s0, false);
    expect(res.subsystems.retroAligned).toBe(false);
    expect(res.actionTag).toBe('RCS-BROWNOUT');
    expect(res.telemetry.attitudeDeg).toBe(0);
    expect(res.panicChecklistActive).toBe(true);
  });

  it('DTMF 3 locks +14.0 deg pitch when AUX Bus B is online', () => {
    const t0 = createInitialTelemetry();
    const s0 = createInitialSubsystems();
    const step2 = applyDtmfCommand('2', t0, s0, true);
    const step3 = applyDtmfCommand('3', step2.telemetry, step2.subsystems, false);
    expect(step3.subsystems.retroAligned).toBe(true);
    expect(step3.telemetry.attitudeDeg).toBe(14.0);
    expect(step3.actionTag).toBe('RETRO-LOCKED-14');
  });

  it('DTMF 9 triggers SAFE_SPLASHDOWN only when 1, 2, and 3 are completed safely', () => {
    let t = createInitialTelemetry();
    let s = createInitialSubsystems();
    ({ telemetry: t, subsystems: s } = applyDtmfCommand('1', t, s, true));
    ({ telemetry: t, subsystems: s } = applyDtmfCommand('2', t, s, false));
    ({ telemetry: t, subsystems: s } = applyDtmfCommand('3', t, s, false));
    const end = applyDtmfCommand('9', t, s, false);
    expect(end.ending).toBe('SAFE_SPLASHDOWN');
    expect(end.subsystems.chutesArmed).toBe(true);
  });

  it('DTMF 9 triggers HEATSHIELD_ABORT if fired off-attitude', () => {
    const res = applyDtmfCommand('9', createInitialTelemetry(), createInitialSubsystems(), false);
    expect(res.ending).toBe('HEATSHIELD_ABORT');
  });

  it('DTMF 9 triggers ORBITAL_DRIFT_LOSS if attitude locked via high voltage but Fuel Cell #2 unpurged', () => {
    const t = { ...createInitialTelemetry(), busVolts: 25.0, attitudeDeg: 14.0 };
    const s = {
      fuelCellPurged: false,
      auxBusOnline: false,
      retroAligned: true,
      chutesArmed: false
    };
    const res = applyDtmfCommand('9', t, s, false);
    expect(res.ending).toBe('ORBITAL_DRIFT_LOSS');
  });

  it('penalizes trust on unmapped DTMF digits', () => {
    const t0 = createInitialTelemetry();
    const res = applyDtmfCommand('7', t0, createInitialSubsystems(), false);
    expect(res.actionTag).toBe('DTMF-UNMAPPED');
    expect(res.telemetry.trustLevel).toBe(t0.trustLevel - 3);
  });
});

describe('Voice intent parsing, mood & terminal states', () => {
  it('recognizes callsign and boosts trust', () => {
    const t0 = createInitialTelemetry();
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'Meridian-7, this is Flight Director in Houston.',
      telemetry: t0,
      subsystems: createInitialSubsystems(),
      panicChecklistActive: true,
      turnCount: 0
    });
    expect(res.telemetry.trustLevel).toBeGreaterThan(t0.trustLevel);
  });

  it('aborts panic checklist on calm override command', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'Abort checklist, Commander Park. Hold and listen.',
      telemetry: createInitialTelemetry(),
      subsystems: createInitialSubsystems(),
      panicChecklistActive: true,
      turnCount: 0,
      bargeInSaved: true
    });
    expect(res.panicChecklistActive).toBe(false);
    expect(res.actionTag).toBe('CHECKLIST-OVERRIDDEN');
  });

  it('provides full telemetry readout on status inquiry', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'Report cabin oxygen, bus voltage, and pitch readout.',
      telemetry: createInitialTelemetry(),
      subsystems: createInitialSubsystems(),
      panicChecklistActive: true,
      turnCount: 0
    });
    expect(res.actionTag).toBe('TELEMETRY-READOUT');
    expect(res.reply).toContain('percent');
    expect(res.reply).toContain('volts');
  });

  it('executes purge over voice when trust is established by callsign', () => {
    const res = evaluateDeterministicVoiceTurn({
      voicePrompt: 'Flight Director directs purge Fuel Cell two now.',
      telemetry: createInitialTelemetry(),
      subsystems: createInitialSubsystems(),
      panicChecklistActive: true,
      turnCount: 0
    });
    expect(res.subsystems.fuelCellPurged).toBe(true);
    expect(res.actionTag).toBe('FC2-PURGED');
  });

  it('derives critical, panicked, guarded, and steady moods accurately', () => {
    expect(deriveCommanderMood({ ...createInitialTelemetry(), oxygenPct: 18 }, false)).toBe('critical');
    expect(deriveCommanderMood(createInitialTelemetry(), true)).toBe('panicked');
    expect(
      deriveCommanderMood(
        { oxygenPct: 60, busVolts: 28, rcsTempC: 350, attitudeDeg: 14, trustLevel: 72 },
        false
      )
    ).toBe('steady');
    expect(
      deriveCommanderMood(
        { oxygenPct: 60, busVolts: 22.4, rcsTempC: 400, attitudeDeg: 4, trustLevel: 50 },
        false
      )
    ).toBe('guarded');
  });

  it('detects all terminal boundary conditions', () => {
    expect(checkTerminalConditions({ ...createInitialTelemetry(), rcsTempC: 1100 }, 3)?.ending).toBe(
      'HEATSHIELD_ABORT'
    );
    expect(checkTerminalConditions({ ...createInitialTelemetry(), oxygenPct: 0 }, 3)?.ending).toBe(
      'ORBITAL_DRIFT_LOSS'
    );
    expect(checkTerminalConditions({ ...createInitialTelemetry(), busVolts: 15.0 }, 3)?.ending).toBe(
      'ORBITAL_DRIFT_LOSS'
    );
    expect(checkTerminalConditions({ ...createInitialTelemetry(), trustLevel: 9 }, 3)?.ending).toBe(
      'ORBITAL_DRIFT_LOSS'
    );
    expect(checkTerminalConditions(createInitialTelemetry(), 14)?.ending).toBe('ORBITAL_DRIFT_LOSS');
  });
});

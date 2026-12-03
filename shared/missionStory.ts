import type {
  CapsuleTelemetry,
  CommanderMood,
  DtmfCommandDigit,
  EndingId,
  SubsystemFlags
} from './protocol.ts';

export const CAPSULE_NAME = 'Orbital Capsule Meridian-7 (1979)';
export const COMMANDER_NAME = 'Commander Linnea Park';
export const FLIGHT_CONTROL_NAME = 'Houston Flight Relay 79';

export const TARGET_ATTITUDE_DEG = 14.0;
export const SAFE_ATTITUDE_MIN = 10.0;
export const SAFE_ATTITUDE_MAX = 18.0;
export const MIN_BUS_VOLTS_FOR_RETRO = 23.5;
export const CRITICAL_RCS_TEMP_C = 1100;
export const MAX_CHUTE_TEMP_C = 950;
export const MAX_MISSION_TURNS = 14;

export interface DtmfPatchCommand {
  digit: DtmfCommandDigit;
  code: string;
  label: string;
  detail: string;
}

export const DTMF_PATCH_COMMANDS: DtmfPatchCommand[] = [
  {
    digit: '1',
    code: 'FC2-PURGE',
    label: 'Purge Fuel Cell #2',
    detail: 'Vents trapped hydrogen, drops RCS manifold heat 110 C, slows O2 bleed'
  },
  {
    digit: '2',
    code: 'AUX-BUS-B',
    label: 'Transfer AUX Bus B',
    detail: 'Recovers bus voltage +5.8 V to power Retro-RCS gimbal valves'
  },
  {
    digit: '3',
    code: 'RCS-PITCH',
    label: 'Align Retro-RCS +14 deg',
    detail: 'Locks capsule nose attitude inside the +12 to +16 deg re-entry corridor'
  },
  {
    digit: '9',
    code: 'SM-JETTISON',
    label: 'Jettison SM & Arm Chutes',
    detail: 'Terminal sequence: separates service module and deploys drogue/main chutes'
  }
];

export const ENDING_DETAILS: Record<
  EndingId,
  {
    title: string;
    badge: string;
    summary: string;
  }
> = {
  SAFE_SPLASHDOWN: {
    title: 'Safe Pacific Splashdown',
    badge: 'Recovery Confirmed',
    summary:
      'Meridian-7 held +14 deg entry attitude through peak ionization. Main chutes deployed at 10,000 ft; Commander Park recovered aboard USS Hornet.'
  },
  ORBITAL_DRIFT_LOSS: {
    title: 'Orbital Drift Loss',
    badge: 'Signal Lost',
    summary:
      'Cabin O2 or main bus power collapsed before Retro-RCS ignition. Meridian-7 skipped out of the telemetry corridor on ballistic drift.'
  },
  HEATSHIELD_ABORT: {
    title: 'Heat-Shield Thermal Abort',
    badge: 'Thermal Breach',
    summary:
      'Service module separation occurred off-attitude or above thermal limit. Peak entry heating overwhelmed the ablative shield.'
  }
};

export function createInitialTelemetry(): CapsuleTelemetry {
  return {
    oxygenPct: 68.0,
    busVolts: 22.4,
    rcsTempC: 410,
    attitudeDeg: -6.0,
    trustLevel: 48
  };
}

export function createInitialSubsystems(): SubsystemFlags {
  return {
    fuelCellPurged: false,
    auxBusOnline: false,
    retroAligned: false,
    chutesArmed: false
  };
}

export function clampTelemetry(t: CapsuleTelemetry): CapsuleTelemetry {
  return {
    oxygenPct: Number(Math.max(0, Math.min(100, t.oxygenPct)).toFixed(1)),
    busVolts: Number(Math.max(0, Math.min(32, t.busVolts)).toFixed(1)),
    rcsTempC: Math.round(Math.max(20, Math.min(1200, t.rcsTempC))),
    attitudeDeg: Number(Math.max(-30, Math.min(45, t.attitudeDeg)).toFixed(1)),
    trustLevel: Math.round(Math.max(0, Math.min(100, t.trustLevel)))
  };
}

export function deriveCommanderMood(
  telemetry: CapsuleTelemetry,
  panicChecklistActive: boolean
): CommanderMood {
  if (telemetry.oxygenPct <= 24 || telemetry.rcsTempC >= 880 || telemetry.trustLevel <= 22) {
    return 'critical';
  }
  if (panicChecklistActive || telemetry.attitudeDeg < 0) {
    return 'panicked';
  }
  if (telemetry.trustLevel >= 66 && telemetry.busVolts >= 25.0) {
    return 'steady';
  }
  return 'guarded';
}

export function getWelcomeGreeting(): string {
  return 'Houston, this is Meridian-7 on backup VHF. Telemetry uplink is gone, bus voltage is sagging, and I am nose-down at minus six degrees. Confirm Flight Director callsign.';
}

export const PANIC_CHECKLIST_LINES = [
  'Caution and warning lamp seven is flashing. Reading emergency checklist section four alpha, item one verify master breaker, item two check cabin relief valve, item three check inverter phase B, item four cycle glycol pump, item five monitor fuel cell stack pressure, item six...',
  'Master alarm on RCS manifold! Running backup reentry checklist line twelve, check propellant isolation valve A, check isolation valve B, verify pitch rate gyro bias, check drogue mortar continuity, check...'
];

export interface PhysicsTurnInput {
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  panicChecklistActive: boolean;
  turnCount: number;
  bargeInSaved?: boolean;
}

/**
 * Conservation & drift physics per voice turn:
 * - O2 drains faster if panicked (-6.5%) or unpurged (-4.5%), slower once Fuel Cell #2 purged (-2.0%).
 *   A timely barge-in saves ~2.0% O2 by cutting off checklist hypoxia spiral.
 * - Bus voltage drops -0.9V/turn on shorted Main Bus A, or -0.2V/turn on AUX Bus B.
 * - RCS temperature rises +55C/turn while nose-down/unpurged, +25C/turn if purged, +10C/turn if aligned.
 * - Attitude drifts -2.2 deg/turn if Retro-RCS is not aligned.
 */
export function advanceTelemetryDrift(input: PhysicsTurnInput): CapsuleTelemetry {
  const { telemetry, subsystems, panicChecklistActive, bargeInSaved } = input;
  const o2Drain = subsystems.fuelCellPurged
    ? 2.0
    : panicChecklistActive
      ? 6.2
      : 4.4;
  const o2Relief = bargeInSaved ? 1.8 : 0;

  const voltDrain = subsystems.auxBusOnline ? 0.2 : 0.9;
  const tempRise = subsystems.retroAligned
    ? 12
    : subsystems.fuelCellPurged
      ? 26
      : 54;
  const attitudeDrift = subsystems.retroAligned ? 0 : -2.2;

  return clampTelemetry({
    oxygenPct: telemetry.oxygenPct - o2Drain + o2Relief,
    busVolts: telemetry.busVolts - voltDrain,
    rcsTempC: telemetry.rcsTempC + tempRise,
    attitudeDeg: telemetry.attitudeDeg + attitudeDrift,
    trustLevel: telemetry.trustLevel
  });
}

export interface DtmfEvaluationResult {
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  panicChecklistActive: boolean;
  reply: string;
  actionTag: string;
  ending: EndingId | null;
  endingReason: string | null;
}

export function applyDtmfCommand(
  digit: string,
  telemetry: CapsuleTelemetry,
  subsystems: SubsystemFlags,
  panicChecklistActive: boolean
): DtmfEvaluationResult {
  const nextSub = { ...subsystems };
  let nextTel = { ...telemetry };
  let nextPanic = panicChecklistActive;

  if (digit === '1') {
    if (nextSub.fuelCellPurged) {
      return {
        telemetry: nextTel,
        subsystems: nextSub,
        panicChecklistActive: nextPanic,
        reply: 'Fuel Cell two is already vented, Flight. Hydrogen line pressure reads zero.',
        actionTag: 'DTMF-1-REPEAT',
        ending: null,
        endingReason: null
      };
    }
    nextSub.fuelCellPurged = true;
    nextPanic = false;
    nextTel = clampTelemetry({
      ...nextTel,
      rcsTempC: nextTel.rcsTempC - 110,
      oxygenPct: nextTel.oxygenPct + 2.5,
      trustLevel: nextTel.trustLevel + 10
    });
    return {
      telemetry: nextTel,
      subsystems: nextSub,
      panicChecklistActive: false,
      reply: `Copy DTMF one, purging Fuel Cell two now. Manifold heat dropped to ${nextTel.rcsTempC} C and cabin O2 bleed is slowing.`,
      actionTag: 'FC2-PURGED',
      ending: null,
      endingReason: null
    };
  }

  if (digit === '2') {
    if (nextSub.auxBusOnline) {
      return {
        telemetry: nextTel,
        subsystems: nextSub,
        panicChecklistActive: nextPanic,
        reply: 'AUX Bus B is already latched, Flight. Bus holds steady at ' + nextTel.busVolts.toFixed(1) + ' volts.',
        actionTag: 'DTMF-2-REPEAT',
        ending: null,
        endingReason: null
      };
    }
    nextSub.auxBusOnline = true;
    nextPanic = false;
    nextTel = clampTelemetry({
      ...nextTel,
      busVolts: nextTel.busVolts + 5.8,
      trustLevel: nextTel.trustLevel + 10
    });
    return {
      telemetry: nextTel,
      subsystems: nextSub,
      panicChecklistActive: false,
      reply: `AUX Bus B transfer complete. Main instrumentation jumped to ${nextTel.busVolts.toFixed(1)} volts, gimbal valves are armed.`,
      actionTag: 'AUX-BUS-ONLINE',
      ending: null,
      endingReason: null
    };
  }

  if (digit === '3') {
    if (nextTel.busVolts < MIN_BUS_VOLTS_FOR_RETRO && !nextSub.auxBusOnline) {
      nextTel = clampTelemetry({
        ...nextTel,
        attitudeDeg: nextTel.attitudeDeg + 6.0,
        rcsTempC: nextTel.rcsTempC + 35,
        trustLevel: nextTel.trustLevel - 4
      });
      return {
        telemetry: nextTel,
        subsystems: nextSub,
        panicChecklistActive: true,
        reply: `Retro-RCS valve browned out at ${nextTel.busVolts.toFixed(1)} volts! Pitch only nudged to ${nextTel.attitudeDeg.toFixed(1)} degrees. Transfer AUX Bus B on key two first!`,
        actionTag: 'RCS-BROWNOUT',
        ending: null,
        endingReason: null
      };
    }
    nextSub.retroAligned = true;
    nextPanic = false;
    nextTel = clampTelemetry({
      ...nextTel,
      attitudeDeg: TARGET_ATTITUDE_DEG,
      rcsTempC: nextTel.rcsTempC - 25,
      trustLevel: nextTel.trustLevel + 12
    });
    return {
      telemetry: nextTel,
      subsystems: nextSub,
      panicChecklistActive: false,
      reply: `Retro-RCS burn complete. Pitch locked at plus ${nextTel.attitudeDeg.toFixed(1)} degrees inside the safe entry corridor. Ready for service module separation on key nine.`,
      actionTag: 'RETRO-LOCKED-14',
      ending: null,
      endingReason: null
    };
  }

  if (digit === '9') {
    nextSub.chutesArmed = true;
    const attitudeSafe =
      nextSub.retroAligned &&
      nextTel.attitudeDeg >= SAFE_ATTITUDE_MIN &&
      nextTel.attitudeDeg <= SAFE_ATTITUDE_MAX;
    const thermalSafe = nextTel.rcsTempC < MAX_CHUTE_TEMP_C;
    const powerAndAirSafe = nextSub.auxBusOnline && nextSub.fuelCellPurged && nextTel.oxygenPct > 15;

    if (attitudeSafe && thermalSafe && powerAndAirSafe) {
      nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 15 });
      return {
        telemetry: nextTel,
        subsystems: nextSub,
        panicChecklistActive: false,
        reply:
          'Service module jettisoned cleanly, heat shield holding at plus fourteen degrees. Drogue chute out, main canopies inflated! Thank you, Flight.',
        actionTag: 'SAFE-SPLASHDOWN',
        ending: 'SAFE_SPLASHDOWN',
        endingReason: 'All subsystems nominal at service module separation.'
      };
    }

    if (!attitudeSafe || !thermalSafe) {
      return {
        telemetry: nextTel,
        subsystems: nextSub,
        panicChecklistActive: false,
        reply: `Separation fired off-corridor at ${nextTel.attitudeDeg.toFixed(1)} degrees and ${nextTel.rcsTempC} C! Plasma shear across the forward ring—losing canopy risers!`,
        actionTag: 'HEATSHIELD-ABORT',
        ending: 'HEATSHIELD_ABORT',
        endingReason: !attitudeSafe
          ? `Service module jettisoned at unsafe attitude (${nextTel.attitudeDeg.toFixed(1)} deg).`
          : `Service module jettisoned above thermal threshold (${nextTel.rcsTempC} C).`
      };
    }

    return {
      telemetry: nextTel,
      subsystems: nextSub,
      panicChecklistActive: false,
      reply:
        'Service module separated without stabilized fuel cell and bus power! Cabin pressure and guidance dropping below recovery floor.',
      actionTag: 'ORBITAL-DRIFT-LOSS',
      ending: 'ORBITAL_DRIFT_LOSS',
      endingReason: 'Premature separation before Fuel Cell #2 purge and AUX Bus B stabilization.'
    };
  }

  nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel - 3 });
  return {
    telemetry: nextTel,
    subsystems: nextSub,
    panicChecklistActive: nextPanic,
    reply: `Key ${digit} is unmapped on the 1979 patch bay. Use 1 to purge Fuel Cell two, 2 for AUX Bus B, 3 for Retro-RCS pitch, or 9 to jettison.`,
    actionTag: 'DTMF-UNMAPPED',
    ending: null,
    endingReason: null
  };
}

export function checkTerminalConditions(
  telemetry: CapsuleTelemetry,
  turnCount: number
): { ending: EndingId; reason: string } | null {
  if (telemetry.rcsTempC >= CRITICAL_RCS_TEMP_C) {
    return {
      ending: 'HEATSHIELD_ABORT',
      reason: `RCS manifold temperature reached ${telemetry.rcsTempC} C thermal breach.`
    };
  }
  if (telemetry.oxygenPct <= 0) {
    return {
      ending: 'ORBITAL_DRIFT_LOSS',
      reason: 'Cabin oxygen depleted to 0.0%.'
    };
  }
  if (telemetry.busVolts <= 15.5) {
    return {
      ending: 'ORBITAL_DRIFT_LOSS',
      reason: `Main bus collapsed to ${telemetry.busVolts.toFixed(1)} V.`
    };
  }
  if (telemetry.trustLevel <= 10) {
    return {
      ending: 'ORBITAL_DRIFT_LOSS',
      reason: 'Commander Park severed ground relay after trust collapsed.'
    };
  }
  if (turnCount >= MAX_MISSION_TURNS) {
    return {
      ending: 'ORBITAL_DRIFT_LOSS',
      reason: 'Re-entry window expired before service module separation.'
    };
  }
  return null;
}

export interface VoiceTurnEvaluation {
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  panicChecklistActive: boolean;
  reply: string;
  interruptible: boolean;
  actionTag: string;
  ending: EndingId | null;
  endingReason: string | null;
}

export function evaluateDeterministicVoiceTurn(input: {
  voicePrompt: string;
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  panicChecklistActive: boolean;
  turnCount: number;
  bargeInSaved?: boolean;
}): VoiceTurnEvaluation {
  const text = input.voicePrompt.toLowerCase().trim();
  const nextSub = { ...input.subsystems };
  let nextTel = advanceTelemetryDrift({
    telemetry: input.telemetry,
    subsystems: nextSub,
    panicChecklistActive: input.panicChecklistActive,
    turnCount: input.turnCount,
    bargeInSaved: input.bargeInSaved
  });
  let nextPanic = input.panicChecklistActive;
  let actionTag = 'VOICE-COMMS';
  let interruptible = true;
  let reply = '';

  const acknowledgesIdentity =
    /\b(flight|director|houston|ksc|meridian|linnea|park|capcom|copy|roger)\b/.test(text);
  const asksToAbortChecklist =
    /\b(abort|stop|belay|skip|hold|quiet|breathe|listen|focus|silence)\b/.test(text);
  const asksStatus =
    /\b(status|readout|telemetry|oxygen|o2|volt|bus|temp|temperature|attitude|pitch|report|what do you see)\b/.test(
      text
    );
  const commandsPurge =
    /\b(purge|vent|fc2|key one|press 1|dtmf 1)\b/.test(text) ||
    (/\bfuel cell\b/.test(text) && /\b(purge|vent|clear|flush)\b/.test(text));
  const commandsAuxBus =
    /\b(aux|bus b|key two|press 2|dtmf 2)\b/.test(text) ||
    (/\b(battery|power|bus|voltage)\b/.test(text) && /\b(transfer|switch|swap|restore|engage|enable)\b/.test(text));
  const commandsRetro =
    /\b(retro|rcs|fourteen|14|align|burn|gimbal|key three|press 3|dtmf 3)\b/.test(text) ||
    (/\b(pitch|attitude)\b/.test(text) && /\b(set|trim|hold|lock|adjust|fix)\b/.test(text));
  const commandsJettison =
    /\b(jettison|separate|separation|chute|chutes|parachute|splashdown|key nine|press 9|dtmf 9)\b/.test(
      text
    );

  if (acknowledgesIdentity) {
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 8 });
  }

  if (input.bargeInSaved || asksToAbortChecklist) {
    nextPanic = false;
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 9 });
    actionTag = 'CHECKLIST-OVERRIDDEN';
  }

  // Handle explicit system commands over voice when trust is sufficient or paired with barge-in
  if (commandsJettison) {
    const dtmfRes = applyDtmfCommand('9', nextTel, nextSub, nextPanic);
    return {
      ...dtmfRes,
      interruptible: false
    };
  }

  if (commandsPurge && !nextSub.fuelCellPurged) {
    if (nextTel.trustLevel >= 45 || acknowledgesIdentity || input.bargeInSaved) {
      const res = applyDtmfCommand('1', nextTel, nextSub, nextPanic);
      return { ...res, interruptible: true };
    }
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 4 });
    reply =
      'Say again with Flight Director confirmation before I vent Fuel Cell two, or pulse DTMF key one directly on the patch bay.';
    actionTag = 'CONFIRM-FC2';
  } else if (commandsAuxBus && !nextSub.auxBusOnline) {
    if (nextTel.trustLevel >= 45 || acknowledgesIdentity || input.bargeInSaved) {
      const res = applyDtmfCommand('2', nextTel, nextSub, nextPanic);
      return { ...res, interruptible: true };
    }
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 4 });
    reply =
      'Bus A is shorting hard. Confirm AUX Bus B transfer by callsign or send DTMF key two on the patch bay.';
    actionTag = 'CONFIRM-AUX-BUS';
  } else if (commandsRetro && !nextSub.retroAligned) {
    if (nextTel.trustLevel >= 48 || acknowledgesIdentity || input.bargeInSaved) {
      const res = applyDtmfCommand('3', nextTel, nextSub, nextPanic);
      return { ...res, interruptible: true };
    }
    reply =
      'I need bus stability and Flight Director mark before firing Retro-RCS. Check voltage on key two, then pulse key three.';
    actionTag = 'CONFIRM-RETRO';
  } else if (asksStatus) {
    nextPanic = false;
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel + 6 });
    const pendingSteps = [
      !nextSub.fuelCellPurged ? 'key 1 Fuel Cell purge' : null,
      !nextSub.auxBusOnline ? 'key 2 AUX Bus B' : null,
      !nextSub.retroAligned ? 'key 3 Retro-RCS +14 deg' : null,
      nextSub.fuelCellPurged && nextSub.auxBusOnline && nextSub.retroAligned
        ? 'key 9 Service Module jettison'
        : null
    ].filter(Boolean);
    reply = `Telemetry check: O2 at ${nextTel.oxygenPct.toFixed(1)} percent, bus ${nextTel.busVolts.toFixed(1)} volts, RCS manifold ${nextTel.rcsTempC} C, pitch ${nextTel.attitudeDeg.toFixed(1)} degrees. Pending: ${pendingSteps.join(', ')}.`;
    actionTag = 'TELEMETRY-READOUT';
  } else if (input.bargeInSaved || asksToAbortChecklist) {
    reply = `Checklist halted, Flight. O2 is ${nextTel.oxygenPct.toFixed(1)} percent and pitch is ${nextTel.attitudeDeg.toFixed(1)} degrees. Give me key one to purge Fuel Cell two or key two for AUX Bus B.`;
  } else if (acknowledgesIdentity) {
    nextPanic = true;
    const checklistLine = PANIC_CHECKLIST_LINES[input.turnCount % PANIC_CHECKLIST_LINES.length];
    reply = `Copy Flight Director, voice link locked. ${checklistLine}`;
    actionTag = 'PANIC-CHECKLIST-LOOP';
  } else {
    nextTel = clampTelemetry({ ...nextTel, trustLevel: nextTel.trustLevel - 6 });
    nextPanic = true;
    reply = `Say again Flight, static is breaking through! Pitch is ${nextTel.attitudeDeg.toFixed(1)} degrees and I am falling back to emergency tape: ${PANIC_CHECKLIST_LINES[0]}`;
    actionTag = 'STATIC-MISUNDERSTOOD';
  }

  const terminal = checkTerminalConditions(nextTel, input.turnCount + 1);
  if (terminal) {
    return {
      telemetry: nextTel,
      subsystems: nextSub,
      panicChecklistActive: false,
      reply:
        terminal.ending === 'HEATSHIELD_ABORT'
          ? `Manifold temperature hit ${nextTel.rcsTempC} C! Forward seal failing—losing carrier!`
          : `Meridian-7 power and air falling below threshold. Switching to beacon only—losing you, Houston.`,
      interruptible: false,
      actionTag: terminal.ending,
      ending: terminal.ending,
      endingReason: terminal.reason
    };
  }

  return {
    telemetry: nextTel,
    subsystems: nextSub,
    panicChecklistActive: nextPanic,
    reply,
    interruptible,
    actionTag,
    ending: null,
    endingReason: null
  };
}

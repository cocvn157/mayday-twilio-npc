export type EndingId =
  | 'SAFE_SPLASHDOWN'
  | 'ORBITAL_DRIFT_LOSS'
  | 'HEATSHIELD_ABORT';

export type CommanderMood = 'panicked' | 'guarded' | 'steady' | 'critical';

export type DtmfCommandDigit = '1' | '2' | '3' | '9';

export interface SetupMessage {
  type: 'setup';
  sessionId: string;
  callSid: string;
  from: string;
  to: string;
  direction: 'inbound' | 'outbound-api' | 'outbound-dial';
  callerName?: string;
  customParameters?: Record<string, string>;
}

export interface PromptMessage {
  type: 'prompt';
  voicePrompt: string;
  lang?: string;
  last?: boolean;
}

export interface InterruptMessage {
  type: 'interrupt';
  utteranceUntilInterrupt: string;
  durationUntilInterruptMs: number;
}

export interface DtmfMessage {
  type: 'dtmf';
  digit: string;
}

export interface ErrorMessage {
  type: 'error';
  description: string;
}

export type ConversationRelayInbound =
  | SetupMessage
  | PromptMessage
  | InterruptMessage
  | DtmfMessage
  | ErrorMessage;

export interface TextTokenMessage {
  type: 'text';
  token: string;
  last: boolean;
  interruptible?: boolean;
  preemptible?: boolean;
}

export interface PlayMediaMessage {
  type: 'play';
  source: string;
  loop?: number;
  interruptible?: boolean;
  preemptible?: boolean;
}

export interface SendDigitsMessage {
  type: 'sendDigits';
  digits: string;
}

export interface EndSessionMessage {
  type: 'end';
  handoffData?: string;
}

export type ConversationRelayOutbound =
  | TextTokenMessage
  | PlayMediaMessage
  | SendDigitsMessage
  | EndSessionMessage;

export interface CapsuleTelemetry {
  oxygenPct: number;
  busVolts: number;
  rcsTempC: number;
  attitudeDeg: number;
  trustLevel: number;
}

export interface SubsystemFlags {
  fuelCellPurged: boolean;
  auxBusOnline: boolean;
  retroAligned: boolean;
  chutesArmed: boolean;
}

export interface TelemetrySample extends CapsuleTelemetry {
  turn: number;
  event: string;
}

export interface TranscriptEntry {
  id: string;
  speaker: 'park' | 'director' | 'system';
  text: string;
  timestamp: string;
  interrupted?: boolean;
  dtmf?: string;
  actionTag?: string;
}

export interface WireFrameLog {
  id: string;
  seq: number;
  direction: 'in' | 'out';
  frameType: string;
  payload: ConversationRelayInbound | ConversationRelayOutbound;
  timestamp: string;
}

export interface MissionHandoffPayload {
  outcome: EndingId;
  capsule: string;
  commander: string;
  callSid: string;
  sessionId: string;
  callerMasked: string;
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  dtmfSequence: string[];
  turnCount: number;
  bargeInCount: number;
  summary: string;
  timestamp: string;
}

export interface MissionSnapshot {
  sessionId: string;
  callSid: string;
  callerMasked: string;
  status: 'idle' | 'live' | 'ended';
  mood: CommanderMood;
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  history: TelemetrySample[];
  dtmfHistory: string[];
  panicChecklistActive: boolean;
  bargeInCount: number;
  bargeInOverrideCount: number;
  turnCount: number;
  ending: EndingId | null;
  endingReason: string | null;
  handoffPayload: MissionHandoffPayload | null;
  lastInterruptedUtterance: string | null;
}

export interface OpsFeedEvent {
  kind: 'snapshot' | 'transcript' | 'wire' | 'handoff';
  sessionId: string;
  snapshot?: MissionSnapshot;
  transcriptEntry?: TranscriptEntry;
  wireFrame?: WireFrameLog;
  handoff?: MissionHandoffPayload;
}

export interface MissionLogRecord {
  missionId: string;
  callSid: string;
  receivedAt: string;
  debrief: Record<string, unknown>;
}

export function maskPhoneNumber(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (!digits) return '+1***0079';
  const tail = digits.slice(-4);
  const prefix = digits.startsWith('+') ? digits.slice(0, 2) : '+1';
  return `${prefix}***${tail}`;
}

export function scrubString(value: string): string {
  return value
    .replace(/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[REDACTED_PHONE]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\b(?:Bearer\s+)?[A-Za-z0-9_-]{24,}\b/g, (match) => {
      if (/^CA[0-9a-f]{32}$/i.test(match)) return match;
      if (/^(SAFE_SPLASHDOWN|ORBITAL_DRIFT_LOSS|HEATSHIELD_ABORT)$/.test(match)) return match;
      return '[REDACTED_TOKEN]';
    });
}

const SENSITIVE_KEYS = new Set([
  'phone',
  'from',
  'to',
  'caller',
  'authtoken',
  'token',
  'secret',
  'apikey',
  'password',
  'authorization'
]);

export function scrubMissionObject(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const normalizedKey = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SENSITIVE_KEYS.has(normalizedKey)) {
      if (typeof v === 'string' && (normalizedKey === 'phone' || normalizedKey === 'from' || normalizedKey === 'to')) {
        out[k] = maskPhoneNumber(v);
      } else {
        out[k] = '[REDACTED]';
      }
      continue;
    }
    if (typeof v === 'string') {
      out[k] = scrubString(v);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === 'string'
          ? scrubString(item)
          : item && typeof item === 'object'
            ? scrubMissionObject(item as Record<string, unknown>)
            : item
      );
    } else if (v && typeof v === 'object') {
      out[k] = scrubMissionObject(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function serializeHandoffData(payload: MissionHandoffPayload): string {
  const scrubbed = scrubMissionObject(payload as unknown as Record<string, unknown>);
  return JSON.stringify(scrubbed);
}

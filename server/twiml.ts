import crypto from 'node:crypto';
import type { EndingId } from '../shared/protocol.ts';
import {
  CAPSULE_NAME,
  COMMANDER_NAME,
  FLIGHT_CONTROL_NAME,
  getWelcomeGreeting
} from '../shared/missionStory.ts';

export interface TwimlOptions {
  wsUrl: string;
  missionLogActionUrl: string;
  welcomeGreeting?: string;
  voice?: string;
  transcriptionProvider?: string;
  customParameters?: Record<string, string>;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildConversationRelayTwiML(options: TwimlOptions): string {
  const voice = options.voice || 'Google.en-US-Chirp3-HD-Aoede';
  const transcriptionProvider = options.transcriptionProvider || 'Deepgram';
  const greeting = options.welcomeGreeting || getWelcomeGreeting();

  const params: Record<string, string> = {
    capsule: CAPSULE_NAME,
    commander: COMMANDER_NAME,
    flightControl: FLIGHT_CONTROL_NAME,
    ...(options.customParameters || {})
  };

  const paramTags = Object.entries(params)
    .map(
      ([name, val]) =>
        `      <Parameter name="${escapeXml(name)}" value="${escapeXml(val)}" />`
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Connect action="${escapeXml(options.missionLogActionUrl)}" method="POST">`,
    `    <ConversationRelay url="${escapeXml(options.wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" dtmfDetection="true" interruptible="true" voice="${escapeXml(voice)}" transcriptionProvider="${escapeXml(transcriptionProvider)}">`,
    paramTags,
    '    </ConversationRelay>',
    '  </Connect>',
    '</Response>'
  ].join('\n');
}

export function buildMissionEndTwiML(
  outcome: EndingId | string,
  directorPhone?: string
): string {
  let spoken = 'Meridian-7 mission telemetry archived. Closing backup VHF relay.';
  if (outcome === 'SAFE_SPLASHDOWN') {
    spoken =
      'Meridian-7 splashdown confirmed in Pacific recovery zone. Commander Park safe.';
  } else if (outcome === 'HEATSHIELD_ABORT') {
    spoken =
      'Meridian-7 thermal breach during separation. Mission black-box log sealed.';
  } else if (outcome === 'ORBITAL_DRIFT_LOSS') {
    spoken =
      'Meridian-7 carrier lost on orbital drift. Switching to recovery beacon log.';
  }

  if (outcome === 'SAFE_SPLASHDOWN' && directorPhone) {
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Response>',
      `  <Say>${escapeXml(spoken)}</Say>`,
      `  <Dial>${escapeXml(directorPhone)}</Dial>`,
      '</Response>'
    ].join('\n');
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Say>${escapeXml(spoken)}</Say>`,
    '  <Hangup/>',
    '</Response>'
  ].join('\n');
}

export function parseRequestPayload(
  rawBody: string,
  contentType = ''
): Record<string, string> {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    return {};
  }
  if (contentType.includes('application/json') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        result[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
      return result;
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(trimmed);
  const out: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    out[key] = value;
  }
  return out;
}

export function verifyTwilioSignature(
  fullUrl: string,
  params: Record<string, string>,
  signatureHeader: string,
  authToken: string
): boolean {
  if (!signatureHeader || !authToken) {
    return false;
  }
  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  const expected = crypto
    .createHmac('sha1', authToken)
    .update(data, 'utf8')
    .digest('base64');

  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildConversationRelayTwiML,
  buildMissionEndTwiML,
  escapeXml,
  parseRequestPayload,
  verifyTwilioSignature
} from '../server/twiml.ts';
import { maskPhoneNumber, scrubMissionObject, scrubString } from '../shared/protocol.ts';

describe('TwiML generation & XML escaping', () => {
  it('escapes all reserved XML characters', () => {
    expect(escapeXml(`A & B <"tag"> 'test'`)).toBe(
      'A &amp; B &lt;&quot;tag&quot;&gt; &apos;test&apos;'
    );
  });

  it('builds valid ConversationRelay TwiML with action=/mission-log and dtmfDetection', () => {
    const xml = buildConversationRelayTwiML({
      wsUrl: 'wss://mayday-capsule-79.onrender.com/ws/conversation-relay?env=prod&v=1',
      missionLogActionUrl: 'https://mayday-capsule-79.onrender.com/mission-log',
      customParameters: {
        callSid: 'CA1234567890abcdef1234567890abcdef',
        note: 'O2 < 70% & "urgent"'
      }
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<Connect action="https://mayday-capsule-79.onrender.com/mission-log" method="POST">');
    expect(xml).toContain('dtmfDetection="true"');
    expect(xml).toContain('interruptible="true"');
    expect(xml).toContain('env=prod&amp;v=1');
    expect(xml).toContain('O2 &lt; 70% &amp; &quot;urgent&quot;');
  });

  it('builds mission end TwiML for all three endings and optional director Dial', () => {
    const splashHangup = buildMissionEndTwiML('SAFE_SPLASHDOWN');
    expect(splashHangup).toContain('<Say>');
    expect(splashHangup).toContain('<Hangup/>');

    const splashDial = buildMissionEndTwiML('SAFE_SPLASHDOWN', '+15550109988');
    expect(splashDial).toContain('<Dial>+15550109988</Dial>');

    const abortXml = buildMissionEndTwiML('HEATSHIELD_ABORT');
    expect(abortXml).toContain('thermal breach');
    expect(abortXml).toContain('<Hangup/>');

    const driftXml = buildMissionEndTwiML('ORBITAL_DRIFT_LOSS');
    expect(driftXml).toContain('orbital drift');
  });
});

describe('Twilio signature verification & payload parsing', () => {
  it('parses form-urlencoded, JSON, empty, and broken payloads safely', () => {
    expect(parseRequestPayload('CallSid=CA79&From=%2B15550190079', 'application/x-www-form-urlencoded')).toEqual({
      CallSid: 'CA79',
      From: '+15550190079'
    });
    expect(parseRequestPayload('{"to":"+15550190079","count":2}', 'application/json')).toEqual({
      to: '+15550190079',
      count: '2'
    });
    expect(parseRequestPayload('   ')).toEqual({});
    expect(parseRequestPayload('{broken-json', 'application/json')).toEqual({});
  });

  it('verifies authentic Twilio HMAC-SHA1 signature and rejects tampering', () => {
    const testAuth = 'example-verification-token-for-unit-test';
    const url = 'https://mayday-capsule-79.onrender.com/twiml';
    const params = {
      CallSid: 'CA1234567890abcdef1234567890abcdef',
      From: '+15550190079',
      To: '+15550100079'
    };

    const data =
      url +
      Object.keys(params)
        .sort()
        .map((k) => k + params[k as keyof typeof params])
        .join('');
    const validSig = crypto.createHmac('sha1', testAuth).update(data, 'utf8').digest('base64');

    expect(verifyTwilioSignature(url, params, validSig, testAuth)).toBe(true);
    expect(verifyTwilioSignature(url + '?x=1', params, validSig, testAuth)).toBe(false);
    expect(verifyTwilioSignature(url, { ...params, From: '+15550000000' }, validSig, testAuth)).toBe(false);
    expect(verifyTwilioSignature(url, params, 'invalid-sig', testAuth)).toBe(false);
    expect(verifyTwilioSignature(url, params, '', testAuth)).toBe(false);
  });
});

describe('Mission debrief PII & credential scrubbing', () => {
  it('masks phone numbers cleanly', () => {
    expect(maskPhoneNumber('+15550190079')).toBe('+1***0079');
    expect(maskPhoneNumber('')).toBe('+1***0079');
  });

  it('scrubs phones, emails, and long tokens while keeping CallSid and EndingId intact', () => {
    const text =
      'Caller +1-555-867-5309 emailed test@nasa.example with CA1234567890abcdef1234567890abcdef and SAFE_SPLASHDOWN and secret ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
    const scrubbed = scrubString(text);
    expect(scrubbed).not.toContain('867-5309');
    expect(scrubbed).not.toContain('test@nasa.example');
    expect(scrubbed).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ123456');
    expect(scrubbed).toContain('CA1234567890abcdef1234567890abcdef');
    expect(scrubbed).toContain('SAFE_SPLASHDOWN');
  });

  it('scrubs sensitive keys recursively inside handoffData objects', () => {
    const dirty = {
      outcome: 'SAFE_SPLASHDOWN',
      from: '+15550190079',
      authToken: 'secret-value-here',
      nested: {
        emailNote: 'reach park@meridian.org',
        apiKey: 'should-be-redacted'
      }
    };
    const clean = scrubMissionObject(dirty);
    expect(clean.from).toBe('+1***0079');
    expect(clean.authToken).toBe('[REDACTED]');
    expect((clean.nested as Record<string, unknown>).apiKey).toBe('[REDACTED]');
    expect((clean.nested as Record<string, unknown>).emailNote).toBe('reach [REDACTED_EMAIL]');
  });
});

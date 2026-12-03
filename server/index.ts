import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { MissionRelayEngine, createEnvLlmAdapter } from '../shared/telemetryEngine.ts';
import {
  type ConversationRelayInbound,
  type MissionHandoffPayload,
  type MissionLogRecord,
  type MissionSnapshot,
  type OpsFeedEvent,
  scrubMissionObject
} from '../shared/protocol.ts';
import {
  buildConversationRelayTwiML,
  buildMissionEndTwiML,
  parseRequestPayload
} from './twiml.ts';

export interface ServerOptions {
  port?: number;
  host?: string;
  tokenDelayMs?: number;
  staticDir?: string;
}

export interface MaydayServerHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
  getSessions: () => MissionSnapshot[];
  getMissionLogs: () => MissionLogRecord[];
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
};

function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > 256 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(body));
}

function inferPublicOrigin(req: http.IncomingMessage, fallbackPort: number): {
  httpOrigin: string;
  wsOrigin: string;
} {
  const protoHeader = (req.headers['x-forwarded-proto'] as string) || 'http';
  const proto = protoHeader.split(',')[0].trim();
  const hostHeader =
    (req.headers['x-forwarded-host'] as string) ||
    req.headers.host ||
    `127.0.0.1:${fallbackPort}`;
  const wsProto = proto === 'https' ? 'wss' : 'ws';
  return {
    httpOrigin: `${proto}://${hostHeader}`,
    wsOrigin: `${wsProto}://${hostHeader}`
  };
}

export async function createMaydayServer(
  options: ServerOptions = {}
): Promise<MaydayServerHandle> {
  const port = options.port ?? Number(process.env.PORT || 8787);
  const host = options.host ?? '127.0.0.1';
  const tokenDelayMs = options.tokenDelayMs ?? 22;
  const startedAt = Date.now();

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = options.staticDir ?? path.resolve(__dirname, '../dist');

  const engines = new Map<string, MissionRelayEngine>();
  const opsClients = new Set<WebSocket>();
  const relaySockets = new Set<WebSocket>();
  const missionLogs: MissionLogRecord[] = [];
  let totalCalls = 0;

  const broadcastOps = (event: OpsFeedEvent) => {
    const serialized = JSON.stringify(event);
    for (const client of opsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET' && urlPath === '/api/health') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'mayday-capsule-79',
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        activeSessions: engines.size,
        totalCalls,
        missionLogCount: missionLogs.length
      });
      return;
    }

    if (method === 'GET' && urlPath === '/api/sessions') {
      const sessions = Array.from(engines.values()).map((engine) => engine.getSnapshot());
      sendJson(res, 200, { sessions, missionLogs: missionLogs.slice(-20) });
      return;
    }

    if (method === 'GET' && urlPath === '/mission-log') {
      sendJson(res, 200, { logs: [...missionLogs].reverse() });
      return;
    }

    if (method === 'POST' && urlPath === '/twiml') {
      try {
        const raw = await readRawBody(req);
        const body = parseRequestPayload(raw, req.headers['content-type'] || '');
        const { httpOrigin, wsOrigin } = inferPublicOrigin(req, port);
        const xml = buildConversationRelayTwiML({
          wsUrl: `${wsOrigin}/ws/conversation-relay`,
          missionLogActionUrl: `${httpOrigin}/mission-log`,
          customParameters: {
            callSid: body.CallSid || 'CA-LOCAL-M79',
            callerFrom: body.From || 'unknown'
          }
        });
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(xml);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (method === 'POST' && (urlPath === '/mission-log' || urlPath === '/handoff')) {
      try {
        const raw = await readRawBody(req);
        const contentType = (req.headers['content-type'] || '').toLowerCase();
        const isJsonRequest = contentType.includes('application/json') || raw.trim().startsWith('{');

        let parsedDebrief: Record<string, unknown> = {};
        let callSid = 'CA-UNKNOWN-M79';
        let isTwilioActionForm = false;

        if (isJsonRequest) {
          const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
          callSid = typeof parsed.callSid === 'string' ? parsed.callSid : callSid;
          parsedDebrief = parsed;
        } else {
          const form = parseRequestPayload(raw, contentType);
          isTwilioActionForm = true;
          callSid = form.CallSid || callSid;
          const handoffStr = form.HandoffData || form.handoffData;
          if (handoffStr) {
            try {
              parsedDebrief = JSON.parse(handoffStr) as Record<string, unknown>;
            } catch {
              parsedDebrief = { raw: handoffStr };
            }
          } else {
            parsedDebrief = form;
          }
        }

        const scrubbed = scrubMissionObject(parsedDebrief);
        const record: MissionLogRecord = {
          missionId: `M79-${String(missionLogs.length + 1).padStart(3, '0')}`,
          callSid,
          receivedAt: new Date().toISOString(),
          debrief: scrubbed
        };
        missionLogs.push(record);
        if (missionLogs.length > 50) {
          missionLogs.shift();
        }

        if (typeof scrubbed.outcome === 'string') {
          broadcastOps({
            kind: 'handoff',
            sessionId: (scrubbed.sessionId as string) || callSid,
            handoff: scrubbed as unknown as MissionHandoffPayload
          });
        }

        if (isTwilioActionForm) {
          const xml = buildMissionEndTwiML(
            String(scrubbed.outcome || 'completed'),
            process.env.DIRECTOR_FORWARD_NUMBER
          );
          res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
          res.end(xml);
          return;
        }

        sendJson(res, 201, {
          status: 'logged',
          missionId: record.missionId,
          record
        });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (method === 'POST' && urlPath === '/api/outbound-call') {
      try {
        const raw = await readRawBody(req);
        const body = parseRequestPayload(raw, req.headers['content-type'] || '');
        const toNumber = (body.to || '').trim();
        if (!/^\+?[1-9]\d{6,14}$/.test(toNumber)) {
          sendJson(res, 400, { error: 'Provide a valid E.164 destination phone number.' });
          return;
        }
        const accountSid = process.env.TWILIO_ACCOUNT_SID;
        const authToken = process.env.TWILIO_AUTH_TOKEN;
        const fromNumber = process.env.TWILIO_FROM_NUMBER;
        const { httpOrigin } = inferPublicOrigin(req, port);
        const twimlUrl = `${process.env.PUBLIC_BASE_URL || httpOrigin}/twiml`;

        if (accountSid && authToken && fromNumber) {
          const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
          const form = new URLSearchParams({
            To: toNumber,
            From: fromNumber,
            Url: twimlUrl
          });
          const twilioRes = await fetch(
            `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`,
            {
              method: 'POST',
              headers: {
                Authorization: `Basic ${auth}`,
                'Content-Type': 'application/x-www-form-urlencoded'
              },
              body: form.toString()
            }
          );
          const payload = (await twilioRes.json()) as Record<string, unknown>;
          sendJson(res, twilioRes.ok ? 200 : 502, {
            mode: 'live-twilio',
            twimlUrl,
            twilioResponse: payload
          });
          return;
        }

        sendJson(res, 200, {
          mode: 'dry-run-preview',
          note: 'Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER to dispatch a live PSTN call.',
          wouldCall: toNumber,
          twimlUrl
        });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (method === 'GET' && fs.existsSync(staticDir)) {
      const requested = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const resolved = path.resolve(staticDir, requested);
      if (resolved.startsWith(staticDir) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        const ext = path.extname(resolved).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(resolved).pipe(res);
        return;
      }
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  const relayWss = new WebSocketServer({ noServer: true });
  const opsWss = new WebSocketServer({ noServer: true });

  relayWss.on('connection', (ws) => {
    totalCalls += 1;
    relaySockets.add(ws);
    const localKey = `m79-${totalCalls}-${Date.now()}`;
    const llmAdapter = createEnvLlmAdapter();

    const engine = new MissionRelayEngine(
      {
        onOutboundFrame: (frame) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(frame));
          }
        },
        onOpsEvent: (event) => {
          broadcastOps(event);
        }
      },
      { tokenDelayMs, llmAdapter }
    );

    engines.set(localKey, engine);

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString('utf8')) as ConversationRelayInbound;
        // Do not await here so an incoming 'interrupt' aborts active TTS stream immediately
        void engine.handleInbound(parsed).catch((err) => {
          console.error('[ConversationRelay] engine error:', err);
        });
      } catch {
        ws.send(
          JSON.stringify({
            type: 'text',
            token: 'VHF relay frame corrupted.',
            last: true
          })
        );
      }
    });

    ws.on('close', () => {
      engine.abortActiveSpeech();
      relaySockets.delete(ws);
    });
  });

  opsWss.on('connection', (ws) => {
    opsClients.add(ws);
    const latest = Array.from(engines.values()).pop();
    if (latest) {
      ws.send(
        JSON.stringify({
          kind: 'snapshot',
          sessionId: latest.getSnapshot().sessionId,
          snapshot: latest.getSnapshot()
        } satisfies OpsFeedEvent)
      );
    }
    ws.on('close', () => {
      opsClients.delete(ws);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/ws/conversation-relay') {
      relayWss.handleUpgrade(req, socket, head, (ws) => {
        relayWss.emit('connection', ws, req);
      });
      return;
    }
    if (pathname === '/ws/ops-feed') {
      opsWss.handleUpgrade(req, socket, head, (ws) => {
        opsWss.emit('connection', ws, req);
      });
      return;
    }
    socket.destroy();
  });

  await new Promise<void>((resolve) => {
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    server,
    port: boundPort,
    getSessions: () => Array.from(engines.values()).map((e) => e.getSnapshot()),
    getMissionLogs: () => [...missionLogs],
    close: async () => {
      for (const engine of engines.values()) {
        engine.abortActiveSpeech();
      }
      for (const ws of relaySockets) {
        ws.terminate();
      }
      for (const ws of opsClients) {
        ws.terminate();
      }
      await new Promise<void>((resolve, reject) => {
        relayWss.close(() => {
          opsWss.close(() => {
            server.close((err) => (err ? reject(err) : resolve()));
          });
        });
      });
    }
  };
}

const isMainEntry =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainEntry) {
  createMaydayServer()
    .then(({ port }) => {
      console.log(`Mayday Capsule 79 server listening on http://127.0.0.1:${port}`);
    })
    .catch((err) => {
      console.error('Failed to start Mayday Capsule 79 server:', err);
      process.exit(1);
    });
}

# Mayday Capsule 79 (`mayday-twilio-npc`)

**Track 2: The Voice NPC — Twilio Voice AI Hackathon**

Live Mission Control Console (GitHub Pages Simulator): https://cocvn157.github.io/mayday-twilio-npc/  
Demo Video (CDN): https://cdn.jsdelivr.net/gh/cocvn157/mayday-twilio-npc@media/mayday-demo.mp4

![Mayday Capsule 79 Flight Console](demo/screenshot.png)

## Overview

**Mayday Capsule 79** puts you on the Flight Director headset at Houston Flight Relay 79 during an emergency 1979 orbital re-entry. Aboard **Orbital Capsule *Meridian-7***, **Commander Linnea Park** has lost her main telemetry uplink while cabin oxygen bleeds, main bus voltage sags, and the capsule pitches nose-down at `-6.0 deg`.

Built natively on **Twilio `<ConversationRelay>`**, the NPC speaks in real time over WebSocket token streams (`WS /ws/conversation-relay`), supports immediate **mid-sentence `AbortController` barge-in** (`interrupt` frames) when Park spirals into noisy caution-and-warning checklists, and accepts **4-channel DTMF patch-bay overrides** alongside spoken Flight Director commands.

## Core Architecture

- **`POST /twiml`** (`server/twiml.ts`): Generates TwiML `<Response><Connect action=".../mission-log" method="POST"><ConversationRelay ... dtmfDetection="true" interruptible="true" /></Connect></Response>` with XML-escaped parameters and optional HMAC-SHA1 `verifyTwilioSignature`.
- **`WS /ws/conversation-relay`** (`server/index.ts`, `shared/telemetryEngine.ts`):
  - `setup`: Initializes Meridian-7 telemetry (`68.0% O2`, `22.4 V`, `410 C`, `-6.0 deg`, `48 trust`) and streams Commander Park's backup VHF distress call.
  - `prompt`: Evaluates Flight Director voice intent (callsign trust checks, checklist override, telemetry readout, or voice-assisted subsystem commands) and optionally invokes an `AbortSignal`-aware LLM adapter (`GEMINI_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`) with deterministic physics fallback.
  - `interrupt`: Immediately aborts active TTS token streaming and any in-flight LLM `fetch` via `AbortController`, records `lastInterruptedUtterance`, and grants O2 conservation relief when interrupting a panic checklist before issuing a recovery command.
  - `dtmf`: Dispatches hardware patch-bay overrides (`1` = Purge Fuel Cell #2, `2` = Transfer AUX Bus B, `3` = Align Retro-RCS `+14 deg`, `9` = Jettison Service Module & Arm Chutes).
  - `end`: Emits scrubbed `handoffData` on mission termination.
- **`POST /mission-log` & `GET /mission-log`**: Handles both Twilio `<Connect action>` form callbacks (returning `<Say>` + `<Hangup/>` / `<Dial>` TwiML) and JSON debrief submissions, recursively redacting sensitive keys and PII (`scrubMissionObject`).
- **Deterministic Telemetry & Narrative State Machine** (`shared/missionStory.ts`):
  - **Coupled Physics:** Firing Retro-RCS (`DTMF 3`) before restoring AUX Bus B (`DTMF 2`, `>= 23.5 V`) causes a gimbal brownout (`+6.0 deg` partial kick only). Fuel Cell #2 purge (`DTMF 1`) cuts RCS manifold heat `-110 C` and slows O2 bleed from `6.2%` to `2.0%` per turn.
  - **Branching Endings:** `SAFE_SPLASHDOWN`, `HEATSHIELD_ABORT`, and `ORBITAL_DRIFT_LOSS`.
- **1979 Flight Console UI** (`web/`): Matte slate hardware palette (`#0C1117`), warm phosphor paper typography (`IBM Plex Sans` + `IBM Plex Mono` with `tabular-nums`), live SVG **Attitude Horizon & Entry Corridor**, Patch-Bay DTMF matrix, ConversationRelay wire inspector, and Debrief archive. Runs seamlessly against live Node WebSocket or standalone in Browser Relay mode on GitHub Pages.

## Quickstart (Local & Windows)

```powershell
npm.cmd install
npm.cmd run dev:server
# In a second terminal:
npm.cmd run dev:web
```

- Flight Console UI: `http://127.0.0.1:5173`
- Backend Health: `http://127.0.0.1:8787/api/health`
- TwiML Webhook: `POST http://127.0.0.1:8787/twiml`
- Mission Debrief API: `POST http://127.0.0.1:8787/mission-log`

### Production Build & Tests

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd start
```

### Deploy on Render

Includes [`render.yaml`](render.yaml) configured with `npm install && npm run build`, `npm start`, and `/api/health` health check. Copy `.env.example` to `.env` for local overrides (all optional; deterministic simulation runs with zero external API keys).

## License

MIT License — 2026 Luu Quoc Trung (`@cocvn157`)

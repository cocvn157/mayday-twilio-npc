# Devpost Submission — Mayday Capsule 79

## Project Name
**Mayday Capsule 79** (`mayday-twilio-npc`)

## Hackathon Track
**Track 2: The Voice NPC** — Twilio Voice AI Hackathon

## Links
- **GitHub Repository:** https://github.com/cocvn157/mayday-twilio-npc
- **Live Interactive Mission Control Console:** https://cocvn157.github.io/mayday-twilio-npc/
- **Demo Video (MP4):** https://cdn.jsdelivr.net/gh/cocvn157/mayday-twilio-npc@media/mayday-demo.mp4

## Elevator Pitch
Mayday Capsule 79 turns a live Twilio `<ConversationRelay>` phone call into a tense 1979 orbital re-entry rescue: you talk directly with Commander Linnea Park aboard *Meridian-7*, cut through her panicked caution-and-warning checklists via real `AbortController` barge-in, and pulse 4-channel DTMF patch-bay commands before cabin O2, bus voltage, and attitude cross lethal thresholds.

## Inspiration
Most voice agents treat interruptions as nuisance edge cases and render generic chat bubbles. In real flight control—especially 1979 capsule anomalies—barge-in is a core survival mechanic: when an astronaut spirals into a 40-step checklist while oxygen leaks and heat climbs, the Flight Director has to talk over them, calm them down, and flip hardware switches in the right physical order.

## What It Does
1. **Live `<ConversationRelay>` Voice Loop (`POST /twiml` + `WS /ws/conversation-relay`):**
   - Connects PSTN or simulated calls to Commander Linnea Park using `<Connect action=".../mission-log"><ConversationRelay dtmfDetection="true" interruptible="true" /></Connect>`.
   - Streams spoken responses token-by-token (`type: "text"`), tracks `setup`, `prompt`, `interrupt`, `dtmf`, `error`, and `end` frames.
2. **Real `AbortController` Mid-Sentence Barge-In:**
   - Sending an `interrupt` frame immediately cancels active TTS streaming and any in-flight LLM request via `AbortSignal`, records `utteranceUntilInterrupt`, and rewards decisive checklist overrides with cabin O2 conservation and trust recovery.
3. **Coupled Spacecraft Physics & 4-Channel DTMF Patch Bay:**
   - **Key `1` (Purge Fuel Cell #2):** Vents hydrogen, drops RCS manifold temperature `-110 C`, and slows O2 drain.
   - **Key `2` (Transfer AUX Bus B):** Restores `+5.8 V` to reach the `23.5 V` threshold required by Retro-RCS gimbal valves.
   - **Key `3` (Align Retro-RCS `+14 deg`):** Locks nose pitch inside the `+12 to +16 deg` safe entry corridor (browns out with only `+6.0 deg` partial trim if fired before AUX Bus B!).
   - **Key `9` (Jettison Service Module & Arm Chutes):** Evaluates physical conditions to resolve one of three endings: `SAFE_SPLASHDOWN`, `HEATSHIELD_ABORT`, or `ORBITAL_DRIFT_LOSS`.
4. **PII-Scrubbed Mission Debrief (`POST /mission-log`):**
   - Archives every mission outcome with recursively scrubbed `handoffData` (redacting raw phone numbers, emails, and token-like strings while keeping `CallSid` and telemetry intact).

## How We Built It
- **Backend & Protocol (`server/`, `shared/`):** TypeScript + Node.js HTTP/WebSocket server (`ws`) implementing TwiML generation, HMAC-SHA1 Twilio signature verification, deterministic telemetry conservation laws, and optional LLM dialogue adapters (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`).
- **Frontend (`web/`):** React 19 + Vite + TypeScript Flight Console styled with `IBM Plex Sans` & `IBM Plex Mono` (`@fontsource`), Lucide icons, a custom SVG Attitude Horizon & Entry Corridor indicator, Patch-Bay DTMF matrix, and live WebSocket / Browser Relay fallback so judges can test the entire voice NPC experience live on GitHub Pages with zero backend setup.
- **Verification:** `50` passing Vitest tests covering orbital physics conservation, DTMF sequence invariants, TwiML XML escaping & HMAC signatures, PII scrubbing, live WebSocket loopback, and `AbortController` barge-in, plus Playwright headless browser verification (`0` console/page errors, `0` mobile/desktop overflow).

## Built With
TypeScript, Node.js, WebSockets (`ws`), Twilio `<ConversationRelay>`, TwiML, React 19, Vite, Vitest, Playwright, FFmpeg.

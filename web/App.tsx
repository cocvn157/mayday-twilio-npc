import { useEffect, useRef, useState } from 'react';
import {
  Hand,
  Mic,
  MicOff,
  PhoneCall,
  Radio,
  RotateCcw,
  Send,
  Volume2,
  VolumeX
} from 'lucide-react';
import { ENDING_DETAILS } from '../shared/missionStory.ts';
import { AttitudeHorizonSvg } from './components/AttitudeHorizonSvg.tsx';
import { PatchBayDtmf } from './components/PatchBayDtmf.tsx';
import { WireDebriefPanel } from './components/WireDebriefPanel.tsx';
import { useMissionSession } from './hooks/useMissionSession.ts';

const QUICK_SCRIPTS = [
  {
    label: 'Confirm callsign',
    text: 'Meridian-7, this is Flight Director in Houston. Copy your VHF carrier, report status.'
  },
  {
    label: 'Abort checklist',
    text: 'Abort emergency checklist, Commander Park. Hold reading and listen to Flight.'
  },
  {
    label: 'Read telemetry',
    text: 'Give me an immediate O2, bus voltage, and attitude readout.'
  },
  {
    label: 'Purge Fuel Cell 2',
    text: 'Flight directs purge Fuel Cell two now to stop O2 bleed.'
  },
  {
    label: 'Transfer AUX Bus B',
    text: 'Transfer to AUX Bus B battery now to restore gimbal voltage.'
  },
  {
    label: 'Align +14 deg',
    text: 'Fire Retro-RCS and align capsule pitch to plus fourteen degrees.'
  },
  {
    label: 'Jettison & chutes',
    text: 'Jettison service module and arm main chutes for Pacific splashdown.'
  }
];

export function App() {
  const {
    snapshot,
    transcript,
    wireFrames,
    missionLogs,
    streamingText,
    isStreaming,
    transportMode,
    twimlPreview,
    ttsEnabled,
    micEnabled,
    micSupported,
    setTtsEnabled,
    toggleMic,
    startCall,
    sendPrompt,
    sendDtmf,
    triggerInterrupt,
    triggerOutboundTest
  } = useMissionSession();

  const [promptInput, setPromptInput] = useState('');
  const transcriptBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = transcriptBoxRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [transcript.length, streamingText]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = promptInput.trim();
    if (!cleaned || snapshot.status === 'ended') return;
    if (snapshot.status === 'idle') {
      startCall();
    }
    if (isStreaming) {
      triggerInterrupt();
    }
    sendPrompt(cleaned);
    setPromptInput('');
  };

  const handleQuickScript = (text: string) => {
    if (snapshot.status === 'ended') return;
    if (snapshot.status === 'idle') {
      startCall();
    }
    if (isStreaming) {
      triggerInterrupt();
    }
    sendPrompt(text);
  };

  const { telemetry, subsystems } = snapshot;
  const endingInfo = snapshot.ending ? ENDING_DETAILS[snapshot.ending] : null;
  const controlsDisabled = snapshot.status !== 'live';

  const moodTone =
    snapshot.mood === 'steady'
      ? 'dot-nominal'
      : snapshot.mood === 'critical'
        ? 'dot-alarm'
        : 'dot-amber';

  return (
    <div className="console-shell">
      <header className="top-bar">
        <div className="brand-group">
          <svg
            width="28"
            height="28"
            viewBox="0 0 32 32"
            aria-hidden="true"
            className="brand-mark"
          >
            <rect width="32" height="32" rx="6" fill="#18212C" />
            <circle cx="16" cy="16" r="9" fill="none" stroke="#D97724" strokeWidth="1.75" />
            <path
              d="M7 16h18M16 7v4M11 21l5-5 5 5"
              stroke="#F4F1EA"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
          <div className="brand-copy">
            <h1 className="brand-title">Mayday Capsule 79</h1>
            <span className="brand-meta">Meridian-7 (1979) · Commander Linnea Park</span>
          </div>
        </div>

        <div className="top-actions">
          <div className="status-cluster">
            <span className={`status-dot ${moodTone}`} />
            <span className="mono-meta">
              {transportMode === 'live-ws' ? 'Live WebSocket' : 'Browser Relay'}
            </span>
            <span className="meta-divider" aria-hidden="true">/</span>
            <span className="mono-meta">Park: {snapshot.mood}</span>
          </div>

          <button
            type="button"
            onClick={() => setTtsEnabled(!ttsEnabled)}
            className="btn-secondary icon-btn"
            aria-label={ttsEnabled ? 'Mute voice playback' : 'Enable voice playback'}
            title={ttsEnabled ? 'Voice playback on' : 'Voice playback muted'}
          >
            {ttsEnabled ? (
              <Volume2 size={16} strokeWidth={1.5} />
            ) : (
              <VolumeX size={16} strokeWidth={1.5} />
            )}
            <span className="btn-hide-mobile">{ttsEnabled ? 'Audio on' : 'Audio off'}</span>
          </button>

          <button type="button" onClick={startCall} className="btn-primary">
            {snapshot.status === 'idle' ? (
              <>
                <PhoneCall size={16} strokeWidth={1.5} />
                <span>Start VHF relay</span>
              </>
            ) : (
              <>
                <RotateCcw size={16} strokeWidth={1.5} />
                <span>Reset mission</span>
              </>
            )}
          </button>
        </div>
      </header>

      <main className="console-main">
        <section className="stat-row" aria-label="Capsule telemetry summary">
          <article className="stat-card">
            <span className="stat-label">Cabin oxygen</span>
            <div className="stat-value-line">
              <strong
                className={`stat-value ${
                  telemetry.oxygenPct <= 24 ? 'val-alarm' : telemetry.oxygenPct <= 40 ? 'val-amber' : ''
                }`}
              >
                {telemetry.oxygenPct.toFixed(1)}%
              </strong>
            </div>
            <span className="stat-ref">15.0% floor for chute deployment</span>
          </article>

          <article className="stat-card">
            <span className="stat-label">Main bus voltage</span>
            <div className="stat-value-line">
              <strong
                className={`stat-value ${
                  telemetry.busVolts < 23.5 ? 'val-amber' : 'val-nominal'
                }`}
              >
                {telemetry.busVolts.toFixed(1)} V
              </strong>
            </div>
            <span className="stat-ref">23.5 V required for Retro-RCS</span>
          </article>

          <article className="stat-card">
            <span className="stat-label">RCS manifold heat</span>
            <div className="stat-value-line">
              <strong
                className={`stat-value ${
                  telemetry.rcsTempC >= 880 ? 'val-alarm' : telemetry.rcsTempC >= 600 ? 'val-amber' : ''
                }`}
              >
                {telemetry.rcsTempC} C
              </strong>
            </div>
            <span className="stat-ref">950 C max separation limit</span>
          </article>

          <article className="stat-card">
            <span className="stat-label">Director trust</span>
            <div className="stat-value-line">
              <strong className="stat-value">{telemetry.trustLevel} / 100</strong>
            </div>
            <span className="stat-ref">
              Turn {snapshot.turnCount}/14 · Barge-ins {snapshot.bargeInCount}
            </span>
          </article>
        </section>

        <div className="workspace-grid">
          <div className="primary-col">
            <AttitudeHorizonSvg
              telemetry={telemetry}
              subsystems={subsystems}
              panicChecklistActive={snapshot.panicChecklistActive}
            />

            <section className="panel voice-panel" aria-label="Voice relay and barge-in console">
              <div className="panel-head">
                <div className="voice-head-left">
                  <Radio size={16} strokeWidth={1.5} className="muted-icon" />
                  <div>
                    <h2 className="panel-title">ConversationRelay voice channel</h2>
                    <p className="panel-sub">
                      Interrupt Park mid-checklist to stop token streaming via AbortController
                    </p>
                  </div>
                </div>
                <span className="mono-meta">CallSid {snapshot.callSid.slice(0, 12)}</span>
              </div>

              {endingInfo && (
                <div
                  className={`ending-banner ${
                    snapshot.ending === 'SAFE_SPLASHDOWN' ? 'ending-safe' : 'ending-fail'
                  }`}
                >
                  <div className="ending-top">
                    <strong>{endingInfo.title}</strong>
                    <span className="keycap">{endingInfo.badge}</span>
                  </div>
                  <p className="ending-body">{endingInfo.summary}</p>
                  {snapshot.endingReason && (
                    <p className="ending-reason">Cause: {snapshot.endingReason}</p>
                  )}
                </div>
              )}

              <div className="transcript-box" aria-live="polite" ref={transcriptBoxRef}>
                {transcript.length === 0 && !streamingText ? (
                  <p className="empty-note">
                    Press Start VHF relay to open Twilio ConversationRelay session with Commander Park
                  </p>
                ) : (
                  transcript.map((entry) => (
                    <div
                      key={entry.id}
                      className={`tr-row tr-${entry.speaker} ${
                        entry.interrupted ? 'tr-interrupted' : ''
                      }`}
                    >
                      <div className="tr-meta">
                        <span className="tr-speaker">
                          {entry.speaker === 'park'
                            ? 'Cmdr Park'
                            : entry.speaker === 'director'
                              ? 'Flight Director'
                              : 'Relay'}
                        </span>
                        {entry.actionTag && <span className="keycap">{entry.actionTag}</span>}
                        <span className="mono-meta">{entry.timestamp}</span>
                      </div>
                      <p className="tr-text">{entry.text}</p>
                    </div>
                  ))
                )}

                {streamingText && (
                  <div className="tr-row tr-park tr-streaming">
                    <div className="tr-meta">
                      <span className="tr-speaker">Cmdr Park (streaming TTS)</span>
                      <span className="keycap">Interruptible</span>
                    </div>
                    <p className="tr-text">{streamingText}</p>
                  </div>
                )}
              </div>

              <div className="quick-scripts" role="group" aria-label="Flight Director voice presets">
                {QUICK_SCRIPTS.map((script) => (
                  <button
                    key={script.label}
                    type="button"
                    disabled={snapshot.status === 'ended'}
                    onClick={() => handleQuickScript(script.text)}
                    className="script-chip"
                  >
                    {script.label}
                  </button>
                ))}
              </div>

              <form className="voice-form" onSubmit={handleSubmit}>
                <input
                  type="text"
                  value={promptInput}
                  onChange={(e) => setPromptInput(e.target.value)}
                  disabled={snapshot.status === 'ended'}
                  placeholder="Speak to Meridian-7 (e.g. Abort checklist, purge fuel cell two)"
                  aria-label="Flight Director voice prompt"
                  className="console-input voice-input"
                />
                <div className="voice-actions">
                  <button
                    type="button"
                    onClick={triggerInterrupt}
                    disabled={controlsDisabled}
                    className={`btn-secondary ${isStreaming ? 'btn-barge-ready' : ''}`}
                    title="Send ConversationRelay interrupt frame to abort active TTS"
                  >
                    <Hand size={16} strokeWidth={1.5} />
                    <span>Barge in</span>
                  </button>

                  {micSupported && (
                    <button
                      type="button"
                      onClick={toggleMic}
                      disabled={snapshot.status === 'ended'}
                      className="btn-secondary icon-btn"
                      aria-label={micEnabled ? 'Stop microphone' : 'Start microphone'}
                    >
                      {micEnabled ? (
                        <Mic size={16} strokeWidth={1.5} />
                      ) : (
                        <MicOff size={16} strokeWidth={1.5} />
                      )}
                    </button>
                  )}

                  <button
                    type="submit"
                    disabled={snapshot.status === 'ended' || !promptInput.trim()}
                    className="btn-primary"
                  >
                    <Send size={16} strokeWidth={1.5} />
                    <span>Transmit</span>
                  </button>
                </div>
              </form>
            </section>
          </div>

          <div className="secondary-col">
            <PatchBayDtmf
              disabled={controlsDisabled}
              subsystems={subsystems}
              dtmfHistory={snapshot.dtmfHistory}
              onSendDigit={sendDtmf}
            />

            <WireDebriefPanel
              snapshot={snapshot}
              wireFrames={wireFrames}
              missionLogs={missionLogs}
              twimlPreview={twimlPreview}
              onTriggerOutboundTest={triggerOutboundTest}
            />
          </div>
        </div>
      </main>
    </div>
  );
}
export default App;

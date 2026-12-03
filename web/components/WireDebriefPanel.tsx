import { useState } from 'react';
import { FileText, PhoneForwarded, Terminal } from 'lucide-react';
import type { MissionLogRecord, MissionSnapshot, WireFrameLog } from '../../shared/protocol.ts';

interface WireDebriefPanelProps {
  snapshot: MissionSnapshot;
  wireFrames: WireFrameLog[];
  missionLogs: MissionLogRecord[];
  twimlPreview: string;
  onTriggerOutboundTest: (phone: string) => Promise<string>;
}

type InspectorTab = 'wire' | 'twiml' | 'debrief';

export function WireDebriefPanel({
  snapshot,
  wireFrames,
  missionLogs,
  twimlPreview,
  onTriggerOutboundTest
}: WireDebriefPanelProps) {
  const [tab, setTab] = useState<InspectorTab>('wire');
  const [phoneInput, setPhoneInput] = useState('+15550190079');
  const [outboundStatus, setOutboundStatus] = useState<string>('');
  const [sending, setSending] = useState(false);

  const handleOutbound = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    try {
      const msg = await onTriggerOutboundTest(phoneInput);
      setOutboundStatus(msg);
    } finally {
      setSending(false);
    }
  };

  const recentFrames = wireFrames.slice(-18).reverse();

  return (
    <section className="panel inspector-panel" aria-label="Protocol wire and debrief archive">
      <div className="tab-bar" role="tablist" aria-label="Protocol views">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'wire'}
          onClick={() => setTab('wire')}
          className={`tab-btn ${tab === 'wire' ? 'tab-active' : ''}`}
        >
          <Terminal size={16} strokeWidth={1.5} />
          <span>Relay wire ({wireFrames.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'twiml'}
          onClick={() => setTab('twiml')}
          className={`tab-btn ${tab === 'twiml' ? 'tab-active' : ''}`}
        >
          <PhoneForwarded size={16} strokeWidth={1.5} />
          <span>TwiML &amp; dial</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'debrief'}
          onClick={() => setTab('debrief')}
          className={`tab-btn ${tab === 'debrief' ? 'tab-active' : ''}`}
        >
          <FileText size={16} strokeWidth={1.5} />
          <span>Debrief ({missionLogs.length})</span>
        </button>
      </div>

      {tab === 'wire' && (
        <div className="inspector-body wire-list">
          {recentFrames.length === 0 ? (
            <p className="empty-note">Start the VHF relay to inspect live ConversationRelay frames</p>
          ) : (
            recentFrames.map((frame) => (
              <div key={frame.id} className="wire-item">
                <div className="wire-meta">
                  <span
                    className={`wire-dir ${
                      frame.direction === 'in' ? 'dir-in' : 'dir-out'
                    }`}
                  >
                    {frame.direction === 'in' ? 'IN' : 'OUT'}
                  </span>
                  <span className="wire-type">{frame.frameType}</span>
                  <span className="mono-meta">#{frame.seq} · {frame.timestamp}</span>
                </div>
                <pre className="wire-json">{JSON.stringify(frame.payload)}</pre>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'twiml' && (
        <div className="inspector-body twiml-pane">
          <form className="outbound-form" onSubmit={handleOutbound}>
            <input
              type="text"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="+15550190079"
              aria-label="Destination E.164 phone number"
              className="console-input"
            />
            <button type="submit" disabled={sending} className="btn-secondary">
              {sending ? 'Dispatching' : 'Test outbound'}
            </button>
          </form>
          {outboundStatus && <p className="outbound-note">{outboundStatus}</p>}
          <pre className="twiml-code">{twimlPreview}</pre>
        </div>
      )}

      {tab === 'debrief' && (
        <div className="inspector-body debrief-pane">
          {snapshot.handoffPayload && (
            <div className="debrief-card">
              <div className="debrief-head">
                <span className="debrief-title">Active session handoffData</span>
                <span className="keycap">{snapshot.handoffPayload.outcome}</span>
              </div>
              <p className="debrief-summary">{snapshot.handoffPayload.summary}</p>
            </div>
          )}
          {missionLogs.length === 0 ? (
            <p className="empty-note">
              Complete a mission (Safe Splashdown, Drift Loss, or Thermal Abort) to archive a scrubbed POST /mission-log record
            </p>
          ) : (
            missionLogs.map((log) => (
              <div key={log.missionId + log.receivedAt} className="debrief-card">
                <div className="debrief-head">
                  <span className="debrief-title">{log.missionId}</span>
                  <span className="mono-meta">{log.callSid.slice(0, 14)}</span>
                </div>
                <pre className="wire-json">{JSON.stringify(log.debrief, null, 2)}</pre>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

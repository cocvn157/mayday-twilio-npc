import { DTMF_PATCH_COMMANDS } from '../../shared/missionStory.ts';
import type { SubsystemFlags } from '../../shared/protocol.ts';

interface PatchBayDtmfProps {
  disabled: boolean;
  subsystems: SubsystemFlags;
  dtmfHistory: string[];
  onSendDigit: (digit: string) => void;
}

const STANDARD_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

export function PatchBayDtmf({
  disabled,
  subsystems,
  dtmfHistory,
  onSendDigit
}: PatchBayDtmfProps) {
  const isCommandDone = (digit: string): boolean => {
    if (digit === '1') return subsystems.fuelCellPurged;
    if (digit === '2') return subsystems.auxBusOnline;
    if (digit === '3') return subsystems.retroAligned;
    if (digit === '9') return subsystems.chutesArmed;
    return false;
  };

  return (
    <section className="panel patch-panel" aria-label="Patch-bay DTMF command matrix">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Patch-bay DTMF relay</h2>
          <p className="panel-sub">Execute capsule hardware overrides directly over audio channel</p>
        </div>
        <span className="mono-meta">
          Seq: {dtmfHistory.length > 0 ? dtmfHistory.join(' · ') : 'None'}
        </span>
      </div>

      <div className="patch-commands">
        {DTMF_PATCH_COMMANDS.map((cmd) => {
          const done = isCommandDone(cmd.digit);
          return (
            <button
              key={cmd.digit}
              type="button"
              disabled={disabled}
              onClick={() => onSendDigit(cmd.digit)}
              className={`patch-cmd-btn ${done ? 'patch-cmd-done' : ''}`}
            >
              <div className="patch-cmd-top">
                <span className="keycap">Key {cmd.digit}</span>
                <span className="patch-cmd-label">{cmd.label}</span>
              </div>
              <span className="patch-cmd-detail">{cmd.detail}</span>
            </button>
          );
        })}
      </div>

      <div className="dtmf-grid" role="group" aria-label="Numeric DTMF keypad">
        {STANDARD_KEYS.map((digit) => {
          const isMapped = digit === '1' || digit === '2' || digit === '3' || digit === '9';
          return (
            <button
              key={digit}
              type="button"
              disabled={disabled}
              onClick={() => onSendDigit(digit)}
              className={`dtmf-key ${isMapped ? 'dtmf-key-mapped' : ''}`}
            >
              {digit}
            </button>
          );
        })}
      </div>
    </section>
  );
}

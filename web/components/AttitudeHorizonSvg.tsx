import type { CapsuleTelemetry, SubsystemFlags } from '../../shared/protocol.ts';
import {
  SAFE_ATTITUDE_MAX,
  SAFE_ATTITUDE_MIN,
  TARGET_ATTITUDE_DEG
} from '../../shared/missionStory.ts';

interface AttitudeHorizonSvgProps {
  telemetry: CapsuleTelemetry;
  subsystems: SubsystemFlags;
  panicChecklistActive: boolean;
}

export function AttitudeHorizonSvg({
  telemetry,
  subsystems,
  panicChecklistActive
}: AttitudeHorizonSvgProps) {
  const pitch = telemetry.attitudeDeg;
  const inCorridor = pitch >= SAFE_ATTITUDE_MIN && pitch <= SAFE_ATTITUDE_MAX;
  const clampedPitch = Math.max(-25, Math.min(35, pitch));
  // Map -25..+35 deg to vertical offset inside 180px dial
  const pitchOffsetPx = -(clampedPitch - 5) * 1.9;
  const corridorTopY = 90 - (SAFE_ATTITUDE_MAX - 5) * 1.9;
  const corridorBottomY = 90 - (SAFE_ATTITUDE_MIN - 5) * 1.9;
  const targetY = 90 - (TARGET_ATTITUDE_DEG - 5) * 1.9;

  const subsystemRows = [
    {
      key: 'FC2',
      label: 'Fuel Cell #2 purge',
      code: 'DTMF 1',
      active: subsystems.fuelCellPurged
    },
    {
      key: 'BUS',
      label: 'AUX Bus B transfer',
      code: 'DTMF 2',
      active: subsystems.auxBusOnline
    },
    {
      key: 'RCS',
      label: 'Retro-RCS +14 deg',
      code: 'DTMF 3',
      active: subsystems.retroAligned
    },
    {
      key: 'SM',
      label: 'SM jettison & chutes',
      code: 'DTMF 9',
      active: subsystems.chutesArmed
    }
  ];

  const thermalPct = Math.min(100, Math.round((telemetry.rcsTempC / 1100) * 100));

  return (
    <section className="panel attitude-panel" aria-label="Capsule attitude and subsystem interlocks">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Attitude horizon &amp; entry corridor</h2>
          <p className="panel-sub">Target nose pitch +14.0 deg (safe band +12.0 to +16.0 deg)</p>
        </div>
        <div className="corridor-readout">
          <span
            className={`status-dot ${
              inCorridor ? 'dot-nominal' : panicChecklistActive ? 'dot-alarm' : 'dot-amber'
            }`}
          />
          <span className="mono-figure">
            {pitch >= 0 ? `+${pitch.toFixed(1)}` : pitch.toFixed(1)} deg
          </span>
        </div>
      </div>

      <div className="attitude-grid">
        <div className="fdai-frame">
          <svg
            viewBox="0 0 360 180"
            className="fdai-svg"
            role="img"
            aria-label={`Capsule pitch ${pitch.toFixed(1)} degrees relative to +14 degree safe entry corridor`}
          >
            <rect x="0" y="0" width="360" height="180" rx="10" fill="#090D12" />

            {/* Calibrated pitch grid */}
            <g stroke="rgba(244,241,234,0.12)" strokeWidth="1">
              <line x1="28" y1="30" x2="332" y2="30" />
              <line x1="28" y1="60" x2="332" y2="60" />
              <line x1="28" y1="90" x2="332" y2="90" strokeDasharray="3 3" />
              <line x1="28" y1="120" x2="332" y2="120" />
              <line x1="28" y1="150" x2="332" y2="150" />
            </g>

            {/* Safe entry corridor band (+10 to +18 deg) */}
            <rect
              x="28"
              y={corridorTopY}
              width="304"
              height={Math.max(8, corridorBottomY - corridorTopY)}
              fill="rgba(63, 167, 122, 0.14)"
              stroke="#3FA77A"
              strokeWidth="1"
            />

            {/* +14 deg ideal trajectory line */}
            <line
              x1="28"
              y1={targetY}
              x2="332"
              y2={targetY}
              stroke="#3FA77A"
              strokeWidth="1.25"
              strokeDasharray="6 4"
            />
            <text
              x="34"
              y={targetY - 6}
              textAnchor="start"
              fill="#3FA77A"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
            >
              +14.0 deg gate
            </text>

            {/* Left scale ticks */}
            <g fill="#7C8490" fontSize="10" fontFamily="IBM Plex Mono, monospace">
              <text x="10" y="34">+30</text>
              <text x="10" y="94">+5</text>
              <text x="10" y="154">-20</text>
            </g>

            {/* Meridian-7 capsule silhouette translated & rotated to current pitch */}
            <g
              transform={`translate(180, ${Math.max(26, Math.min(154, 90 + pitchOffsetPx))}) rotate(${-clampedPitch})`}
            >
              {/* Attitude vector extension */}
              <line
                x1="-95"
                y1="0"
                x2="95"
                y2="0"
                stroke={inCorridor ? '#3FA77A' : '#D97724'}
                strokeWidth="1.25"
                strokeDasharray="4 4"
              />
              {/* Service module (hidden/detached once chutesArmed) */}
              {!subsystems.chutesArmed && (
                <rect
                  x="-42"
                  y="-11"
                  width="24"
                  height="22"
                  rx="2"
                  fill="#18212C"
                  stroke="#ABA89F"
                  strokeWidth="1.25"
                />
              )}
              {/* Conical command capsule + ablative heat shield */}
              <polygon
                points="-18,-15 24,-6 24,6 -18,15"
                fill="#121922"
                stroke="#F4F1EA"
                strokeWidth="1.5"
              />
              <path
                d="M-18,-16 Q-25,0 -18,16"
                fill="none"
                stroke={telemetry.rcsTempC >= 850 ? '#D94848' : '#D97724'}
                strokeWidth="3"
                strokeLinecap="round"
              />
              {/* Chute canopy indicator when armed */}
              {subsystems.chutesArmed && (
                <path
                  d="M28,-8 L48,-16 L48,16 L28,8"
                  fill="rgba(63,167,122,0.22)"
                  stroke="#3FA77A"
                  strokeWidth="1.25"
                />
              )}
              {/* Nose marker */}
              <circle cx="26" cy="0" r="2.5" fill={inCorridor ? '#3FA77A' : '#D97724'} />
            </g>

            {/* Bottom status bar inside reticle */}
            <text
              x="28"
              y="170"
              fill="#ABA89F"
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
            >
              {inCorridor ? 'CORRIDOR LOCK' : 'ATTITUDE DRIFT'}
            </text>
            <text
              x="332"
              y="170"
              textAnchor="end"
              fill={telemetry.rcsTempC >= 850 ? '#D94848' : '#ABA89F'}
              fontSize="10"
              fontFamily="IBM Plex Mono, monospace"
            >
              SHIELD {telemetry.rcsTempC} C / 950 C MAX
            </text>
          </svg>

          <div className="thermal-bar-wrap">
            <div className="thermal-bar-meta">
              <span>Ablative thermal load</span>
              <span className="mono-figure">{thermalPct}% of 1100 C breach</span>
            </div>
            <div className="thermal-track" aria-hidden="true">
              <div
                className={`thermal-fill ${
                  telemetry.rcsTempC >= 850
                    ? 'fill-alarm'
                    : telemetry.rcsTempC >= 600
                      ? 'fill-amber'
                      : 'fill-nominal'
                }`}
                style={{ width: `${thermalPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="interlock-list" role="list" aria-label="Subsystem interlocks">
          {subsystemRows.map((row) => (
            <div
              key={row.key}
              role="listitem"
              className={`interlock-row ${row.active ? 'interlock-active' : ''}`}
            >
              <div className="interlock-left">
                <span className={`status-dot ${row.active ? 'dot-nominal' : 'dot-muted'}`} />
                <span className="interlock-name">{row.label}</span>
              </div>
              <div className="interlock-right">
                <span className="keycap">{row.code}</span>
                <span className="interlock-state">{row.active ? 'Online' : 'Standby'}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

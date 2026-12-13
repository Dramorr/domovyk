// Живий Домовик: маскот як вбудований SVG, де кожна частина — окрема група,
// щоб рухатись окремо (руки, ковпак, помпон, предмети). Рухи — у styles.css, розділ «Живий маскот».
//
// Характер: домовик — дух дому, на люди виходить неохоче. У застосунку він ненадовго
// «проявляється» (з'являється з легкої хмаринки, приземляється з пружинкою, ковпак наздоганяє),
// допомагає — і час від часу ніяковіє: натягує ковпак на очі.
//
// Геометрія та сама, що в assets/brand/mascot.svg (тіло, борода, ковпак). Кольори — CSS-змінні
// `--m-*`: у режимі власника Домовик синій сам, без окремих файлів.

import type { CSSProperties, ReactNode } from "react";

export type Pose = "wave" | "lantern" | "search" | "contract" | "tea" | "sleep" | "celebrate" | "point";

const SKIN = "#F2C9A0";
const AMBER = "#F2A93B";
const BROWN = "#3B2A20";
const LIGHT = "#FFF3D1";

const Arm = ({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }) => (
  <line className="k-main" x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth="11" strokeLinecap="round" />
);
const Hand = ({ x, y, r = 9 }: { x: number; y: number; r?: number }) => <circle cx={x} cy={y} r={r} fill={SKIN} />;

/** Літера «Z» лініями — у SVG не покладаємось на шрифти. */
const Zee = ({ x, y, s, delay }: { x: number; y: number; s: number; delay: number }) => (
  <path
    className="m-z k-main"
    style={{ animationDelay: `${delay}s` }}
    d={`M${x} ${y} h${s} l${-s} ${s} h${s}`}
    fill="none"
    strokeWidth={Math.max(3, s / 4)}
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

/** Конфеті: куди летить (--cx), як крутиться (--cr), скільки й коли. */
const CONFETTI: { x: number; y: number; w: number; h: number; fill: string; cx: number; cr: number; d: number; dl: number }[] = [
  { x: 20, y: 62, w: 8, h: 5, fill: AMBER, cx: -8, cr: 260, d: 2.2, dl: 0 },
  { x: 168, y: 52, w: 8, h: 5, fill: "#E8907A", cx: 10, cr: -300, d: 2.6, dl: 0.5 },
  { x: 178, y: 88, w: 7, h: 4, fill: "var(--m-main)", cx: 6, cr: 220, d: 2.0, dl: 1.1 },
  { x: 12, y: 96, w: 7, h: 4, fill: "var(--m-main)", cx: -6, cr: -240, d: 2.4, dl: 0.8 },
  { x: 42, y: 40, w: 6, h: 6, fill: "#E8907A", cx: -10, cr: 180, d: 2.8, dl: 0.3 },
  { x: 156, y: 28, w: 6, h: 6, fill: AMBER, cx: 8, cr: -200, d: 2.3, dl: 1.4 },
  { x: 64, y: 18, w: 5, h: 5, fill: "var(--m-main)", cx: -4, cr: 320, d: 2.5, dl: 1.8 },
  { x: 184, y: 124, w: 5, h: 5, fill: AMBER, cx: 6, cr: 160, d: 2.1, dl: 0.2 },
  { x: 14, y: 130, w: 5, h: 5, fill: "#E8907A", cx: -6, cr: -180, d: 2.2, dl: 1.6 },
];

/** Хмаринка, з якої дух проявляється: розлітається від ніг і тане. */
const PUFF: { x: number; y: number; r: number; dx: number; dy: number; delay: number; gold?: boolean }[] = [
  { x: 72, y: 182, r: 9, dx: -22, dy: -6, delay: 0 },
  { x: 128, y: 182, r: 9, dx: 22, dy: -6, delay: 0.04 },
  { x: 88, y: 178, r: 7, dx: -10, dy: -18, delay: 0.08 },
  { x: 114, y: 178, r: 7, dx: 12, dy: -16, delay: 0.1 },
  { x: 58, y: 170, r: 3, dx: -14, dy: -28, delay: 0.14, gold: true },
  { x: 146, y: 166, r: 3, dx: 14, dy: -30, delay: 0.18, gold: true },
];

type Parts = { back?: ReactNode; front?: ReactNode; extra?: ReactNode };

/** Що в кожній позі за головою (back), перед нею (front) і довкола (extra). */
function parts(pose: Pose): Parts {
  switch (pose) {
    case "wave":
      return {
        back: (
          <g className="m-arm-r">
            <Arm x1={134} y1={150} x2={160} y2={112} />
          </g>
        ),
        front: (
          <g className="m-arm-r">
            <Hand x={163} y={106} />
          </g>
        ),
        extra: (
          <g className="m-wave-lines" fill="none" stroke={AMBER} strokeWidth="3" strokeLinecap="round">
            <path d="M174 92 Q180 98 178 106" />
            <path d="M168 86 Q176 88 180 94" opacity="0.6" />
          </g>
        ),
      };
    case "lantern":
      return {
        back: (
          <g className="m-arm-r">
            <Arm x1={136} y1={152} x2={162} y2={106} />
          </g>
        ),
        front: (
          <g className="m-arm-r">
            <g className="m-lamp">
              <circle className="m-glow" cx="168" cy="80" r="30" fill={AMBER} opacity="0.22" />
              <path d="M160 66 Q168 54 176 66" fill="none" stroke={BROWN} strokeWidth="3" />
              <rect x="156" y="64" width="24" height="5" rx="2" fill={BROWN} />
              <rect x="158" y="68" width="20" height="26" rx="4" fill={AMBER} stroke={BROWN} strokeWidth="2.5" />
              <ellipse className="m-flame" cx="168" cy="81" rx="4" ry="6.5" fill={LIGHT} />
              <rect x="156" y="93" width="24" height="5" rx="2" fill={BROWN} />
            </g>
            <Hand x={164} y={104} r={8} />
          </g>
        ),
      };
    case "search":
      return {
        back: (
          <g className="m-arm-r">
            <Arm x1={134} y1={150} x2={156} y2={128} />
          </g>
        ),
        front: (
          <g className="m-arm-r">
            <line x1="164" y1="120" x2="173" y2="108" stroke={BROWN} strokeWidth="5" strokeLinecap="round" />
            <circle cx="182" cy="96" r="14" fill={LIGHT} fillOpacity="0.75" stroke={BROWN} strokeWidth="4" />
            <path className="m-glint" d="M175 91 Q178 86 184 86" fill="none" stroke="#FFFFFF" strokeWidth="3" strokeLinecap="round" />
            <Hand x={159} y={124} />
          </g>
        ),
      };
    case "contract":
      return {
        back: (
          <>
            <g className="m-arm-r">
              <Arm x1={134} y1={150} x2={154} y2={136} />
            </g>
            <g className="m-arm-l">
              <Arm x1={66} y1={150} x2={46} y2={132} />
            </g>
          </>
        ),
        front: (
          <>
            <g className="m-arm-r">
              <g transform="rotate(8 166 118)">
                <rect className="k-line" x="148" y="92" width="38" height="50" rx="4" fill="#FFFFFF" strokeWidth="2.5" />
                <line className="k-line" x1="155" y1="102" x2="179" y2="102" strokeWidth="3" strokeLinecap="round" />
                <line className="k-line" x1="155" y1="110" x2="175" y2="110" strokeWidth="3" strokeLinecap="round" />
                <path className="m-sign k-dark" d="M155 128 q4 -7 7 0 t7 0 t6 -2" fill="none" strokeWidth="2.5" strokeLinecap="round" />
                <g className="m-check">
                  <circle cx="178" cy="134" r="6" fill={AMBER} />
                  <path d="M175 134 l2 2.5 l4 -4.5" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              </g>
              <Hand x={156} y={134} />
            </g>
            <g className="m-arm-l">
              <line x1="34" y1="140" x2="50" y2="112" stroke={AMBER} strokeWidth="5" strokeLinecap="round" />
              <path d="M50 112 l3 -8 l-1 9 z" fill={BROWN} />
              <Hand x={44} y={130} />
            </g>
          </>
        ),
      };
    case "tea":
      return {
        front: (
          <g className="m-mug">
            <Arm x1={60} y1={150} x2={80} y2={160} />
            <Arm x1={140} y1={150} x2={120} y2={160} />
            <path d="M114 150 q12 0 12 9 q0 9 -12 9" fill="none" stroke={AMBER} strokeWidth="5" />
            <path d="M84 146 h32 v20 q0 10 -10 10 h-12 q-10 0 -10 -10 z" fill={AMBER} />
            <rect x="84" y="146" width="32" height="5" fill="#E0962A" />
            <g className="m-steam" fill="none" stroke="#9DB0A4" strokeWidth="3.5" strokeLinecap="round">
              <path d="M94 140 q-4 -6 0 -12 t0 -12" />
              <path d="M106 140 q-4 -6 0 -12 t0 -10" />
            </g>
            <Hand x={82} y={161} />
            <Hand x={118} y={161} />
          </g>
        ),
      };
    case "sleep":
      return {
        extra: (
          <>
            <Zee x={144} y={58} s={10} delay={0} />
            <Zee x={156} y={40} s={14} delay={1.3} />
            <Zee x={170} y={20} s={18} delay={2.6} />
          </>
        ),
      };
    case "celebrate":
      return {
        back: (
          <>
            <g className="m-arm-r">
              <Arm x1={136} y1={146} x2={168} y2={86} />
            </g>
            <g className="m-arm-l">
              <Arm x1={64} y1={146} x2={32} y2={86} />
            </g>
          </>
        ),
        front: (
          <>
            <g className="m-arm-r">
              <Hand x={170} y={82} />
            </g>
            <g className="m-arm-l">
              <Hand x={30} y={82} />
            </g>
          </>
        ),
        extra: (
          <g className="m-confetti">
            {CONFETTI.map((c, i) => (
              <rect
                key={i}
                x={c.x}
                y={c.y}
                width={c.w}
                height={c.h}
                rx="1.5"
                fill={c.fill}
                style={{ "--cx": `${c.cx}px`, "--cr": `${c.cr}deg`, animationDuration: `${c.d}s`, animationDelay: `${c.dl}s` } as CSSProperties}
              />
            ))}
          </g>
        ),
      };
    case "point":
      return {
        back: (
          <g className="m-arm-r">
            <Arm x1={134} y1={148} x2={166} y2={138} />
          </g>
        ),
        front: (
          <g className="m-arm-r">
            <line x1="170" y1="136" x2="182" y2="132" stroke={SKIN} strokeWidth="5" strokeLinecap="round" />
            <Hand x={168} y={137} />
          </g>
        ),
        extra: <path className="m-twinkle" d="M190 124 l2 5 l5 2 l-5 2 l-2 5 l-2 -5 l-5 -2 l5 -2 z" fill={AMBER} />,
      };
  }
}

/**
 * Домовик у позі. `appear` — проявитися з хмаринки (вимикаємо там, де є своя поява, напр. «визирає»).
 * `tone` — примусово зелений чи синій (картки вибору режиму); інакше — колір поточного режиму.
 */
export function MascotArt({
  pose = "wave",
  appear = true,
  tone,
  sit = false,
  className,
}: {
  pose?: Pose;
  appear?: boolean;
  tone?: "tenant" | "landlord";
  /** Сидить на краю (Домовик-підказка на бульбашці): замість черевиків під тілом — ноги звисають. */
  sit?: boolean;
  className?: string;
}) {
  const p = parts(pose);
  const cls = ["m", `m-${pose}`, appear ? "m-appear" : "", tone ? `tone-${tone}` : "", className ?? ""].filter(Boolean).join(" ");
  return (
    <svg className={cls} viewBox="0 0 200 200" aria-hidden="true" focusable="false">
      <g className="m-shadow">
        <ellipse className="c-shadow" cx="100" cy="188" rx="58" ry="6" />
      </g>
      {appear && (
        <g className="m-puff">
          {PUFF.map((c, i) => (
            <circle
              key={i}
              className={c.gold ? undefined : "c-puff"}
              fill={c.gold ? AMBER : undefined}
              cx={c.x}
              cy={c.y}
              r={c.r}
              style={{ "--dx": `${c.dx}px`, "--dy": `${c.dy}px`, animationDelay: `${c.delay}s` } as CSSProperties}
            />
          ))}
        </g>
      )}
      <g className="m-enter">
        <g className="m-body">
          <path className="c-main" d="M64 146 Q60 184 72 184 L128 184 Q140 184 136 146 Z" />
          {sit ? (
            <g className="m-legs">
              <g className="m-leg m-leg-l">
                <line className="k-dark" x1="86" y1="178" x2="86" y2="204" strokeWidth="11" strokeLinecap="round" />
                <ellipse cx="82" cy="208" rx="11" ry="6" fill={BROWN} />
              </g>
              <g className="m-leg m-leg-r">
                <line className="k-dark" x1="114" y1="178" x2="114" y2="204" strokeWidth="11" strokeLinecap="round" />
                <ellipse cx="118" cy="208" rx="11" ry="6" fill={BROWN} />
              </g>
            </g>
          ) : (
            <>
              <ellipse cx="82" cy="186" rx="13" ry="6" fill={BROWN} />
              <ellipse cx="118" cy="186" rx="13" ry="6" fill={BROWN} />
            </>
          )}
          {p.back}
          <path className="k-line" d="M50 94 Q44 152 100 172 Q156 152 150 94 Z" fill="#FFFFFF" strokeWidth="2" />
          <g className="m-hat-enter">
            <g className="m-hat-shy">
              <g className="m-hat">
                <path className="c-main" d="M46 96 C 56 58, 80 26, 120 12 C 132 8, 140 16, 132 22 C 120 30, 116 56, 154 96 Z" />
                <circle className="m-pom" cx="134" cy="16" r="7" fill={AMBER} />
                <rect className="c-dark" x="42" y="86" width="116" height="16" rx="8" />
              </g>
            </g>
          </g>
          <ellipse cx="78" cy="110" rx="6" ry="4" fill="#F4B8A8" />
          <ellipse cx="122" cy="110" rx="6" ry="4" fill="#F4B8A8" />
          <circle cx="100" cy="112" r="12" fill="#E8907A" />
          {p.front}
        </g>
      </g>
      {p.extra}
    </svg>
  );
}

// Графи підпису внизу аркуша (ADR 0044): у графі — або стан, написаний від руки, або закладка
// «підпиши тут», якщо хід твій. Натиснув — закладка скручується в рулетик і ховається за аркуш.

import { useRef, useState, type ReactNode } from "react";

import { t } from "../i18n";

export type Role = "landlord" | "tenant";

/** Закладки скручуються: `done` — сховались за аркуш, `undo` — дія не вдалась, повернути на місце. */
export type Curl = { done: Promise<unknown>; undo: () => void };
/** Скрутити закладки цієї графи. Дія кличе сама, коли людина вже все підтвердила. */
export type Peel = () => Curl;

export type TabAction = { label: string; tone?: "no" | "edit"; onClick: (peel: Peel) => void };

export type Side = {
  role: Role;
  name: string;
  /** wait — чекаємо (друкований текст), решта — від руки; signed — розчерк. */
  kind: "wait" | "done" | "swap" | "no" | "signed";
  text: string;
  /** Твій хід: відповіді одна під одною замість стану. */
  tabs?: TabAction[];
  /** Під ім'ям — те, що можна зробити, поки ходить інший. */
  below?: TabAction;
};

/** Скільки тримаємо щойно написаний стан, перш ніж гортати далі. */
export const INK_MS = 800;

const CURL_MS = 760;
const ROLL_W = 20;

/** Розчерк — умовний малюнок, не справжній підпис. */
const SCRIBBLE = {
  landlord: "M4 24c6-14 12-20 15-17s-7 18-3 19 9-13 13-13-2 11 2 11 6-10 10-10 0 9 4 9 8-8 13-9 14-1 30-5",
  tenant: "M6 12c8-8 18-8 17-1S9 25 12 27s14-16 19-16-5 13 0 13 7-12 11-12-1 10 4 10 8-7 12-7 12 3 29-3",
};

/** Рулетик: колір закладки, світло й тінь циліндра, завиток на торці. */
const ROLL_SVG = `<svg viewBox="0 0 20 48" width="20" height="48">
<defs><linearGradient id="paper-roll"><stop offset="0" stop-color="#000" stop-opacity=".26"/><stop offset=".35" stop-color="#fff" stop-opacity=".45"/><stop offset=".7" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".3"/></linearGradient></defs>
<path class="roll-c" d="M1 5v38c0 2.4 4 4 9 4s9-1.600 9-4V5z"/><path d="M1 5v38c0 2.4 4 4 9 4s9-1.600 9-4V5z" fill="url(#paper-roll)"/>
<ellipse class="roll-c" cx="10" cy="5" rx="9" ry="4"/><ellipse cx="10" cy="5" rx="9" ry="4" fill="#fff" fill-opacity=".4"/>
<path class="roll-ink" d="M19 5c0 2-4 3.500-8.500 3.500S3.500 7 3.500 5.200 6 2.300 10 2.300s6 1.200 6 2.700-2.600 2.200-5.400 2.200S7 6.300 7 5.300s1.500-1.500 3.300-1.500"/></svg>`;

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Одна закладка: від вістря до краю аркуша, через край — і за аркуш. */
function curlOne(tab: HTMLElement, delay: number): Curl {
  const stack = tab.closest<HTMLElement>(".path-stack");
  const sheet = tab.closest<HTMLElement>(".path-sheet");
  if (!stack || !sheet || calm()) return { done: Promise.resolve(), undo: () => undefined };
  const box = stack.getBoundingClientRect();
  const at = tab.getBoundingClientRect();
  const dir = tab.closest(".deal-side.tenant") ? -1 : 1; // куди дивиться вістря
  const w = at.width;
  const edge = (dir > 0 ? at.left : at.right) - box.left - ROLL_W / 2;
  const tip = (dir > 0 ? at.right : at.left) - box.left - ROLL_W / 2;
  // Поверх аркуша, а потім — під ним, але над наступними в стосі.
  const z = Number(getComputedStyle(sheet).zIndex) || 1;

  const roll = document.createElement("span");
  roll.className = `paper-roll${tab.classList.contains("no") ? " no" : tab.classList.contains("edit") ? " edit" : ""}`;
  roll.setAttribute("aria-hidden", "true");
  roll.style.top = `${at.top - box.top - 4}px`;
  roll.innerHTML = ROLL_SVG;
  stack.append(roll);

  const timing: KeyframeAnimationOptions = { duration: CURL_MS, delay, fill: "both" };
  const easing = "cubic-bezier(.45,.05,.55,.95)";
  const place = (x: number, y: number, sx: number, sy: number) => `translate(${x}px,${y}px) scale(${sx},${sy})`;
  const cut = (flat: number, point: number) =>
    dir > 0
      ? `polygon(0px 0%,${flat}px 0%,${point}px 50%,${flat}px 100%,0px 100%)`
      : `polygon(${w - flat}px 0%,${w}px 0%,${w}px 100%,${w - flat}px 100%,${w - point}px 50%)`;
  const face = tab.animate(
    [
      { clipPath: cut(w - 15, w), offset: 0 },
      { clipPath: cut(w - 15, w - 15), offset: 0.1, easing },
      { clipPath: cut(0, 0), offset: 0.58 },
      { clipPath: cut(0, 0), offset: 1 },
    ],
    timing,
  );
  const over = place(edge - dir * 5, -7, 1.06, 1.06);
  const ride = roll.animate(
    [
      { transform: place(tip, 0, 0.3, 0.05), zIndex: z + 1, offset: 0 },
      { transform: place(tip - dir * 15, 0, 0.4, 1), zIndex: z + 1, offset: 0.1, easing },
      { transform: place(edge + dir * 3, 0, 1, 1), zIndex: z + 1, offset: 0.58, easing: "ease-out" },
      { transform: over, zIndex: z + 1, offset: 0.76 },
      { transform: over, zIndex: z - 1, offset: 0.7601, easing: "ease-in" },
      { transform: place(edge + dir * 34, 3, 0.9, 0.94), zIndex: z - 1, offset: 1 },
    ],
    timing,
  );
  const clear = () => roll.remove();
  return {
    // Відповідь людини від анімації не залежить: скасована чи завмерла (екран згорнули) теж відпускає.
    done: Promise.race([ride.finished, new Promise((late) => window.setTimeout(late, delay + CURL_MS + 500))]).then(clear, clear),
    undo: () => {
      ride.cancel();
      face.cancel();
    },
  };
}

/** Натиснута закладка — перша, друга відповідь слідом: рішення вже є. */
function curl(first: HTMLElement): Curl {
  const all = [...(first.parentElement?.querySelectorAll<HTMLElement>(".paper-tab") ?? [])];
  const curls = [first, ...all.filter((x) => x !== first)].map((x, i) => curlOne(x, i * 110));
  return { done: Promise.all(curls.map((c) => c.done)), undo: () => curls.forEach((c) => c.undo()) };
}

function Tab({ action, busy }: { action: TabAction; busy: boolean }) {
  return (
    <button
      type="button"
      className={`paper-tab${action.tone ? ` ${action.tone}` : ""}`}
      disabled={busy}
      onClick={(e) => {
        const el = e.currentTarget;
        action.onClick(() => curl(el));
      }}
    >
      {action.label}
    </button>
  );
}

/** Графа: стан, що змінився на очах, пишеться від руки. */
function Slot({ side, busy }: { side: Side; busy: boolean }) {
  const now = side.tabs ? "tabs" : `${side.kind}:${side.text}`;
  const first = useRef(now);
  if (side.tabs)
    return (
      <span className="deal-slot act">
        {side.tabs.map((a) => (
          <Tab key={a.label} action={a} busy={busy} />
        ))}
      </span>
    );
  let mark: ReactNode = side.text;
  if (side.kind === "signed")
    mark = (
      <svg viewBox="0 0 96 32" role="img" aria-label={side.text}>
        <path d={SCRIBBLE[side.role]} />
      </svg>
    );
  return (
    <span className={`deal-slot ${side.kind}`}>
      <span key={now} className={`deal-ink${now === first.current ? "" : " fresh"}`}>
        {mark}
      </span>
    </span>
  );
}

export function Sides({ sides, busy = false }: { sides: Side[]; busy?: boolean }) {
  // Відповів — графа лишається тієї ж висоти: лінії під рукою не стрибають.
  const two = sides.some((s) => (s.tabs?.length ?? 0) > 1);
  const under = sides.some((s) => s.below);
  const [tall, setTall] = useState(two);
  const [deep, setDeep] = useState(under);
  if (two && !tall) setTall(true);
  if (under && !deep) setDeep(true);
  if (sides.length === 0) return null;
  return (
    <div className={`deal-sides${tall ? " two" : ""}`}>
      {sides.map((s) => (
        <div key={s.role} className={`deal-side ${s.role}`}>
          <span className="deal-role">{t(s.role === "landlord" ? "dp_landlord" : "dp_tenant")}</span>
          <Slot side={s} busy={busy} />
          <b>{s.name}</b>
          {deep && (
            <span className="deal-below">
              {s.below &&
                (s.below.tone === "no" ? (
                  <Tab action={s.below} busy={busy} />
                ) : (
                  <button type="button" className="link" disabled={busy} onClick={() => s.below?.onClick(() => ({ done: Promise.resolve(), undo: () => undefined }))}>
                    {s.below.label}
                  </button>
                ))}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

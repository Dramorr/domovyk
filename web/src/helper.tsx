// Домовик-підказка «що робити зараз»: один на весь застосунок, у правому нижньому куті.
//
// Згорнутий — з-за нижньої панелі сторінки (де її немає — з-за краю екрана) визирає лише
// ковпак: дух дому на люди виходить неохоче. Чекаємо дії — світиться помпон на кінчику.
// Тап — Домовик пірнає за край, над ним з'являється бульбашка, і його витягують
// за ковпак на верхній край: ковпак тягнеться, тіло впирається, вискакує, сідає й бовтає
// ногами — і люб'язно підказує, що робити далі. Хрестик, тап поза бульбашкою чи Esc — ховається назад.
//
// Крок задає екран через useHelper(...): ключ, текст, тон і кнопка дії. Новий ключ один раз
// розкриває бульбашку сам, щоб новий крок не пропустили; далі — лише за тапом.
// Критичне (прострочення тощо) сюди не кладемо: воно лишається карткою на сторінці, без маскота.
//
// explain(...) — разова підказка за тапом (напр. кнопка під замочком): Домовик одразу вилазить
// з нею; сховався — знову сидить зі звичайним кроком екрана.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n";
import { Icon } from "./icons";
import { MascotArt } from "./mascot";

export type HelperStep = {
  /** Що за крок. Інший ключ — новий крок: один раз розкриється сам. */
  key: string;
  text: string;
  /** action — чекаємо дії від людини (світиться помпон), wait/ok — спокійно. */
  tone: "action" | "wait" | "ok";
  button?: { label: string; onClick: () => void };
  /** Підпис над текстом; без нього — «Наступний крок». */
  label?: string;
};

let listener: ((s: HelperStep | null) => void) | null = null;
/** Крок екрана. */
let current: HelperStep | null = null;
/** Разова підказка поверх кроку екрана (explain). */
let tip: HelperStep | null = null;

function shown(): HelperStep | null {
  return tip ?? current;
}

function publish(step: HelperStep | null) {
  current = step;
  // Екран пішов — разова підказка йде разом з ним.
  if (!step) tip = null;
  listener?.(shown());
}

/** Домовик одразу вилазить з разовою підказкою; сховався — повертається до кроку екрана. */
export function explain(step: Omit<HelperStep, "tone"> & { tone?: HelperStep["tone"] }): void {
  tip = { tone: "action", ...step, key: `tip:${step.key}:${Date.now()}` };
  listener?.(tip);
}

function dropTip() {
  if (!tip) return;
  tip = null;
  listener?.(current);
}

/** Екран каже Домовику свій поточний крок; null — підказки немає (Домовика не видно). */
export function useHelper(step: HelperStep | null): void {
  const ref = useRef(step);
  ref.current = step;
  const sig = step ? [step.key, step.text, step.tone, step.button?.label ?? ""].join("|") : "";
  useEffect(() => {
    const s = ref.current;
    if (!s) return;
    // Кнопка кличе найсвіжіший обробник екрана, а не той, що був при першому рендері.
    const onClick = () => ref.current?.button?.onClick();
    publish({ ...s, button: s.button && { label: s.button.label, onClick } });
    return () => publish(null);
  }, [sig]);
}

const SEEN_KEY = "domovyk.helper.seen";
const SEEN_MAX = 60;

function seenList(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** true, якщо крок уже показували; інакше запам'ятовує його. */
function markSeen(key: string): boolean {
  const list = seenList();
  if (list.includes(key)) return true;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...list, key].slice(-SEEN_MAX)));
  } catch {
    // приватний режим тощо — тоді просто щоразу розкриваємось
  }
  return false;
}

/** in — сидить за краєм; out — витягнули, говорить; back — щойно сховався (анімація назад). */
type Phase = "in" | "out" | "back";

const AUTO_OPEN_MS = 700;
/** Скільки ховається бульбашка (анімація is-back), перш ніж повернути крок екрана. */
const BACK_MS = 450;


export function Helper() {
  const [step, setStep] = useState<HelperStep | null>(shown());
  const [phase, setPhase] = useState<Phase>("in");

  useEffect(() => {
    listener = setStep;
    setStep(shown());
    return () => {
      listener = null;
    };
  }, []);

  const key = step?.key ?? null;
  useEffect(() => {
    // Разова підказка — одразу назовні, без «вже бачив».
    if (key?.startsWith("tip:")) {
      setPhase("out");
      return;
    }
    setPhase("in");
    if (!key) return;
    const timer = window.setTimeout(() => {
      if (!markSeen(key)) setPhase("out");
    }, AUTO_OPEN_MS);
    return () => window.clearTimeout(timer);
  }, [key]);

  const out = phase === "out";
  // Сховалась разова підказка — після анімації Домовик знову зі звичайним кроком.
  useEffect(() => {
    if (phase !== "back" || !key?.startsWith("tip:")) return;
    const timer = window.setTimeout(dropTip, BACK_MS);
    return () => window.clearTimeout(timer);
  }, [phase, key]);
  // Esc теж ховає бульбашку.
  useEffect(() => {
    if (!out) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPhase("back");
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [out]);

  if (!step) return null;
  const hide = () => setPhase("back");

  return createPortal(
    <>
      {out && <div className="helper-backdrop" onClick={hide} />}
      <div key={step.key} className={`helper tone-${step.tone} is-${phase}`}>
        {out && (
          <div className="helper-bubble" role="dialog" aria-label={step.label ?? t("now_label")}>
            <span className="helper-seat">
              <span className="helper-sitter">
                <MascotArt pose="wave" appear={false} sit />
              </span>
            </span>
            <div className="helper-head">
              <span className="now-label">{step.label ?? t("now_label")}</span>
              <button type="button" className="icon-button" aria-label={t("helper_close")} onClick={hide}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <p className="helper-text">{step.text}</p>
            {step.button && (
              <button
                className={step.tone === "action" ? "button" : "button secondary"}
                onClick={() => {
                  hide();
                  step.button?.onClick();
                }}
              >
                {step.button.label}
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className="helper-gnome"
          aria-expanded={out}
          aria-label={t("helper_open")}
          onClick={() => (out ? hide() : setPhase("out"))}
        >
          <span className="helper-clip">
            <span className="helper-pull">
              <MascotArt pose="wave" appear={false} />
            </span>
          </span>
        </button>
      </div>
    </>,
    document.body,
  );
}

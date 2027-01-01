// Новий аркуш не з'являється готовим: текст на ньому пишеться рядок за рядком (ADR 0045).
// Рухається лише фарба тексту (стилі — `[data-ink]`), розмітка й розміри стоять на місці.

/** Що пишемо, у порядку читання. */
const INK =
  ".deal-kind, .deal-head h2, .deal-head p, .deal-price > *, .deal-row > span, .deal-row > b, .deal-quote > span, .deal-fold > span, .deal-more h3, .deal-paper > span, .deal-role, .deal-ink, .deal-foot span";

/** Уся сторінка — приблизно за стільки, хоч слово на ній, хоч довгий лист. */
const PAGE_MS = 650;
const LINE_MS = 260;

export function calm(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let last = 0;

export function writeSheet(sheet: HTMLElement): void {
  if (calm()) return;
  // Почали писати знову, не дописавши, — старий запис уже нічого не прибирає.
  const run = String(++last);
  // «Було» й «стало» — різного кольору, тож пишемо їх окремо.
  // Згорнутих умов не видно: на них час не витрачаємо.
  const lines = [...sheet.querySelectorAll<HTMLElement>(INK)].filter((el) => !el.closest(".unfold-body:not(.open)")).flatMap((el) => {
    const parts = [...el.querySelectorAll<HTMLElement>(".deal-was > *")];
    return parts.length ? parts : [el];
  });
  const total = lines.reduce((n, el) => n + (el.textContent?.length ?? 0), 0) || 1;
  let done = 0;
  for (const el of lines) {
    const share = (el.textContent?.length ?? 0) / total;
    el.dataset.ink = run;
    // Стан у графі міг мати власну появу: удвох вони блимають.
    el.style.animation = "none";
    const clear = () => {
      if (el.dataset.ink === run) delete el.dataset.ink;
    };
    el.animate([{ backgroundPosition: "100% 0" }, { backgroundPosition: "0 0" }], {
      delay: done * PAGE_MS,
      duration: Math.max(LINE_MS, share * PAGE_MS * 1.6),
      easing: "linear",
      fill: "both",
    }).finished.then(clear, clear);
    done += share;
  }
  // Дії — останніми, коли аркуш уже дописано. Доти не натискаються: на місці «Погодитись» уже інша дія.
  const acts = sheet.querySelector<HTMLElement>(".deal-acts");
  if (!acts) return;
  acts.dataset.wait = run;
  const ready = () => {
    if (acts.dataset.wait === run) delete acts.dataset.wait;
  };
  acts.animate([{ opacity: 0 }, { opacity: 1 }], { delay: PAGE_MS, duration: 260, easing: "ease-out", fill: "backwards" }).finished.then(ready, ready);
}

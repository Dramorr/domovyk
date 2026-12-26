// Новий аркуш не з'являється готовим: текст на ньому пишеться рядок за рядком (ADR 0044).
// Рухається лише фарба тексту (стилі — `[data-ink]`), розмітка й розміри стоять на місці.

/** Що пишемо, у порядку читання. */
const INK = ".deal-title, .deal-price > *, .deal-facts > *, .deal-quote > span, .deal-terms-head, .deal-role, .deal-ink, .deal-side > b, .deal-actions button";
const TABS = ".paper-tab, .deal-below .link";

/** Уся сторінка — приблизно за стільки, хоч слово на ній, хоч довгий лист. */
const PAGE_MS = 650;
const LINE_MS = 260;

export function calm(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function writeSheet(sheet: HTMLElement): void {
  if (calm()) return;
  const lines = [...sheet.querySelectorAll<HTMLElement>(INK)];
  const total = lines.reduce((n, el) => n + (el.textContent?.length ?? 0), 0) || 1;
  let done = 0;
  for (const el of lines) {
    const share = (el.textContent?.length ?? 0) / total;
    el.dataset.ink = "";
    const clear = () => delete el.dataset.ink;
    el.animate([{ backgroundPosition: "100% 0" }, { backgroundPosition: "0 0" }], {
      delay: done * PAGE_MS,
      duration: Math.max(LINE_MS, share * PAGE_MS * 1.6),
      easing: "linear",
      fill: "both",
    }).finished.then(clear, clear);
    done += share;
  }
  // Закладки приклеюють, коли аркуш уже дописано.
  for (const el of sheet.querySelectorAll<HTMLElement>(TABS)) {
    const from = el.closest(".deal-side.tenant") ? 26 : -26;
    el.animate([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: "none" }], {
      delay: PAGE_MS,
      duration: 260,
      easing: "ease-out",
      fill: "backwards",
    });
  }
}

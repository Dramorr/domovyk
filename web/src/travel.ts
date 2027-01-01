// Перехід між сторінками: нова насувається на стару, «Назад» — навпаки; шапка стоїть на місці.
// Рухає сам браузер (View Transitions). Де він так не вміє, сторінка проступає, як і раніше (styles.css).

import { flushSync } from "react-dom";

import { calm } from "./writing";

export type Way = "forward" | "back" | "fade";

let inside = false;
/** Сторінка з'являється всередині переходу: своєї появи їй не треба. */
export const travelling = (): boolean => inside;

let bare = false;
/** Перехід, який показує сам екран («Всі заявки»): свого тут не додаємо. */
export function atOnce(change: () => void): void {
  bare = true;
  try {
    change();
  } finally {
    bare = false;
  }
}

let last = 0;

export function travel(way: Way, update: () => void): void {
  if (bare || !("startViewTransition" in document) || calm() || document.visibilityState !== "visible") return update();
  const root = document.documentElement;
  const run = ++last;
  root.dataset.go = way;
  const move = document.startViewTransition(() => {
    inside = true;
    try {
      flushSync(update);
    } finally {
      inside = false;
    }
  });
  const end = () => {
    if (run === last) delete root.dataset.go;
  };
  // Перервали новим переходом — не помилка.
  move.ready.catch(() => undefined);
  move.finished.then(end, end);
}

const WAIT_MS = 2000;
let stop: (() => void) | null = null;

/** Повертає прокрутку туди, де її лишили. Вміст ще вантажиться — чекаємо, доки сторінка доросте. */
export function scrollBack(y: number): void {
  stop?.();
  window.scrollTo(0, y);
  if (Math.abs(window.scrollY - y) < 2) return;
  const watch = new ResizeObserver(() => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) < 2) stop?.();
  });
  const timer = window.setTimeout(() => stop?.(), WAIT_MS);
  // Людина вже гортає сама — не заважаємо.
  const mine = new AbortController();
  for (const type of ["touchstart", "wheel", "keydown", "pointerdown"]) window.addEventListener(type, () => stop?.(), { signal: mine.signal, passive: true });
  stop = () => {
    watch.disconnect();
    window.clearTimeout(timer);
    mine.abort();
    stop = null;
  };
  watch.observe(document.body);
}

// Стіл під аркушами завжди заввишки з аркуш, що зверху. Перегорнули — низ столу плавно
// доходить до нової висоти, а не тягне за собою сусідні аркуші.

import { useEffect, useLayoutEffect, useRef } from "react";

import { below, EASE, hush, scrollJump, stretch } from "./sheetMotion";
import { calm } from "./writing";

/** Стільки ж летить сам аркуш (`.path-sheet` у styles.css). */
const MS = 550;

type Run = { all: Animation[]; clear: () => void };

const topOf = (stack: HTMLElement) => stack.querySelector<HTMLElement>(":scope > .path-sheet:not(.past, .next, .far, .off)");

/** Стіл заввишки `from` стає `to`. Доки рухається, у розкладці він має більшу з двох висот: вікно столу
    зсуваємо, а аркуші в ньому — назустріч, тож вони стоять, а їде лише нижній край. */
function play(stack: HTMLElement, from: number, to: number, pad: number, old: HTMLElement | null, ms: number): Run | null {
  const page = stack.closest<HTMLElement>(".screen");
  if (!page) return null;
  const timing: KeyframeAnimationOptions = { duration: ms, easing: EASE, fill: "both" };
  const tall = Math.max(from, to);
  stack.style.height = `${tall}px`;
  const all: Animation[] = [];
  const done = hush();
  // Окрема властивість translate: з transform аркуша чи згину вона складається, а не сперечається.
  const slide = (el: Element, a: number, b: number) => all.push(el.animate([{ translate: `0 ${a}px` }, { translate: `0 ${b}px` }], timing));

  slide(stack, from - tall, to - tall);
  for (const el of below(stack, page)) slide(el, from - tall, to - tall);
  // Був верхнім, ліг під інший: написане на ньому ще видно, тож не стискаємо його, а підрізаємо.
  const under = old?.matches(".next, .far") ? old : null;
  for (const el of stack.querySelectorAll<HTMLElement>(":scope > .path-sheet")) {
    slide(el, tall - from, tall - to);
    if (el !== under && el.matches(".next, .far")) all.push(...stretch(el, (from - pad) / (tall - pad), (to - pad) / (tall - pad), timing));
  }
  if (under && to > from) Object.assign(under.style, { height: `${from - pad}px`, bottom: "auto" });
  else if (under) all.push(under.animate([{ clipPath: "inset(-20px -20px 0px)" }, { clipPath: `inset(-20px -20px ${from - to}px)` }], timing));
  const jump = to < from ? scrollJump(from - to) : 0;
  if (jump) slide(page, 0, jump);

  return {
    all,
    clear: () => {
      stack.style.height = "";
      if (under) Object.assign(under.style, { height: "", bottom: "" });
      all.forEach((a) => a.cancel());
      done();
    },
  };
}

/** `top` — який аркуш зверху; `ms` — за скільки він перегортається. Повертає ref для `.path-stack`. */
export function useStackHeight(top: string | number | undefined, ms = MS) {
  const stack = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const last = useRef<HTMLElement | null>(null);
  const running = useRef<Run | null>(null);
  useLayoutEffect(() => {
    const el = stack.current;
    if (!el) return;
    const old = last.current;
    const sheet = topOf(el);
    last.current = sheet;
    // Перегорнули ще раз на півдорозі — рушаємо звідти, де край столу зараз.
    let from = shown.current;
    if (running.current) {
      from = el.offsetHeight + (parseFloat(getComputedStyle(el).translate.split(" ")[1] ?? "") || 0);
      running.current.clear();
      running.current = null;
    }
    // Перший показ — без руху.
    if (!from || !sheet || calm()) return;
    // Спершу тримаємо стару висоту: сторінка, що на мить покоротшала б, збила б прокрутку.
    el.style.height = `${from}px`;
    const css = getComputedStyle(el);
    const pad = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
    const to = sheet.offsetHeight + pad;
    const run = Math.abs(to - from) < 1 ? null : play(el, from, to, pad, old, ms);
    if (!run) {
      el.style.height = "";
      return;
    }
    running.current = run;
    run.all[0]!.onfinish = () => {
      if (running.current !== run) return;
      running.current = null;
      run.clear();
    };
  }, [top, ms]);
  useEffect(() => {
    const el = stack.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      shown.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return stack;
}

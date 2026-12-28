// Згин аркуша «Усі умови»: аркуш плавно росте вниз і так само складається.
// Висоту щокадру не міняємо — телефон перераховував би й перемальовував усю сторінку. Розкладка
// міняється один раз, а рухаються готові шари, самим transform: низ аркуша, папір і все, що під ним.

import { useLayoutEffect, useRef } from "react";

import { calm } from "./writing";

const MS = 450;
const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";
const STEPS = 16;

/** Усе видиме, що в потоці сторінки лежить нижче за `from`, до меж `root`. Порожнє не рухаємо:
    через нього браузер веде рух на головному потоці, а не на відеокарті. */
function below(from: Element, root: Element): Element[] {
  const out: Element[] = [];
  for (let el: Element | null = from; el && el !== root; el = el.parentElement)
    for (let next = el.nextElementSibling; next; next = next.nextElementSibling)
      if (next.getBoundingClientRect().height && !["absolute", "fixed"].includes(getComputedStyle(next).position)) out.push(next);
  return out;
}

/** Рух від згорнутого до розгорнутого (`open`) чи назад. Розкладка вже розгорнута. */
function play(fold: HTMLElement, open: boolean): Animation[] {
  const sheet = fold.closest<HTMLElement>(".path-sheet");
  const stack = sheet?.closest<HTMLElement>(".path-stack");
  const page = stack?.closest<HTMLElement>(".screen");
  if (!sheet || !stack || !page) return [];

  // На скільки аркуш вищий за згорнутий; коротший за свою найменшу висоту він не буває.
  const tall = sheet.offsetHeight;
  const grow = Math.min(fold.offsetHeight, tall - (parseFloat(getComputedStyle(sheet).minHeight) || 0));
  if (grow <= 0) return [];
  const low = tall - grow;

  const all: Animation[] = [];
  const run = (el: Element, folded: Keyframe, unfolded: Keyframe, more: KeyframeAnimationOptions = {}) =>
    all.push(el.animate(open ? [folded, unfolded] : [unfolded, folded], { duration: MS, easing: EASE, fill: "both", ...more }));
  const up = { transform: `translateY(${-grow}px)` };
  const still = { transform: "translateY(0)" };

  // Вікно їде вниз, вміст у ньому стоїть: рядки відкриває нижній край аркуша, і край той м'який.
  run(fold.parentElement!, up, still);
  run(fold, { transform: `translateY(${grow}px)` }, still);
  run(fold, up, still, { pseudoElement: "::after" });
  run(fold, { opacity: 1 }, { opacity: 0 }, { pseudoElement: "::after", ...(open ? { easing: "ease-in" } : { duration: 200, easing: "ease-out" }) });
  // Папір аркуша — окремий шар: верх на місці, низ їде.
  run(sheet, { transform: `scaleY(${low / tall})` }, { transform: "scaleY(1)" }, { pseudoElement: "::before" });
  for (const el of below(fold.parentElement!, sheet)) run(el, up, still);
  for (const el of below(stack, page)) run(el, up, still);

  // Сусідні аркуші повернуті довкола своєї середини, а вона теж зсувається.
  for (const el of stack.querySelectorAll<HTMLElement>(":scope > .path-sheet")) {
    const from = Math.min(el.offsetHeight, low) / el.offsetHeight;
    if (el === sheet || from === 1) continue;
    const place = getComputedStyle(el).transform;
    const at = place === "none" ? "" : place;
    run(
      el,
      { transform: `translateY(${(-el.offsetHeight * (1 - from)) / 2}px) ${at} scaleY(${from})` },
      { transform: `translateY(0px) ${at} scaleY(1)` },
    );
    // Кольоровий край дії на них не сплющується разом з папером.
    const frames = Array.from({ length: STEPS + 1 }, (_, i) => ({ transform: `scaleY(${1 / (from + (1 - from) * (i / STEPS))})` }));
    all.push(el.animate(open ? frames : frames.reverse(), { duration: MS, easing: EASE, fill: "both", pseudoElement: "::after" }));
  }

  // Згорнута сторінка коротша, і прокрутка сама стане вище: доводимо до того місця рухом.
  const view = document.scrollingElement;
  if (!open && view) {
    const jump = view.scrollTop - Math.max(0, view.scrollHeight - view.clientHeight - grow);
    if (jump > 0) run(page, { transform: `translateY(${jump}px)` }, still);
  }
  return all;
}

/** Повертає ref для `.deal-more`. */
export function useUnfold(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  const moving = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const fold = ref.current;
    if (!fold || was.current === open) return;
    was.current = open;
    // Передумали на півдорозі — той самий рух назад, з того місця, де аркуш зараз.
    if (moving.current.length) {
      moving.current.forEach((a) => a.reverse());
      return;
    }
    if (calm()) return;
    const sheet = fold.closest<HTMLElement>(".path-sheet");
    // Доки складається, вміст ще на місці (styles.css).
    sheet?.setAttribute("data-unfold", "");
    const all = play(fold, open);
    moving.current = all;
    const end = () => {
      if (moving.current !== all) return;
      // Рух розвернули — чекаємо, доки він дійде.
      if (all.some((a) => a.playState === "running" || a.pending)) return;
      moving.current = [];
      sheet?.removeAttribute("data-unfold");
      all.forEach((a) => a.cancel());
    };
    if (all.length) all.forEach((a) => (a.onfinish = end));
    else end();
  }, [open]);
  return ref;
}

// Спільне для руху аркушів і розділів (unfold.tsx, stackHeight.ts, settle.ts). Розміри щокадру не міняємо: телефон перераховував
// би й перемальовував усю сторінку. Розкладка міняється один раз, а рухаються готові шари.

import { calm } from "./writing";

export const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";

let busy = 0;
/** Сторінку вже веде власний рух (згин, стіл): settle.ts не втручається. Повертає, як сказати «готово». */
export function hush(): () => void {
  busy += 1;
  let over = false;
  return () => {
    if (over) return;
    over = true;
    // Розкладка міняється востаннє саме тепер — settle.ts помітить це ще до наступного кадру.
    requestAnimationFrame(() => requestAnimationFrame(() => (busy -= 1)));
  };
}
export const hushed = (): boolean => busy > 0;

/** Точка, довкола якої повернуті аркуші стосу, — від верху, щоб не залежала від висоти (styles.css). */
export const PIVOT = 250;

const STEPS = 16;

/** Усе видиме, що в потоці сторінки лежить нижче за `from`, до меж `root`. Порожнє не рухаємо:
    через нього браузер веде рух на головному потоці, а не на відеокарті. */
export function below(from: Element, root: Element): Element[] {
  const out: Element[] = [];
  for (let el: Element | null = from; el && el !== root; el = el.parentElement)
    for (let next = el.nextElementSibling; next; next = next.nextElementSibling)
      if (next.getBoundingClientRect().height && !["absolute", "fixed"].includes(getComputedStyle(next).position)) out.push(next);
  return out;
}

/** Чистий аркуш під верхнім міняє висоту: частка `from` → `to` від тієї, що в розкладці. Верх на місці. */
export function stretch(el: HTMLElement, from: number, to: number, timing: KeyframeAnimationOptions): Animation[] {
  // Аркуш саме міняє місце в стосі — ведемо і це: наш рух перекриває перехід зі стилів.
  const move = el.getAnimations().find((a): a is CSSTransition => "transitionProperty" in a && a.transitionProperty === "transform");
  const ends = (move?.effect as KeyframeEffect | undefined)?.getKeyframes().map((f) => String(f.transform));
  // Два рухи одного transform відеокарта разом не бере — лишаємо свій.
  move?.finish();
  const still = getComputedStyle(el).transform;
  const at = (place: string | undefined, k: number) => ({ transform: `${!place || place === "none" ? "" : place} translateY(${(k - 1) * PIVOT}px) scaleY(${k})` });
  // Кольоровий край дії на ньому не сплющується разом з папером.
  const edge = Array.from({ length: STEPS + 1 }, (_, i) => ({ transform: `scaleY(${1 / (from + ((to - from) * i) / STEPS)})` }));
  return [
    el.animate([at(ends?.[0] ?? still, from), at(ends?.[ends.length - 1] ?? still, to)], timing),
    el.animate(edge, { ...timing, pseudoElement: "::after" }),
  ];
}

/** Сторінка стане коротшою на `less`, і прокрутка сама стрибне вище. На скільки. */
export function scrollJump(less: number): number {
  const view = document.scrollingElement;
  return view ? Math.max(0, view.scrollTop - Math.max(0, view.scrollHeight - view.clientHeight - less)) : 0;
}

/** Видовжена крапка (DealPath) переходить від `from` до `to`: ширини вже нові, рухаємо самі крапки. */
export function moveDots(list: HTMLElement, from: number, to: number): void {
  if (calm()) return;
  const buttons = [...list.querySelectorAll("button")];
  const width = (i: number) => parseFloat(getComputedStyle(buttons[i]!, "::before").width);
  if (!buttons[from] || !buttons[to]) return;
  const long = width(to);
  const short = width(from);
  const timing = { duration: 300, easing: "ease" };
  buttons.forEach((el, i) => {
    const x = (long - short) * (Number(i > from) - Number(i > to));
    if (x) el.animate([{ transform: `translateX(${x}px)` }, { transform: "none" }], timing);
    if (i === from || i === to)
      el.animate([{ transform: `scaleX(${i === from ? long / short : short / long})` }, { transform: "none" }], { ...timing, pseudoElement: "::before" });
  });
}

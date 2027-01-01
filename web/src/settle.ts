// Щось на сторінці з'явилось, зникло чи змінило висоту — решта не стрибає на нове місце, а доїжджає,
// і нове проступає. Одне на всі сторінки й шторки: окремим екранам про це дбати не треба.
// Розкладка міняється один раз, рухаються готові шари, самим translate (як у sheetMotion.ts).

import { useLayoutEffect, type RefObject } from "react";

import { EASE, hushed } from "./sheetMotion";
import { calm } from "./writing";

const MS = 280;
/** Глибше за цей рівень дрібниці рухаються разом зі своїм блоком. */
const DEPTH = 9;
/** Стільки вже не сторінка, а довгий список: рухати його дорого. */
const MOST = 1500;
/** Далі за пів екрана не веземо: довгий рух лише заважає. Сторінка в цю мить щойно завантажилась. */
const FAR = 0.5;
/** Усередині свій рух або своя прокрутка. */
const OWN = ".path-stack:has(> .path-sheet + .path-sheet), .intro-viewport, .photo-slider, .mascot, .deco-divider, .home-town, .pdf-viewer, .maplibregl-map, svg, canvas, video, select, textarea, [data-still]";

type Spot = { parent: Element; top: number };

function look(root: HTMLElement): Map<HTMLElement, Spot> {
  const out = new Map<HTMLElement, Spot>();
  const walk = (parent: HTMLElement, depth: number) => {
    const from = parent.offsetTop;
    for (const el of parent.children) {
      if (!(el instanceof HTMLElement) || out.size > MOST) continue;
      // Відлік — від батька: рух батька дитину вже везе.
      const top = el.offsetParent === parent ? el.offsetTop : el.offsetTop - from;
      out.set(el, { parent, top });
      if (depth < DEPTH && !el.matches(OWN)) walk(el, depth + 1);
    }
  };
  walk(root, 1);
  return out;
}

const moving = new WeakMap<Element, Animation>();

/** Скільки елементу ще лишилось проїхати. */
function rest(el: Element): number {
  const move = moving.get(el);
  if (move?.playState !== "running") return 0;
  return parseFloat(getComputedStyle(el).translate.split(" ")[1] ?? "") || 0;
}

function glide(el: HTMLElement, from: number, to = 0, after?: () => void): void {
  moving.get(el)?.cancel();
  const move = el.animate([{ translate: `0 ${from}px` }, { translate: `0 ${to}px` }], { duration: MS, easing: EASE, fill: after ? "forwards" : "none" });
  moving.set(el, move);
  if (after) move.onfinish = after;
}

const inFlow = (el: Element) => ["static", "relative"].includes(getComputedStyle(el).position);
const onScreen = (el: Element, slack: number) => {
  const box = el.getBoundingClientRect();
  return box.height > 0 && box.bottom > -slack && box.top < window.innerHeight + slack;
};

/** `sheet` — шторка: стоїть на нижньому краю, тож росте й меншає вгору. */
export function watchLayout(root: HTMLElement, sheet = false): () => void {
  let was = look(root);
  let width = root.clientWidth;
  let height = root.offsetHeight;
  /** Шторка саме меншає: тримаємо їй стару висоту. */
  let held: (() => void) | null = null;

  const check = () => {
    held?.();
    const now = look(root);
    const before = was;
    const shorter = height - root.offsetHeight;
    was = now;
    height = root.offsetHeight;
    const turned = width !== root.clientWidth;
    width = root.clientWidth;
    if (turned || hushed() || calm() || Math.max(now.size, before.size) > MOST) return;

    const far = window.innerHeight * FAR;
    for (const [el, { parent, top }] of now) {
      const old = before.get(el);
      if (!old) {
        // Нове — лише найвищий з нових елементів: решта проступає разом з ним.
        if ((parent === root || before.has(parent as HTMLElement)) && el.offsetHeight && inFlow(el) && !el.getAnimations().length)
          el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS, easing: "ease-out" });
        continue;
      }
      const d = old.parent === parent ? old.top - top : 0;
      if (Math.abs(d) < 1 || !el.offsetHeight) continue;
      const way = d + rest(el);
      if (!inFlow(el) || !onScreen(el, Math.abs(way))) continue;
      if (Math.abs(way) < far) glide(el, way);
      else el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS, easing: "ease-out" });
    }

    if (!sheet || Math.abs(shorter) < 1 || root.closest(".closing")) return;
    if (shorter < 0) return glide(root, -shorter + rest(root));
    // Меншає: низ на місці, а верх їде вниз. До кінця руху в розкладці висота стара.
    const pad = parseFloat(getComputedStyle(root).paddingBottom);
    root.style.paddingBottom = `${pad + shorter}px`;
    held = () => {
      held = null;
      moving.get(root)?.cancel();
      root.style.paddingBottom = "";
    };
    glide(root, 0, shorter, () => held?.());
  };

  const size = new ResizeObserver(() => {
    if (!held) check();
  });
  const observe = () => {
    size.disconnect();
    size.observe(root);
    for (const el of root.children) size.observe(el);
  };
  const nodes = new MutationObserver((list) => {
    if (list.some((m) => m.target === root)) observe();
    check();
  });
  nodes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  observe();
  return () => {
    size.disconnect();
    nodes.disconnect();
    held?.();
  };
}

export function useSettle(ref: RefObject<HTMLElement>, on = true, sheet = false): void {
  useLayoutEffect(() => (on && ref.current ? watchLayout(ref.current, sheet) : undefined), [ref, on, sheet]);
}

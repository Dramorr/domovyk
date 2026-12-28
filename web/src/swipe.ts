// Перегортання аркушів пальцем: шлях оренди (DealPath) і стопка нових заявок (ApplicationStack).
// Аркуш за пальцем рухаємо напряму, повз React: перемальовувати весь стос на кожен рух — дорого.

import { useRef, useState, type PointerEvent } from "react";

/** Далі, ніж на стільки, — це вже «перегорнути», а не випадковий рух. */
const SWIPE_PX = 50;

/** Куди тягнуть: 1 — до наступного аркуша (вліво), -1 — до попереднього, 0 — нікуди. */
export type Dir = 1 | 0 | -1;
/** Який аркуш їде за пальцем і де він на зсуві `x`. */
export type Held = (stack: HTMLElement, dir: 1 | -1) => { el: Element | null | undefined; at: (x: number) => string };

export const pulled = (x: number) => `translateX(${x}px) rotate(${x / 70}deg)`;

export function useSwipe(can: { next: boolean; prev: boolean }, held: Held, onTurn: (dir: 1 | -1) => void) {
  const [dir, setDir] = useState<Dir>(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  const drag = useRef<{ x: number; dir: Dir; el: HTMLElement | null } | null>(null);

  /** Далі аркуш веде перехід зі стилів — з того місця, де його відпустили. */
  const release = () => {
    const el = drag.current?.el;
    if (el) Object.assign(el.style, { transform: "", transition: "" });
  };

  function move(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const x = e.clientX - start.current.x;
    if (!drag.current) {
      const y = e.clientY - start.current.y;
      if (Math.abs(x) < 10 || Math.abs(x) < Math.abs(y)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: 0, dir: 0, el: null };
    }
    const to: Dir = x < 0 && can.next ? 1 : x > 0 && can.prev ? -1 : 0;
    const sheet = to ? held(e.currentTarget, to) : null;
    const el = sheet?.el instanceof HTMLElement ? sheet.el : null;
    if (el !== drag.current.el) release();
    if (el && sheet) Object.assign(el.style, { transform: sheet.at(x), transition: "none" });
    drag.current = { x, dir: to, el };
    setDir(to);
  }
  function drop(turn: boolean) {
    const was = drag.current;
    release();
    start.current = null;
    drag.current = null;
    if (turn && was?.dir && Math.abs(was.x) > SWIPE_PX) onTurn(was.dir);
    setDir(0);
  }

  return {
    dir,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        if (e.isPrimary) start.current = { x: e.clientX, y: e.clientY };
      },
      onPointerMove: move,
      onPointerUp: () => drop(true),
      onPointerCancel: () => drop(false),
    },
  };
}

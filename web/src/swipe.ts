// Перегортання аркушів пальцем: шлях оренди (DealPath) і стопка нових заявок (ApplicationStack).

import { useRef, useState, type PointerEvent } from "react";

/** Далі, ніж на стільки, — це вже «перегорнути», а не випадковий рух. */
const SWIPE_PX = 50;

/** Вліво — наступний аркуш (1), вправо — попередній (-1). `shift` — зсув, поки палець на екрані. */
export function useSwipe(can: { next: boolean; prev: boolean }, onTurn: (dir: 1 | -1) => void) {
  const [shift, setShift] = useState<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  function move(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const x = e.clientX - start.current.x;
    if (shift === null) {
      const y = e.clientY - start.current.y;
      if (Math.abs(x) < 10 || Math.abs(x) < Math.abs(y)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setShift((x < 0 ? can.next : can.prev) ? x : 0);
  }
  function drop(turn: boolean) {
    start.current = null;
    if (turn && shift !== null && Math.abs(shift) > SWIPE_PX) onTurn(shift < 0 ? 1 : -1);
    setShift(null);
  }

  return {
    shift: shift ?? 0,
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

// Стіл під аркушами завжди заввишки з аркуш, що зверху. Перегорнули — висота плавно
// доходить до нової, а не тягне за собою сусідні аркуші.

import { useEffect, useLayoutEffect, useRef } from "react";

import { calm } from "./writing";

/** `top` — який аркуш зверху; повертає ref для `.path-stack`. */
export function useStackHeight(top: string | number | undefined) {
  const stack = useRef<HTMLDivElement>(null);
  const shown = useRef(0);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = stack.current;
    if (!el) return;
    running.current?.cancel();
    const to = el.offsetHeight;
    // Перший показ і сталий розмір — без руху.
    if (shown.current && shown.current !== to && !calm())
      running.current = el.animate([{ height: `${shown.current}px` }, { height: `${to}px` }], { duration: 420, easing: "cubic-bezier(0.3, 0.7, 0.2, 1)" });
  }, [top]);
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

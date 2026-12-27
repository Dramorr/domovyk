// Стіл під аркушами завжди заввишки з аркуш, що зверху. Перегорнули — висота плавно
// доходить до нової, а не тягне за собою сусідні аркуші.

import { useEffect, useLayoutEffect, useRef } from "react";

import { calm } from "./writing";

const EASE = "cubic-bezier(0.3, 0.7, 0.2, 1)";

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
      running.current = el.animate([{ height: `${shown.current}px` }, { height: `${to}px` }], { duration: 420, easing: EASE });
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

/** Згин аркуша: висота плавно росте вниз і так само складається. Повертає ref для `.deal-more`. */
export function useUnfold(open: boolean) {
  const fold = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = fold.current;
    if (!el || was.current === open) return;
    was.current = open;
    const full = el.scrollHeight;
    // Передумали на півдорозі — рушаємо звідти, де аркуш зараз.
    const from = running.current?.playState === "running" ? el.offsetHeight : open ? 0 : full;
    running.current?.cancel();
    if (!calm()) running.current = el.animate([{ height: `${from}px` }, { height: `${open ? full : 0}px` }], { duration: 450, easing: EASE });
  }, [open]);
  return fold;
}

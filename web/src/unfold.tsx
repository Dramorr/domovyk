// Згин: розділ плавно розгортається вниз і так само складається — на аркуші чи просто на сторінці.
// Рухаються готові шари, самим transform (sheetMotion.ts): край розділу, папір і все, що під ним.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { below, EASE, hush, scrollJump, stretch } from "./sheetMotion";
import { calm } from "./writing";

const MS = 450;
/** Розгорнутий заголовок не ховається під шапкою застосунку. */
const TOP_GAP = 72;

type Move = { all: Animation[]; end: () => void };

/** Розділи, що рухаються зараз. Сусід складається разом із розгортанням — їхні рухи додаються. */
const running = new Set<Move>();
let together = false;

/** Рух від згорнутого до розгорнутого (`open`) чи назад. Розкладка вже розгорнута.
    `lift` — на скільки прокрутка стане вищою, коли розділ згорнеться. */
function play(fold: HTMLElement, open: boolean, composite: CompositeOperation): { all: Animation[]; lift: number } {
  const all: Animation[] = [];
  const none = { all, lift: 0 };
  const box = fold.parentElement!;
  const sheet = fold.closest<HTMLElement>(".path-sheet");
  const stack = sheet?.closest<HTMLElement>(".path-stack");
  const page = box.closest<HTMLElement>(".screen");
  // У шторці висоту веде сама шторка (settle.ts).
  if (!page || (sheet && !stack)) return none;

  // На скільки стає вище; аркуш, коротший за свою найменшу висоту, не буває.
  const tall = sheet?.offsetHeight ?? 0;
  const grow = sheet ? Math.min(fold.offsetHeight, tall - (parseFloat(getComputedStyle(sheet).minHeight) || 0)) : fold.offsetHeight;
  if (grow <= 0) return none;
  const low = tall - grow;

  const run = (el: Element, folded: Keyframe, unfolded: Keyframe, more: KeyframeAnimationOptions = {}) =>
    all.push(el.animate(open ? [folded, unfolded] : [unfolded, folded], { duration: MS, easing: EASE, fill: "both", composite, ...more }));
  const up = { transform: `translateY(${-grow}px)` };
  const still = { transform: "translateY(0)" };

  // Вікно їде вниз, вміст у ньому стоїть: рядки відкриває нижній край, і край той м'який.
  run(box, up, still);
  run(fold, { transform: `translateY(${grow}px)` }, still);
  run(fold, up, still, { pseudoElement: "::after" });
  run(fold, { opacity: 1 }, { opacity: 0 }, { pseudoElement: "::after", composite: "replace", ...(open ? { easing: "ease-in" } : { duration: 200, easing: "ease-out" }) });
  for (const el of below(box, sheet ?? page)) run(el, up, still);
  if (sheet && stack) {
    // Папір аркуша — окремий шар: верх на місці, низ їде.
    run(sheet, { transform: `scaleY(${low / tall})` }, { transform: "scaleY(1)" }, { pseudoElement: "::before" });
    for (const el of below(stack, page)) run(el, up, still);
    // Сусідні аркуші під ним — такі самі заввишки.
    for (const el of stack.querySelectorAll<HTMLElement>(":scope > .path-sheet")) {
      const k = Math.min(el.offsetHeight, low) / el.offsetHeight;
      if (el !== sheet && k !== 1) all.push(...stretch(el, open ? k : 1, open ? 1 : k, { duration: MS, easing: EASE, fill: "both" }));
    }
  }
  if (open) return { all, lift: 0 };

  // Згорнута сторінка коротша: доводимо до того місця, куди стане прокрутка.
  let lift = scrollJump(grow);
  // Складається розділ над щойно розгорнутим — той не тікає за верхній край.
  const next = [...page.querySelectorAll(".unfold-body.open")].find((el) => box.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && !box.contains(el));
  const head = next?.parentElement?.previousElementSibling;
  if (head) lift = Math.max(lift, Math.min(window.scrollY, TOP_GAP - (head.getBoundingClientRect().top - grow)));
  if (lift > 0) run(page, { transform: `translateY(${lift}px)` }, still, { composite: "replace" });
  return { all, lift };
}

/** Повертає ref для `.unfold-body`. `onFolded` — згорнулось, вміст більше не потрібен. */
export function useUnfold(open: boolean, onFolded?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  const moving = useRef<Move | null>(null);
  const latest = useRef({ open, onFolded });
  latest.current = { open, onFolded };
  useLayoutEffect(() => {
    const fold = ref.current;
    if (!fold || was.current === open) return;
    was.current = open;
    const folded = () => !latest.current.open && latest.current.onFolded?.();
    // Передумали на півдорозі — той самий рух назад, з того місця, де розділ зараз.
    if (moving.current) {
      moving.current.all.forEach((a) => a.reverse());
      return;
    }
    if (calm()) return void folded();
    // Інший розділ ще рухається з минулого дотику — доводимо його до кінця: відлік від готової розкладки.
    if (!together) for (const other of [...running]) other.end();
    const pair = running.size > 0;
    together = true;
    queueMicrotask(() => (together = false));

    const marked = [fold.parentElement!, fold.closest<HTMLElement>(".path-sheet")];
    // Доки складається, вміст ще на місці (styles.css).
    for (const el of marked) el?.setAttribute("data-unfold", "");
    const { all, lift } = play(fold, open, pair ? "add" : "replace");
    const done = all.length ? hush() : undefined;
    const move: Move = {
      all,
      end: () => {
        if (!running.delete(move)) return;
        moving.current = null;
        for (const el of marked) el?.removeAttribute("data-unfold");
        const y = window.scrollY;
        all.forEach((a) => a.cancel());
        if (lift && !latest.current.open) window.scrollTo(0, y - lift);
        done?.();
        folded();
      },
    };
    running.add(move);
    moving.current = move;
    // Рух розвернули — чекаємо, доки він дійде.
    const check = () => all.some((a) => a.playState === "running" || a.pending) || move.end();
    if (all.length) all.forEach((a) => (a.onfinish = check));
    else move.end();
  }, [open]);
  // Пішли зі сторінки посеред руху.
  useLayoutEffect(() => () => moving.current?.end(), []);
  return ref;
}

/** Вміст, що розгортається на місці. Згорнутий — не малюється. */
export function Unfold({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const ref = useUnfold(open, () => setShown(false));
  return (
    <div className="unfold">
      <div ref={ref} className={`unfold-body${open ? " open" : ""}`}>
        {(open || shown) && <div className={className}>{children}</div>}
      </div>
    </div>
  );
}

/** Рядок, що розгортається: натиснув — під ним подробиці. */
export function Details({ className, summary, children }: { className: string; summary: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`${className}${open ? " open" : ""}`}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {summary}
      </button>
      <Unfold open={open}>{children}</Unfold>
    </div>
  );
}

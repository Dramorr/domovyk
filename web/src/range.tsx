// Повзунки: з однією межею й з двома (години показів, ціна у фільтрах). Усередині — звичайні
// input[type=range], тож клавіатура й читачі екрана працюють самі.

import type { CSSProperties, TouchEvent } from "react";

type Base = { min: number; max: number; step?: number; text?: (v: number) => string };

// Шторка закривається рухом пальця вниз — повзунок цей рух не віддає.
const keep = (e: TouchEvent) => e.stopPropagation();

const share = (v: number, min: number, max: number) => (max > min ? Math.min(1, Math.max(0, (v - min) / (max - min))) : 0);

export function Slider({ min, max, step = 1, value, label, text, onChange }: Base & { value: number; label: string; onChange: (v: number) => void }) {
  return (
    <div className="slider" style={{ "--a": 0, "--b": share(value, min, max) } as CSSProperties} onTouchStart={keep}>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={text?.(value)} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

/** Дві межі на одній лінії; одна одну вони не перестрибують. */
export function DualSlider({
  min,
  max,
  step = 1,
  value: [from, to],
  labels,
  text,
  onChange,
}: Base & { value: [number, number]; labels: [string, string]; onChange: (v: [number, number]) => void }) {
  const a = share(from, min, max);
  const props = { type: "range", min, max, step } as const;
  return (
    <div className="slider two" style={{ "--a": a, "--b": share(to, min, max) } as CSSProperties} onTouchStart={keep}>
      <input
        {...props}
        value={from}
        // Обидві межі праворуч в одній точці: рухати можна лише нижню — вона зверху.
        style={a > 0.5 ? { zIndex: 1 } : undefined}
        aria-label={labels[0]}
        aria-valuetext={text?.(from)}
        onChange={(e) => onChange([Math.min(Number(e.target.value), to), to])}
      />
      <input {...props} value={to} aria-label={labels[1]} aria-valuetext={text?.(to)} onChange={(e) => onChange([from, Math.max(Number(e.target.value), from)])} />
    </div>
  );
}

// Поля вибору в анкетах і формах — один вигляд на весь застосунок (ADR 0036):
// у шторках і покрокових питаннях — рядки на всю ширину: іконка, назва, позначка з галочкою
// (кругла — відповідь одна, квадратна — кілька); короткий вибір просто у формі — суцільний ряд
// клітинок, як у фільтрах пошуку (ADR 0041). Пігулки (OneOf) — старий вигляд, у нові форми не ставимо;
// чипи (.chip) — швидким підстановкам.

import type { ReactNode } from "react";

import { Icon } from "./icons";

type Value = string | number | boolean;

/** Один варіант рядком. */
export function Option({
  kind,
  on,
  icon,
  className = "",
  onClick,
  children,
}: {
  kind: "one" | "many";
  on: boolean;
  icon?: ReactNode;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role={kind === "one" ? "radio" : "checkbox"}
      aria-checked={on}
      className={`pq-option pq-row-option${on ? " on" : ""}${className ? ` ${className}` : ""}`}
      onClick={onClick}
    >
      {icon}
      <span className="pq-option-text">{children}</span>
      <span className={`pq-check${kind === "one" ? " one" : ""}`} aria-hidden>
        {on && <Icon name="check" size={16} />}
      </span>
    </button>
  );
}

/** Короткі варіанти суцільним рядом клітинок; `many` — можна кілька. */
export function Cells<T extends string | number>({
  kind,
  name,
  options,
  picked,
  label,
  onPick,
}: {
  kind: "one" | "many";
  name: string;
  options: readonly T[];
  picked: readonly T[];
  label: (v: T) => string;
  onPick: (v: T) => void;
}) {
  const one = kind === "one";
  return (
    <div className="cells" role={one ? "radiogroup" : "group"} aria-label={name}>
      {options.map((o) => {
        const on = picked.includes(o);
        return (
          <button
            key={o}
            type="button"
            role={one ? "radio" : undefined}
            aria-checked={one ? on : undefined}
            aria-pressed={one ? undefined : on}
            className={on ? "on" : undefined}
            onClick={() => onPick(o)}
          >
            {label(o)}
          </button>
        );
      })}
    </div>
  );
}

/** Короткий вибір пігулками — старий вигляд; у нових формах — Cells. */
export function OneOf<T extends Value>({
  name,
  value,
  options,
  label,
  onChange,
}: {
  name: string;
  value: T;
  options: readonly T[];
  label: (v: T) => string;
  onChange: (v: T) => void;
}) {
  return (
    <div className="pq-options" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          role="radio"
          aria-checked={value === o}
          className={`pq-option${value === o ? " on" : ""}`}
          onClick={() => onChange(o)}
        >
          <span className="pq-option-text">{label(o)}</span>
        </button>
      ))}
    </div>
  );
}

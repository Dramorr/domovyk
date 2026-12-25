// Поля вибору в анкетах і формах — один вигляд на весь застосунок (ADR 0036):
// у шторках і покрокових питаннях — рядки на всю ширину: іконка, назва, позначка з галочкою
// (кругла — відповідь одна, квадратна — кілька); короткий вибір просто у формі — пігулки.
// У фільтрах пошуку — рядки з галочками й ряд клітинок (ADR 0041); чипи (.chip) — швидким підстановкам.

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

/** Короткий вибір просто у формі — пігулки, обрана залита кольором режиму. */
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

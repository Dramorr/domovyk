// Поля вибору в анкетах і формах — один вигляд на весь застосунок:
// одна відповідь — пігулки, обрана залита кольором режиму (ADR 0036);
// кілька відповідей — рядки на всю ширину: іконка, назва, квадратик із галочкою.
// Чипи (.chip) лишаються тільки фільтрам пошуку й швидким підстановкам.

import type { ReactNode } from "react";

import { Icon } from "./icons";

type Value = string | number | boolean;

/** Один варіант: пігулка («one») або рядок із галочкою («many»). */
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
      className={`${kind === "many" ? "pq-option pq-row-option" : "pq-option"}${on ? " on" : ""}${className ? ` ${className}` : ""}`}
      onClick={onClick}
    >
      {icon}
      <span className="pq-option-text">{children}</span>
      {kind === "many" && (
        <span className="pq-check" aria-hidden>
          {on && <Icon name="check" size={16} />}
        </span>
      )}
    </button>
  );
}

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
        <Option key={String(o)} kind="one" on={value === o} onClick={() => onChange(o)}>
          {label(o)}
        </Option>
      ))}
    </div>
  );
}

// Поля вибору в анкетах і формах — один вигляд на весь застосунок:
// пігулки, обрана — залита кольором режиму (ADR 0036).
// Чипи (.chip) лишаються тільки фільтрам пошуку й швидким підстановкам.

import type { ReactNode } from "react";

type Value = string | number | boolean;

/** Одна пігулка. */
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
      className={`pq-option${on ? " on" : ""}${className ? ` ${className}` : ""}`}
      onClick={onClick}
    >
      {icon}
      <span className="pq-option-text">{children}</span>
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

export function ManyOf<T extends Value>({
  name,
  values,
  options,
  label,
  icon,
  onToggle,
}: {
  name: string;
  values: readonly T[];
  options: readonly T[];
  label: (v: T) => string;
  icon?: (v: T) => ReactNode;
  onToggle: (v: T) => void;
}) {
  return (
    <div className="pq-options" role="group" aria-label={name}>
      {options.map((o) => (
        <Option key={String(o)} kind="many" on={values.includes(o)} icon={icon?.(o)} onClick={() => onToggle(o)}>
          {label(o)}
        </Option>
      ))}
    </div>
  );
}

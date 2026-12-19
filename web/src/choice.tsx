// Поля вибору в анкетах і формах — один вигляд на весь застосунок:
// обрати одне — плитка з кружечком, обрати кілька — плитка з галочкою.
// Чипи (.chip) лишаються тільки фільтрам пошуку й швидким підстановкам.

import type { ReactNode } from "react";

import { Icon } from "./icons";

type Value = string | number | boolean;

/** Короткі підписи стають поруч, довгі — на весь рядок. */
function columns(labels: string[]): string {
  const longest = Math.max(...labels.map((l) => l.length));
  if (longest <= 8 && labels.length > 2) return " pq-three";
  return longest <= 12 ? " pq-two" : "";
}

/** Одна плитка. */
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
      {kind === "one" ? (
        <span className="pq-radio" aria-hidden />
      ) : (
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
    <div className={`pq-options${columns(options.map(label))}`} role="radiogroup" aria-label={name}>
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
  onToggle,
}: {
  name: string;
  values: readonly T[];
  options: readonly T[];
  label: (v: T) => string;
  onToggle: (v: T) => void;
}) {
  return (
    <div className={`pq-options${columns(options.map(label))}`} role="group" aria-label={name}>
      {options.map((o) => (
        <Option key={String(o)} kind="many" on={values.includes(o)} onClick={() => onToggle(o)}>
          {label(o)}
        </Option>
      ))}
    </div>
  );
}

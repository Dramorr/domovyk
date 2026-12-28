// Поля вибору в анкетах і формах — один вигляд на весь застосунок (ADR 0036):
// у шторках і покрокових питаннях — рядки на всю ширину: іконка, назва, позначка з галочкою
// (кругла — відповідь одна, квадратна — кілька); короткий вибір просто у формі — суцільний ряд
// клітинок, як у фільтрах пошуку (ADR 0041); довгий чи змінний перелік у формі — поле-список
// (<Field keep><select>). Чипи (.chip) — швидким підстановкам.

import type { ReactNode } from "react";

import { Icon } from "./icons";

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
        const text = label(o);
        return (
          <button
            key={o}
            type="button"
            role={one ? "radio" : undefined}
            aria-checked={one ? on : undefined}
            aria-pressed={one ? undefined : on}
            className={`${on ? "on" : ""}${text.length > 3 ? " long" : ""}`.trim() || undefined}
            onClick={() => onPick(o)}
          >
            {text}
          </button>
        );
      })}
    </div>
  );
}

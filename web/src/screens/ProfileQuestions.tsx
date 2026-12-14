// Розділ анкети об'єкта (FR-PRP-8): як питати й як показувати відповіді.
//
// Порожній розділ — покроково: одне питання на екрані, великі рівні плитки з іконками;
// далі — лише кнопкою, щоб помилковий тап виправлявся на місці. Заповнений — зведення:
// рядок «питання · відповідь ›», тап відкриває шторку з тим самим питанням і `Готово`.
// Важливе без відповіді — крапка біля назви. До «інше» можна вписати свій варіант.
// Значення лише змінюються тут; зберігає їх батько (одна кнопка «Зберегти» на всю анкету).

import { useState } from "react";

import { Icon } from "../icons";
import { t, type TextKey } from "../i18n";
import { formatMoneyInput, MoneyInput } from "../money";
import { OptionIcon } from "../optionIcons";
import {
  GROUP_TITLE,
  hasOther,
  isCounter,
  isWideList,
  OTHER_MAX,
  unitOf,
  type FieldSpec,
  type SectionSpec,
} from "../profileSpec";
import { Sheet, SheetHead } from "../ui";

export type Values = Record<string, unknown>;

export const DESCRIPTION_MIN = 80; // як domain/property_profile.py

function label(key: string): string {
  return t(key as TextKey);
}

/** Чи є відповідь на поле (порожній список «нічого з цього» — теж відповідь). */
export function answered(v: unknown): boolean {
  return v !== null && v !== undefined && v !== "";
}

const isMoney = (spec: FieldSpec) => spec.kind === "int" && spec.key.endsWith("_uah");

/** Відповідь коротко, для рядка зведення; null — ще не відповіли. */
function summary(spec: FieldSpec, values: Values): string | null {
  const v = values[spec.key];
  if (!answered(v)) return null;
  switch (spec.kind) {
    case "choice": {
      const other = values[`${spec.key}_other`];
      return v === "other" && typeof other === "string" && other ? other : label(`pf_${spec.key}__${String(v)}`);
    }
    case "bool":
      return v ? t("pf_yes") : t("pf_no");
    case "multi": {
      const list = Array.isArray(v) ? (v as string[]) : [];
      return list.length ? list.map((o) => label(`pf_${spec.key}__${o}`)).join(", ") : t("pf_none_of_these");
    }
    case "int":
    case "decimal": {
      const unit = unitOf(spec);
      const num = isMoney(spec) ? formatMoneyInput(String(v)) : String(v).replace(".", ",");
      return unit ? `${num} ${label(unit)}` : num;
    }
    case "text":
      return String(v);
  }
}

/** Назва питання; крапка — важливе й ще без відповіді. */
function Question({ spec, important, as: Tag = "span" }: { spec: FieldSpec; important: boolean; as?: "span" | "h3" }) {
  return (
    <Tag className="pq-name">
      {important && <span className="pq-dot" role="img" aria-label={t("pf_important_tag")} />}
      {label(`pf_${spec.key}`)}
    </Tag>
  );
}

/** Сам елемент відповіді: варіанти — рівними плитками на всю ширину, числа — полем з одиницею. */
export function Answer({
  spec,
  value,
  onChange,
  autoFocus = false,
}: {
  spec: FieldSpec;
  value: unknown;
  onChange: (v: unknown) => void;
  autoFocus?: boolean;
}) {
  switch (spec.kind) {
    case "choice":
      return (
        <div className="pq-options" role="radiogroup" aria-label={label(`pf_${spec.key}`)}>
          {spec.options.map((o) => {
            const on = value === o;
            return (
              <button
                key={o}
                type="button"
                role="radio"
                aria-checked={on}
                className={`pq-option${on ? " on" : ""}`}
                onClick={() => onChange(on ? null : o)}
              >
                <OptionIcon field={spec.key} option={o} />
                <span className="pq-option-text">{label(`pf_${spec.key}__${o}`)}</span>
                <span className="pq-radio" aria-hidden />
              </button>
            );
          })}
        </div>
      );
    case "bool":
      return (
        <div className="pq-options pq-two" role="radiogroup" aria-label={label(`pf_${spec.key}`)}>
          {([true, false] as const).map((b) => {
            const on = value === b;
            return (
              <button
                key={String(b)}
                type="button"
                role="radio"
                aria-checked={on}
                className={`pq-option${on ? " on" : ""}`}
                onClick={() => onChange(on ? null : b)}
              >
                <OptionIcon field="bool" option={String(b)} />
                <span className="pq-option-text">{b ? t("pf_yes") : t("pf_no")}</span>
                <span className="pq-radio" aria-hidden />
              </button>
            );
          })}
        </div>
      );
    case "multi": {
      const selected = (value as string[] | null | undefined) ?? null;
      const none = selected !== null && selected.length === 0;
      const toggle = (o: string) => {
        const base = selected ?? [];
        onChange(base.includes(o) ? base.filter((x) => x !== o) : [...base, o]);
      };
      return (
        <div className={`pq-options${isWideList(spec) ? " pq-wide" : ""}`} aria-label={label(`pf_${spec.key}`)}>
          {spec.options.map((o) => {
            const on = !!selected?.includes(o);
            return (
              <button key={o} type="button" aria-pressed={on} className={`pq-option${on ? " on" : ""}`} onClick={() => toggle(o)}>
                <OptionIcon field={spec.key} option={o} />
                <span className="pq-option-text">{label(`pf_${spec.key}__${o}`)}</span>
                <span className="pq-check" aria-hidden>
                  {on && <Icon name="check" size={16} />}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={none}
            className={`pq-option pq-none${none ? " on" : ""}`}
            onClick={() => onChange(none ? null : [])}
          >
            <OptionIcon field="none" option="none" />
            <span className="pq-option-text">{t("pf_none_of_these")}</span>
            <span className="pq-check" aria-hidden>
              {none && <Icon name="check" size={16} />}
            </span>
          </button>
        </div>
      );
    }
    case "int":
    case "decimal":
      // Суми в гривнях (комуналка) — з пробілами між тисячами й «₴» у полі, як і всі ціни.
      if (isMoney(spec)) {
        return (
          <div className="pq-unit">
            <MoneyInput
              maxDigits={6}
              autoFocus={autoFocus}
              aria-label={label(`pf_${spec.key}`)}
              value={value === null || value === undefined ? "" : String(value)}
              onChange={(raw) => onChange(raw ? Number(raw) : null)}
            />
            <span aria-hidden>{label(unitOf(spec) ?? "pf_per_month")}</span>
          </div>
        );
      }
      if (spec.kind === "int" && isCounter(spec)) {
        return <Counter spec={spec} value={value as number | null | undefined} onChange={onChange} />;
      }
      return (
        <div className="pq-unit">
          <input
            className="input"
            autoFocus={autoFocus}
            aria-label={label(`pf_${spec.key}`)}
            inputMode={spec.kind === "int" ? "numeric" : "decimal"}
            value={value === null || value === undefined ? "" : String(value)}
            onChange={(e) => {
              const raw = e.target.value.trim().replace(",", ".");
              if (!raw) return onChange(null);
              const n = Number(raw);
              if (Number.isFinite(n)) onChange(spec.kind === "int" ? Math.trunc(n) : raw);
            }}
          />
          {unitOf(spec) && <span aria-hidden>{label(unitOf(spec) as string)}</span>}
        </div>
      );
    case "text":
      return (
        <>
          <textarea
            className="input"
            rows={6}
            autoFocus={autoFocus}
            aria-label={label(`pf_${spec.key}`)}
            maxLength={spec.max}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value || null)}
          />
          <span className="hint small">{t("pf_desc_hint", { min: String(DESCRIPTION_MIN) })}</span>
        </>
      );
  }
}

/** Лічильник −/+ для малих цілих: без клавіатури, одним пальцем. «—» — ще не відповіли. */
function Counter({
  spec,
  value,
  onChange,
}: {
  spec: Extract<FieldSpec, { kind: "int" }>;
  value: number | null | undefined;
  onChange: (v: unknown) => void;
}) {
  const has = value !== null && value !== undefined;
  // Перший тап «+» — одиниця (а не нуль), перший «−» — найменше («немає» для балконів).
  const plus = () => onChange(has ? Math.min(spec.max, value + 1) : Math.max(spec.min, 1));
  const minus = () => onChange(has ? Math.max(spec.min, value - 1) : spec.min);
  return (
    <div className="pq-counter" role="group" aria-label={label(`pf_${spec.key}`)}>
      <button type="button" className="pq-counter-btn" aria-label="−" onClick={minus} disabled={has && value <= spec.min}>
        <Icon name="minus" size={22} />
      </button>
      <output className={`pq-counter-value${has ? "" : " empty"}`} aria-live="polite">
        {has ? value : "—"}
      </output>
      <button type="button" className="pq-counter-btn" aria-label="+" onClick={plus} disabled={has && value >= spec.max}>
        <Icon name="plus" size={22} />
      </button>
    </div>
  );
}

/** Відповідь на поле разом зі «своїм варіантом»: обрали «інше» — під плитками поле для тексту. */
function FieldAnswer({
  spec,
  values,
  onChange,
  autoFocus = false,
}: {
  spec: FieldSpec;
  values: Values;
  onChange: (key: string, v: unknown) => void;
  autoFocus?: boolean;
}) {
  const otherKey = `${spec.key}_other`;
  const withOther = hasOther(spec);
  return (
    <>
      <Answer
        spec={spec}
        value={values[spec.key]}
        autoFocus={autoFocus}
        onChange={(v) => {
          onChange(spec.key, v);
          // Свій варіант живе лише при «інше» (бекенд так само його прибирає).
          if (withOther && v !== "other" && values[otherKey] != null) onChange(otherKey, null);
        }}
      />
      {withOther && values[spec.key] === "other" && (
        <input
          className="input pq-other"
          autoFocus
          maxLength={OTHER_MAX}
          placeholder={t("pf_other_placeholder")}
          aria-label={t("pf_other_placeholder")}
          value={(values[otherKey] as string | null | undefined) ?? ""}
          onChange={(e) => onChange(otherKey, e.target.value || null)}
        />
      )}
    </>
  );
}

/** Кроки розділу: сусідні поля з однією групою (комуналка взимку й влітку) — на одному кроці. */
const groupOf = (f: FieldSpec) => (f.kind === "int" || f.kind === "decimal" ? f.group : undefined);
const shortOf = (f: FieldSpec) => (f.kind === "int" || f.kind === "decimal" ? f.short : undefined);

function stepsOf(section: SectionSpec): FieldSpec[][] {
  const steps: FieldSpec[][] = [];
  for (const f of section.fields) {
    const group = groupOf(f);
    const prev = steps[steps.length - 1];
    const prevGroup = prev ? groupOf(prev[0]) : undefined;
    if (group && prev && prevGroup === group) prev.push(f);
    else steps.push([f]);
  }
  return steps;
}

/** Покроково: одне питання за раз, для першого заповнення розділу. */
function Steps({
  section,
  values,
  important,
  onChange,
  onDone,
}: {
  section: SectionSpec;
  values: Values;
  important: (key: string) => boolean;
  onChange: (key: string, v: unknown) => void;
  onDone: () => void;
}) {
  const steps = stepsOf(section);
  // Починаємо з першого кроку без відповіді (повернулись дозаповнити — не з початку).
  const [i, setI] = useState(() => Math.max(0, steps.findIndex((g) => !g.some((f) => answered(values[f.key])))));

  const step = steps[i];
  const group = groupOf(step[0]);
  // Спільне питання на кілька полів (комуналка: «влітку» й «взимку» під одним заголовком).
  const title = step.length > 1 && group ? GROUP_TITLE[group] : undefined;
  const last = i === steps.length - 1;
  const done = step.some((f) => answered(values[f.key]));
  const next = () => {
    if (last) onDone();
    else setI(i + 1);
  };

  return (
    <div className="pq-steps">
      <div className="pq-steps-top">
        <span>{t("pf_step", { n: String(i + 1), total: String(steps.length) })}</span>
        <button type="button" className="link small" onClick={onDone}>
          {t("pf_as_list")}
        </button>
      </div>
      <div className="pq-progress" aria-hidden>
        <span style={{ width: `${(100 * (i + 1)) / steps.length}%` }} />
      </div>
      {/* key — щоб нове питання з'являлось з анімацією, а не перемальовувало старе. */}
      {/* Далі — лише кнопкою: помилковий тап виправляється тут же, без повернення назад. */}
      <div key={step[0].key} className="pq-step">
        {title && (
          <h3 className="pq-name">
            {step.some((f) => important(f.key)) && <span className="pq-dot" role="img" aria-label={t("pf_important_tag")} />}
            {label(title)}
          </h3>
        )}
        {step.map((spec, n) => (
          <div key={spec.key} className={`pq-field${title ? " pq-sub" : ""}`}>
            {title ? (
              <span className="pq-sub-label">{label(shortOf(spec) ?? `pf_${spec.key}`)}</span>
            ) : (
              <Question spec={spec} important={important(spec.key)} as="h3" />
            )}
            <FieldAnswer
              spec={spec}
              values={values}
              onChange={onChange}
              autoFocus={n === 0 && (spec.kind === "int" || spec.kind === "decimal")}
            />
          </div>
        ))}
      </div>
      <div className="pq-steps-nav">
        {i > 0 ? (
          <button type="button" className="button ghost" onClick={() => setI(i - 1)}>
            {t("pf_prev")}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className={done ? "button" : "button secondary"}
          onClick={next}
        >
          {done ? (last ? t("pf_done") : t("next")) : t("pf_skip")}
        </button>
      </div>
    </div>
  );
}

/** Зведення: рядок на питання, тап — шторка з цим питанням. */
function Summary({
  section,
  values,
  important,
  onChange,
}: {
  section: SectionSpec;
  values: Values;
  important: (key: string) => boolean;
  onChange: (key: string, v: unknown) => void;
}) {
  const [editing, setEditing] = useState<FieldSpec | null>(null);
  return (
    <>
      <ul className="pq-summary">
        {section.fields.map((f) => {
          const text = summary(f, values);
          return (
            <li key={f.key}>
              <button type="button" className="pq-row" onClick={() => setEditing(f)}>
                <Question spec={f} important={important(f.key)} />
                <span className={`pq-value${text === null ? " empty" : ""}`}>{text ?? t("pf_set")}</span>
                <Icon name="chevron" size={18} />
              </button>
            </li>
          );
        })}
      </ul>
      {editing && <EditSheet spec={editing} values={values} onChange={onChange} onClose={() => setEditing(null)} />}
    </>
  );
}

function EditSheet({
  spec,
  values,
  onChange,
  onClose,
}: {
  spec: FieldSpec;
  values: Values;
  onChange: (key: string, v: unknown) => void;
  onClose: () => void;
}) {
  return (
    <Sheet label={label(`pf_${spec.key}`)} onClose={onClose} className="pq-sheet">
      {(close) => (
        <>
          <SheetHead title={label(`pf_${spec.key}`)} onClose={close} />
          <FieldAnswer
            spec={spec}
            values={values}
            onChange={onChange}
            autoFocus={spec.kind === "int" || spec.kind === "decimal"}
          />
          <button type="button" className="button" onClick={close}>
            {t("pf_done")}
          </button>
        </>
      )}
    </Sheet>
  );
}

/** Тіло розділу: порожній — покроково, інакше — зведення. */
export function SectionQuestions({
  section,
  values,
  missing,
  onChange,
}: {
  section: SectionSpec;
  values: Values;
  /** Важливі поля, яких бракує для довіри (з бекенда). */
  missing: string[];
  onChange: (key: string, v: unknown) => void;
}) {
  const empty = !section.fields.some((f) => answered(values[f.key]));
  // Режим обираємо раз, коли розділ відкрили: інакше перша ж відповідь викинула б зі сценарію.
  const [steps, setSteps] = useState(empty);
  const important = (key: string) => missing.includes(key) && !answered(values[key]);
  const done = section.fields.filter((f) => answered(values[f.key])).length;

  if (steps) {
    return <Steps section={section} values={values} important={important} onChange={onChange} onDone={() => setSteps(false)} />;
  }
  return (
    <>
      <div className="pq-head">
        <span className="hint small">{t("pf_section_progress", { n: String(done), total: String(section.fields.length) })}</span>
        {done < section.fields.length && (
          <button type="button" className="link small" onClick={() => setSteps(true)}>
            {t("pf_by_step")}
          </button>
        )}
      </div>
      <Summary section={section} values={values} important={important} onChange={onChange} />
    </>
  );
}

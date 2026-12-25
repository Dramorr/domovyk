// Анкета об'єкта, як її бачать орендарі в оголошенні (SRC-CARD, ADR 0042). Опис і правила
// проживання сторінка показує окремо.
//
// Розділ анкети — рядок сторінки, відповіді — у шторці. Самопояснювальне (техніка, зручності,
// ремонт) — круглі іконки з підписом; решта — рядок «назва … відповідь».

import { useState, type ReactNode } from "react";

import { t, type TextKey } from "../i18n";
import uk from "../locales/uk.json";
import { OptionIcon } from "../optionIcons";
import { FORM_SECTIONS, GROUP_TITLE, unitOf, type FieldSpec } from "../profileSpec";
import { Rows, SectionRow } from "../sections";
import { Sheet, SheetHead } from "../ui";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

/** Число з одиницею не рветься на переносі: «3 500 ₴/міс» — цілим. */
const withUnit = (n: string, unit: string) => `${n}\u00a0${k(unit).replace("/", "/\u2060")}`;

/** Назва поля в рядку: коротка (pf_digest_<поле>), якщо є, інакше — як питання в анкеті. */
const fieldLabel = (key: string) => k(`pf_digest_${key}` in uk ? `pf_digest_${key}` : `pf_${key}`);

/** Переліки, де кожен пункт зрозумілий сам по собі — без назви поля. */
const SELF_EXPLAINING = new Set(["appliances", "comfort", "building_features", "accessibility"]);
/** Вибір, де відповідь зрозуміла без назви поля («євроремонт», «роздільні кімнати»). */
const SELF_CHOICE = new Set(["repair", "layout", "building_type"]);

type Tag = { key: string; icon: [string, string]; label?: string; value: string | string[] };

function num(spec: FieldSpec, value: unknown): string {
  return spec.kind === "decimal" || unitOf(spec)
    ? Number(value).toLocaleString("uk-UA", { maximumFractionDigits: 2 })
    : String(value);
}

/** Відповідь текстом (без назви поля); null — немає відповіді, яку варто показувати. */
export function answerText(spec: FieldSpec, value: unknown, details: Record<string, unknown>): string | null {
  if (value === null || value === undefined) return null;
  switch (spec.kind) {
    case "choice": {
      // «Інше» зі своїм варіантом — показуємо сам варіант.
      const other = details[`${spec.key}_other`];
      return value === "other" && typeof other === "string" && other ? other : k(`pf_${spec.key}__${String(value)}`);
    }
    case "multi":
      return Array.isArray(value) && value.length ? value.map((v) => k(`pf_${spec.key}__${String(v)}`)).join(", ") : null;
    case "bool":
      return value ? t("pf_yes") : t("pf_no");
    case "text":
      return null; // свій текст показуємо абзацом
    case "decimal":
    case "int": {
      const unit = unitOf(spec);
      return unit ? withUnit(num(spec, value), unit) : num(spec, value);
    }
  }
}

type NumberSpec = Extract<FieldSpec, { kind: "int" | "decimal" }>;

const groupOf = (fields: FieldSpec[], group: string, d: Record<string, unknown>) =>
  fields.filter((g): g is NumberSpec => (g.kind === "int" || g.kind === "decimal") && g.group === group && d[g.key] != null);

/** Група чисел: одна назва, а літо й зима — кожне своїм рядком. */
function groupLines(members: NumberSpec[], d: Record<string, unknown>): string[] {
  return members.map((g) => {
    const text = `${g.short ? k(g.short).toLowerCase() + " " : ""}${num(g, d[g.key])}`;
    const unit = unitOf(g);
    return unit ? withUnit(text, unit) : text;
  });
}

/** «влітку 1 200 ₴/міс», «взимку 3 500 ₴/міс»; власник не вказав — порожньо. */
export function utilityLines(details: Record<string, unknown>): string[] {
  const fields = FORM_SECTIONS.find((s) => s.key === "utilities")?.fields ?? [];
  return groupLines(groupOf(fields, "utilities", details), details);
}

function sectionTags(fields: FieldSpec[], d: Record<string, unknown>): Tag[] {
  const tags: Tag[] = [];
  const grouped = new Set<string>();
  for (const f of fields) {
    const value = d[f.key];
    if (value === null || value === undefined || grouped.has(f.key)) continue;
    if ((f.kind === "int" || f.kind === "decimal") && f.group && GROUP_TITLE[f.group]) {
      const members = groupOf(fields, f.group, d);
      members.forEach((g) => grouped.add(g.key));
      const lines = groupLines(members, d);
      tags.push({ key: f.key, icon: ["field", f.key], label: k(`pf_digest_${f.group}`), value: lines });
      continue;
    }
    if (f.kind === "multi" && SELF_EXPLAINING.has(f.key)) {
      if (Array.isArray(value)) {
        for (const o of value) {
          tags.push({ key: `${f.key}.${String(o)}`, icon: [f.key, String(o)], value: k(`pf_${f.key}__${String(o)}`) });
        }
      }
      continue;
    }
    const text = answerText(f, value, d);
    if (text === null) continue;
    const icon: [string, string] = f.kind === "choice" ? [f.key, String(value)] : ["field", f.key];
    tags.push({ key: f.key, icon, label: SELF_CHOICE.has(f.key) ? undefined : fieldLabel(f.key), value: text });
  }
  return tags;
}

/** Автономія під час блекауту: власник описав своїми словами. */
const TEXT_SECTIONS = new Set(["blackout"]);

/** Порядок для орендаря: спершу сама квартира, далі рахунки, світло й будинок. */
const ORDER = ["apartment", "equipment", "comfort", "utilities", "blackout", "building"];

export type DigestSection = { key: string; text: string | null; tags: Tag[] };

/** Розділи, у яких власник щось відповів; порожніх на сторінці немає. */
export function digestSections(details: Record<string, unknown>): DigestSection[] {
  return ORDER.flatMap((key) => {
    const spec = FORM_SECTIONS.find((s) => s.key === key);
    if (!spec) return [];
    const raw = TEXT_SECTIONS.has(key) ? details[key] : null;
    const text = typeof raw === "string" && raw ? raw : null;
    const tags = sectionTags(spec.fields, details);
    return text || tags.length > 0 ? [{ key, text, tags }] : [];
  });
}

export type Fact = { key: string; icon: ReactNode; text: string; tone?: "no" | "unknown" };

/** Круглі іконки з підписом: по три в ряд, `fit` — усі одним рядом. */
export function FactSet({ facts, fit }: { facts: Fact[]; fit?: boolean }) {
  return (
    <ul className={`fact-set${fit ? " fit" : ""}`}>
      {facts.map((f) => (
        <li key={f.key} className={f.tone}>
          <span className="fact-dot">{f.icon}</span>
          {f.text}
        </li>
      ))}
    </ul>
  );
}

export function ProfileDigest({ sections }: { sections: DigestSection[] }) {
  const [open, setOpen] = useState<DigestSection | null>(null);
  return (
    <>
      <Rows>
        {sections.map((s) => (
          <SectionRow key={s.key} icon={<OptionIcon field="section" option={s.key} />} label={k(`pf_section_${s.key}`)} onClick={() => setOpen(s)} />
        ))}
      </Rows>
      {open && (
        <Sheet label={k(`pf_section_${open.key}`)} onClose={() => setOpen(null)}>
          {(close) => (
            <>
              <SheetHead title={k(`pf_section_${open.key}`)} onClose={close} />
              <SectionBody section={open} />
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

function SectionBody({ section }: { section: DigestSection }) {
  const plain = section.tags.filter((x) => !x.label);
  const named = section.tags.filter((x) => x.label);
  return (
    <>
      {section.text && <p className="about open">{section.text}</p>}
      {plain.length > 0 && <FactSet facts={plain.map((x) => ({ key: x.key, icon: <OptionIcon field={x.icon[0]} option={x.icon[1]} />, text: String(x.value) }))} />}
      {named.length > 0 && (
        <dl className="facts-list">
          {named.map((x) => (
            <div key={x.key}>
              <dt>
                <OptionIcon field={x.icon[0]} option={x.icon[1]} />
                {x.label}
              </dt>
              <dd>{Array.isArray(x.value) ? x.value.map((line) => <span key={line}>{line}</span>) : x.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

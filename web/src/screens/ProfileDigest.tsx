// Анкета об'єкта коротко, як її бачать орендарі в оголошенні (SRC-CARD). Опис і правила
// проживання сторінка показує окремо, вище.
//
// Кожен розділ анкети — окремий розділ сторінки (ADR 0041), рядки без чипів (ADR 0036). Самопояснювальне (техніка, зручності, так/ні) —
// перелік з іконками у дві колонки; решта — рядок «назва … відповідь»; група чисел — один рядок.

import { t, type TextKey } from "../i18n";
import uk from "../locales/uk.json";
import { OptionIcon } from "../optionIcons";
import { FORM_SECTIONS, GROUP_TITLE, unitOf, type FieldSpec } from "../profileSpec";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

/** Число з одиницею не рветься на переносі: «3 500 ₴/міс» — цілим. */
const withUnit = (n: string, unit: string) => `${n}\u00a0${k(unit).replace("/", "/\u2060")}`;

/** Назва поля в чипі: коротка (pf_digest_<поле>), якщо є, інакше — як питання в анкеті. */
const fieldLabel = (key: string) => k(`pf_digest_${key}` in uk ? `pf_digest_${key}` : `pf_${key}`);

/** Переліки, де кожен пункт зрозумілий сам по собі — без назви поля. */
const SELF_EXPLAINING = new Set(["appliances", "comfort", "building_features", "accessibility"]);
/** Вибір, де відповідь зрозуміла без назви поля («євроремонт», «роздільні кімнати»). */
const SELF_CHOICE = new Set(["repair", "layout", "building_type"]);

type Tag = { key: string; icon?: [string, string]; label?: string; value: string | string[] };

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

function sectionTags(fields: FieldSpec[], d: Record<string, unknown>): Tag[] {
  const tags: Tag[] = [];
  const grouped = new Set<string>();
  for (const f of fields) {
    const value = d[f.key];
    if (value === null || value === undefined || grouped.has(f.key)) continue;
    // Група чисел (комуналка) — одна назва, а літо й зима — кожне своїм рядком.
    if ((f.kind === "int" || f.kind === "decimal") && f.group && GROUP_TITLE[f.group]) {
      const members = fields.filter(
        (g): g is Extract<FieldSpec, { kind: "int" | "decimal" }> =>
          (g.kind === "int" || g.kind === "decimal") && g.group === f.group && d[g.key] != null,
      );
      members.forEach((g) => grouped.add(g.key));
      const unit = unitOf(f);
      const lines = members.map((g) => {
        const text = `${g.short ? k(g.short).toLowerCase() + " " : ""}${num(g, d[g.key])}`;
        return unit ? withUnit(text, unit) : text;
      });
      tags.push({ key: f.key, label: k(`pf_digest_${f.group}`), value: lines });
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
    if (f.kind === "bool") {
      tags.push({ key: f.key, icon: ["bool", String(!!value)], value: fieldLabel(f.key) });
      continue;
    }
    const text = answerText(f, value, d);
    if (text === null) continue;
    const icon: [string, string] | undefined = f.kind === "choice" ? [f.key, String(value)] : undefined;
    tags.push({ key: f.key, icon, label: SELF_CHOICE.has(f.key) ? undefined : fieldLabel(f.key), value: text });
  }
  return tags;
}

/** Автономія під час блекауту: власник описав своїми словами; порожньо — розділу немає. */
const TEXT_SECTIONS = new Set(["blackout"]);

export function ProfileDigest({ details }: { details: Record<string, unknown> }) {
  return (
    <>
      {FORM_SECTIONS.map((s) => {
        const tags = sectionTags(s.fields, details);
        const text = TEXT_SECTIONS.has(s.key) ? details[s.key] : null;
        if (tags.length === 0 && !text) return null;
        const named = tags.filter((x) => x.label);
        const plain = tags.filter((x) => !x.label);
        return (
          <section key={s.key} className="card">
            <h2>{k(`pf_section_${s.key}`)}</h2>
            {typeof text === "string" && <p className="about open">{text}</p>}
            {plain.length > 0 && (
              <ul className="pd-list">
                {plain.map((tag) => (
                  <li key={tag.key} className={tag.icon?.[0] === "bool" && tag.icon[1] === "false" ? "no" : undefined}>
                    {tag.icon && <OptionIcon field={tag.icon[0]} option={tag.icon[1]} />}
                    <span>{tag.value}</span>
                  </li>
                ))}
              </ul>
            )}
            {named.length > 0 && (
              <dl className="facts-list">
                {named.map((tag) => (
                  <div key={tag.key}>
                    <dt>{tag.label}</dt>
                    <dd>{Array.isArray(tag.value) ? tag.value.map((line) => <span key={line}>{line}</span>) : tag.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        );
      })}
    </>
  );
}

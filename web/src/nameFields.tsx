// Прізвище, ім'я, по батькові — однакові поля на реєстрації й у профілі (ADR 0054).

import type { TextKey } from "./i18n";
import { t } from "./i18n";
import { Field } from "./ui";

export type NameForm = { last_name: string; first_name: string; middle_name: string };

const PARTS: { key: keyof NameForm; label: TextKey; auto: string }[] = [
  { key: "last_name", label: "name_last", auto: "family-name" },
  { key: "first_name", label: "name_first", auto: "given-name" },
  { key: "middle_name", label: "name_middle", auto: "additional-name" },
];

export function toNameForm(p: { last_name?: string | null; first_name?: string | null; middle_name?: string | null } | null): NameForm {
  return { last_name: p?.last_name ?? "", first_name: p?.first_name ?? "", middle_name: p?.middle_name ?? "" };
}

const WORD_RE = /^\p{L}+(?:[-'’ʼ]\p{L}+)*$/u;
const good = (raw: string) => {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length <= 38 && name.split(" ").every((w) => w.length >= 2 && WORD_RE.test(w));
};

/** Перше поле з помилкою або null. По батькові можна пропустити. Остаточно перевіряє бекенд. */
export function badNamePart(f: NameForm): keyof NameForm | null {
  if (!good(f.last_name)) return "last_name";
  if (!good(f.first_name)) return "first_name";
  return f.middle_name.trim() && !good(f.middle_name) ? "middle_name" : null;
}

export const nameError = (part: string): string | null =>
  part === "last_name" ? t("name_bad_last") : part === "first_name" ? t("name_bad_first") : part === "middle_name" ? t("name_bad_middle") : null;

export function NameFields({ value, onChange }: { value: NameForm; onChange: (patch: Partial<NameForm>) => void }) {
  return (
    <>
      {PARTS.map(({ key, label, auto }) => (
        <Field key={key} label={t(label)}>
          <input className="input" value={value[key]} maxLength={38} autoComplete={auto} onChange={(e) => onChange({ [key]: e.target.value })} />
        </Field>
      ))}
    </>
  );
}

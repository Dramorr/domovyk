import uk from "./locales/uk.json";

export type TextKey = keyof typeof uk;

export function t(key: TextKey, vars: Record<string, string> = {}): string {
  return uk[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? "");
}

const PLURAL = new Intl.PluralRules("uk");

type PluralBase = TextKey extends infer K ? (K extends `${infer B}_many` ? B : never) : never;

/** Текст із числом: ключі `<base>_one`, `_few`, `_many` («1 нова заявка», «2 нові», «5 нових»). */
export function tn(base: PluralBase, n: number): string {
  const form = PLURAL.select(n);
  return t(`${base}_${form === "one" || form === "few" ? form : "many"}` as TextKey, { n: String(n) });
}

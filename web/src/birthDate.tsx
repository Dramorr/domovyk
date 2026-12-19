// Дата народження трьома списками: день, місяць, рік. У системному календарі рік ховається
// за дрібним заголовком, і до 1990-го доводиться гортати місяцями.

import { useEffect, useState } from "react";

import { t } from "./i18n";

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString("uk-UA", { month: "long" }));
const THIS_YEAR = new Date().getFullYear();
// Молодших за 18 не відсікаємо списком: про вікову межу чесно каже помилка бекенда.
const YEARS = Array.from({ length: 90 }, (_, i) => THIS_YEAR - 14 - i);

type Parts = { y: string; m: string; d: string };

function split(iso: string): Parts {
  const [y = "", m = "", d = ""] = iso.split("-");
  return { y, m, d };
}

const daysIn = (p: Parts) => (p.m ? new Date(Number(p.y) || 2000, Number(p.m), 0).getDate() : 31);

/** `value` — ISO-дата або "" (ще не обрано повністю). */
export function BirthDateInput({ value, onChange }: { value: string; onChange: (iso: string) => void }) {
  const [parts, setParts] = useState<Parts>(() => split(value));
  useEffect(() => {
    if (value) setParts(split(value));
  }, [value]);

  function set(patch: Partial<Parts>) {
    const next = { ...parts, ...patch };
    // 31 → лютий: день, якого немає, просимо обрати знову.
    if (Number(next.d) > daysIn(next)) next.d = "";
    setParts(next);
    onChange(next.y && next.m && next.d ? `${next.y}-${next.m}-${next.d}` : "");
  }

  const two = (n: number) => String(n).padStart(2, "0");
  const year = Number(parts.y);
  const years = year && !YEARS.includes(year) ? [year, ...YEARS] : YEARS;
  return (
    <div className="birth-date" role="group" aria-label={t("prof_birth_date")}>
      <select className="input" aria-label={t("birth_day")} value={parts.d} onChange={(e) => set({ d: e.target.value })}>
        <option value="" disabled>
          {t("birth_day")}
        </option>
        {Array.from({ length: daysIn(parts) }, (_, i) => (
          <option key={i} value={two(i + 1)}>
            {i + 1}
          </option>
        ))}
      </select>
      <select className="input" aria-label={t("birth_month")} value={parts.m} onChange={(e) => set({ m: e.target.value })}>
        <option value="" disabled>
          {t("birth_month")}
        </option>
        {MONTHS.map((name, i) => (
          <option key={name} value={two(i + 1)}>
            {name}
          </option>
        ))}
      </select>
      <select className="input" aria-label={t("birth_year")} value={parts.y} onChange={(e) => set({ y: e.target.value })}>
        <option value="" disabled>
          {t("birth_year")}
        </option>
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}

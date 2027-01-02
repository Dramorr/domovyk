// «Надходження» квартири (ADR 0062): підтверджена плата за оренду по місяцях і коли квартира стояла порожня.

import { useCallback, useState } from "react";

import { api, type PropertyIncome } from "../api/client";
import { t, tn } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { FoldRow, money } from "../sections";

type Year = PropertyIncome["years"][number];
type Month = Year["months"][number];

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2000, i, 1)).toLocaleDateString("uk-UA", { timeZone: "UTC", month: "long" }).replace(/^./, (c) => c.toUpperCase()),
);

/** «здана 10 місяців, порожня 2»; порожньою не стояла — нічого. */
function emptyText(y: Year): string | null {
  if (!y.vacant) return null;
  return y.rented ? `${tn("inc_rented", y.rented)}, ${t("inc_vacant", { n: String(y.vacant) })}` : tn("inc_empty", y.vacant);
}

/** Гроші важливіші за стан: за місяць могли сплатити й після розірвання або наперед. */
const look = (m: Month): Month["state"] => (Number(m.amount) > 0 ? "rented" : m.state);

function Bars({ y, note }: { y: Year; note: string | null }) {
  const top = Math.max(...y.months.map((m) => Number(m.amount)));
  const height = (m: Month) => (Number(m.amount) > 0 ? `${(Number(m.amount) / top) * 100}%` : undefined);
  const months = y.months
    .filter((m) => look(m) !== "none")
    .map((m) => t("inc_aria_month", { month: MONTHS[m.month - 1]!, state: look(m) === "vacant" ? t("inc_aria_vacant") : money(m.amount) }));
  const label = t("inc_aria", { year: String(y.year), sum: [money(y.total), note].filter(Boolean).join(", "), months: months.join("; ") });
  return (
    // Стовпчики ростуть самі (styles.css), тож settle.ts їх не везе.
    <div className="inc-bars" role="img" aria-label={label} data-still="">
      {y.months.map((m) => (
        <span key={m.month}>
          <span className="inc-track">
            <i className={look(m)} style={{ height: height(m) }} />
          </span>
          {MONTHS[m.month - 1]!.charAt(0)}
        </span>
      ))}
    </div>
  );
}

/** Більше років у рядок на вузькому екрані не стає — тоді гортаємо по одному. */
const YEARS_ROW = 4;

/** Вибір року; `years` — від найновішого. */
function Years({ years, year, onPick }: { years: Year[]; year: Year; onPick: (year: number) => void }) {
  if (years.length > YEARS_ROW) {
    const at = years.indexOf(year);
    const step = (to: Year | undefined, label: string, icon: "back" | "chevron") => (
      <button type="button" aria-label={label} disabled={!to} onClick={() => to && onPick(to.year)}>
        <Icon name={icon} size={20} />
      </button>
    );
    return (
      <div className="inc-years many" role="group" aria-label={t("inc_years")}>
        {step(years[at + 1], t("inc_year_prev"), "back")}
        <b aria-live="polite">{year.year}</b>
        {step(years[at - 1], t("inc_year_next"), "chevron")}
      </div>
    );
  }
  return (
    <div className={`inc-years${years.length > 2 ? " many" : ""}`} role="group" aria-label={t("inc_years")}>
      {[...years].reverse().map((y) => (
        <button key={y.year} type="button" aria-pressed={y === year} onClick={() => onPick(y.year)}>
          {y.year}
        </button>
      ))}
    </div>
  );
}

/** `sure` — надходження точно є: рядок стоїть одразу, не чекаючи відповіді, і сторінка не зсувається. */
export function IncomeRow({ propertyId, sure }: { propertyId: string; sure: boolean }) {
  const { data, error } = useLiveData<PropertyIncome>(useCallback(() => api.income(propertyId), [propertyId]), null, `income:${propertyId}`);
  const [picked, setPicked] = useState<number | null>(null);
  const years = data?.years ?? [];
  if (data ? !years.length : !sure) return null;

  const paid = years.find((y) => Number(y.total) > 0);
  // Розгорнуто той рік, про який каже рядок.
  const year = years.find((y) => y.year === picked) ?? paid ?? years[0];
  const note = year ? emptyText(year) : null;

  return (
    <FoldRow icon="wallet" label={t("inc_title")} line={paid ? { text: t("inc_line", { sum: money(paid.total), year: String(paid.year) }) } : null}>
      {year ? (
        <>
          <div className="inc-head">
            <p>
              <b>{money(year.total)}</b>
              {note}
            </p>
            {years.length > 1 && <Years years={years} year={year} onPick={setPicked} />}
          </div>
          <Bars y={year} note={note} />
        </>
      ) : error ? (
        <p className="error">{error}</p>
      ) : (
        <div className="skeleton" />
      )}
    </FoldRow>
  );
}

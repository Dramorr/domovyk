// Календар оглядів (ADR 0040, 0041): п'ять тижнів сіткою й години дня. Дні й години — завжди за Києвом,
// тому працюємо з рядками «2026-12-25» і «18:00», а не з часом пристрою.

import { useState } from "react";

import type { ShowingsBoard } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";

const KYIV = { timeZone: "Europe/Kyiv" } as const;

export type CalendarHours = Pick<ShowingsBoard, "hours" | "lead_minutes" | "horizon_days">;

/** День за Києвом: «2026-12-25». */
export function dayOf(at: string | Date): string {
  return new Date(at).toLocaleDateString("sv-SE", KYIV);
}

/** Година за Києвом: «18:00». */
export function hourOf(at: string | Date): string {
  return new Date(at).toLocaleTimeString("sv-SE", { ...KYIV, hour: "2-digit", minute: "2-digit" });
}

function noon(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

function addDays(day: string, n: number): string {
  return new Date(noon(day).getTime() + n * 86_400_000).toISOString().slice(0, 10);
}

/** «пт, 25 грудня». */
export function dayText(day: string): string {
  return noon(day).toLocaleDateString("uk-UA", { timeZone: "UTC", weekday: "short", day: "numeric", month: "long" });
}

/** Заголовок шторки: «П'ятниця, 25 грудня». */
export function dayTitle(day: string): string {
  const text = noon(day).toLocaleDateString("uk-UA", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** «пт, 25 грудня, 18:00». */
export function formatSlot(startsAt: string): string {
  return `${dayText(dayOf(startsAt))}, ${hourOf(startsAt)}`;
}

/** Чи можна ще призначити огляд на цей день і годину. */
export function canPick(rules: CalendarHours, day: string, hour: string): boolean {
  const soonest = new Date(Date.now() + rules.lead_minutes * 60_000);
  const latest = new Date(Date.now() + rules.horizon_days * 86_400_000);
  const at = `${day} ${hour}`;
  return at >= `${dayOf(soonest)} ${hourOf(soonest)}` && at <= `${dayOf(latest)} ${hourOf(latest)}`;
}

const WEEKS = 5;

/** «Грудень – січень»: які місяці на сторінці календаря. */
function monthText(from: string, to: string): string {
  const name = (day: string) => noon(day).toLocaleDateString("uk-UA", { timeZone: "UTC", month: "long" });
  return name(from) === name(to) ? name(from) : `${name(from)} – ${name(to)}`;
}

const mondayOf = (day: string) => addDays(day, -((noon(day).getUTCDay() + 6) % 7));

const WEEK = ["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-06", "2024-01-07"].map((d) =>
  noon(d).toLocaleDateString("uk-UA", { timeZone: "UTC", weekday: "short" }),
);

/** `open` — є вільні години, `busy` — на день хтось записаний, `offer` — орендар чекає відповіді,
 *  `asked` — те саме очима орендаря: діяти не йому, тож без кольору «увага». */
export type DayMark = { open?: boolean; busy?: boolean; offer?: boolean; asked?: boolean };

const MARK_TEXT = { offer: "sh_day_offer", asked: "sh_day_offer", busy: "sh_day_busy", open: "sh_day_open" } as const;

/** П'ять тижнів від поточного: завжди місяць уперед, без рядків із минулим; далі — стрілками. */
export function DayGrid({ rules, marks, onPick }: { rules: CalendarHours; marks: Map<string, DayMark>; onPick: (day: string) => void }) {
  const [page, setPage] = useState(0);
  const today = dayOf(new Date());
  const last = dayOf(new Date(Date.now() + rules.horizon_days * 86_400_000));
  const from = addDays(mondayOf(today), page * WEEKS * 7);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => addDays(from, i));
  const end = days[days.length - 1];
  const lastHour = rules.hours[rules.hours.length - 1] ?? "";
  return (
    <div className="cal">
      <div className="cal-head">
        <h2 aria-live="polite">{monthText(page === 0 ? today : from, end)}</h2>
        <button type="button" className="icon-button" aria-label={t("sh_prev")} disabled={page === 0} onClick={() => setPage(page - 1)}>
          <Icon name="back" size={20} />
        </button>
        <button type="button" className="icon-button" aria-label={t("sh_next")} disabled={end >= last} onClick={() => setPage(page + 1)}>
          <Icon name="chevron" size={20} />
        </button>
      </div>
      <div className="cal-grid">
        {WEEK.map((w) => (
          <span key={w} className="cal-week" aria-hidden="true">
            {w}
          </span>
        ))}
        {days.map((day) => {
          const mark = marks.get(day) ?? {};
          const kind = mark.offer ? "offer" : mark.busy ? "busy" : mark.asked ? "asked" : mark.open ? "open" : null;
          return (
            <button
              key={day}
              type="button"
              className={`cal-day${kind ? ` ${kind}` : ""}${day === today ? " today" : ""}`}
              aria-label={[dayText(day), kind && t(MARK_TEXT[kind])].filter(Boolean).join(", ")}
              disabled={day > last || (!kind && !canPick(rules, day, lastHour))}
              onClick={() => onPick(day)}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

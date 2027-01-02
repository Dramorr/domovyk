// «Найближче» на сторінці зданої квартири (ADR 0062): дві дати — плата, показники або кінець договору.

import type { Upcoming } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon, type IconName } from "../icons";
import { dayMonth, money } from "../sections";
import { ICON as METER_ICON } from "./Meters";

type Row = { icon: IconName; what: string; note?: string | null };

const fullDate = (iso: string) => `${dayMonth(iso)} ${iso.slice(0, 4)}`;

/** «8» і «січ» — для клітинки з датою. */
function cell(iso: string): [string, string] {
  const month = new Date(iso).toLocaleDateString("uk-UA", { timeZone: "UTC", month: "short" });
  return [String(Number(iso.slice(8, 10))), month.replace(".", "")];
}

/** «Показник світла», «Показники світла й води». */
function meters(kinds: Upcoming["meter_kinds"]): string {
  const both = kinds.includes("water_cold") && kinds.includes("water_hot");
  const names = [...new Set(kinds.map((x) => t((both && x.startsWith("water") ? "up_meter_water" : `up_meter_${x}`) as TextKey)))];
  const last = names.pop() ?? "";
  return names.length || both ? t("up_meters", { what: names.length ? t("up_and", { list: names.join(", "), last }) : last }) : t("up_meter", { what: last });
}

function rowOf(x: Upcoming, endsOn: string | null | undefined): Row {
  const sum = x.amount ? money(x.amount) : "";
  switch (x.kind) {
    case "rent":
      return { icon: "wallet", what: t("up_rent", { sum }), note: t("lp_monthly") };
    case "deposit":
      return { icon: "wallet", what: t("up_deposit", { sum }) };
    case "utilities":
      return { icon: "wallet", what: t("up_utilities", { sum }) };
    case "meters":
      return {
        icon: new Set(x.meter_kinds.map((m) => METER_ICON[m])).size === 1 ? METER_ICON[x.meter_kinds[0]!] : "meter",
        what: meters(x.meter_kinds),
        note: x.now ? t(x.mine ? "up_wait_mine" : "up_wait_tenant") : x.until ? t("up_accept", { date: dayMonth(x.until) }) : null,
      };
    case "renewal":
      return { icon: "doc", what: t("up_renewal"), note: endsOn ? t("up_contract", { date: fullDate(endsOn) }) : null };
    case "lease_end":
      return { icon: "key", what: t("up_lease_end"), note: fullDate(x.on) };
  }
}

export function UpcomingDates({ items, endsOn }: { items: Upcoming[]; endsOn: string | null | undefined }) {
  return (
    <ol className="up-dates">
      {items.map((x) => {
        const { icon, what, note } = rowOf(x, endsOn);
        const [day, month] = cell(x.on);
        return (
          <li key={`${x.kind}:${x.on}:${x.meter_kinds.join()}:${x.mine}`}>
            {/* Вікно відкрите — дата залита; акцентом — лише коли показник за власником. */}
            <span className={`up-day${x.now ? (x.mine ? " now mine" : " now") : ""}`}>
              <b>{day}</b>
              {month}
            </span>
            <span className="up-what">
              <b>{what}</b>
              {note}
            </span>
            <Icon name={icon} size={20} />
          </li>
        );
      })}
    </ol>
  );
}

// Рядки-розділи й смуга (ADR 0036): з них складаються головна, об'єкт і оренда.
// Рядок каже стан розділу; кружок — є нове або розділ щойно з'явився; смуга — лише там, де є строк.

import { useState, type ReactElement, type ReactNode } from "react";

import type { Charge, NowOut, Property, PropertyOverview } from "./api/client";
import { t, tn } from "./i18n";
import { Icon, type IconName } from "./icons";
import { formatDate } from "./ui";
import { Unfold } from "./unfold";

/** quiet — довідка, strong — є нове, action — чекає дії людини, good — усе гаразд, bad — критичне. */
export type Tone = "quiet" | "strong" | "action" | "good" | "bad";

export type Line = { text: string; tone?: Tone };

/**
 * Розділ одним рядком: іконка й назва. Підпис (`line`) — лише коли треба діяти, щось не так
 * або є подія (строк, огляд, пошук); «усе гаразд» і пояснення не пишемо. `mark`: число — скільки нового, true — просто крапка.
 */
export function SectionRow({
  icon,
  label,
  line,
  mark,
  call,
  onClick,
}: {
  icon: IconName | ReactElement;
  label: string;
  line?: Line | null;
  mark?: number | boolean;
  /** Чекає відповіді людини («3 нові заявки»): рядок залито кольором смуги на всю ширину екрана. */
  call?: string | null;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`sec-row${call ? " call" : ""}`} onClick={onClick}>
      {typeof icon === "string" ? <Icon name={icon} size={22} /> : icon}
      <span className="sec-body">
        <span className="sec-label">{label}</span>
        {line && <span className={`sec-line tone-${line.tone ?? "quiet"}`}>{line.text}</span>}
      </span>
      {call && <span className="sec-call">{call}</span>}
      {typeof mark === "number" && mark > 0 ? (
        <span className="sec-count" aria-label={t("sec_new_n", { n: String(mark) })}>
          {mark > 99 ? "99+" : mark}
        </span>
      ) : (
        mark === true && <span className="sec-dot" role="img" aria-label={t("sec_new")} />
      )}
      <span className="sec-chevron">
        <Icon name="chevron" size={18} />
      </span>
    </button>
  );
}

/** Розділ, що розгортається на місці: той самий рядок, стрілка вниз. */
export function FoldRow({ icon, label, line, startOpen = false, children }: { icon: IconName; label: string; line?: Line | null; startOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <div className={`sec-fold${open ? " open" : ""}`}>
      <button type="button" className="sec-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={icon} size={22} />
        <span className="sec-body">
          <span className="sec-label">{label}</span>
          {line && <span className={`sec-line tone-${line.tone ?? "quiet"}`}>{line.text}</span>}
        </span>
        <span className="sec-chevron">
          <Icon name="chevron" size={18} />
        </span>
      </button>
      <Unfold open={open} className="sec-fold-body">
        {children}
      </Unfold>
    </div>
  );
}

/** Кільце прогресу на місці іконки: наскільки заповнено. Відсоток словами каже рядок поруч. */
export function Ring({ percent }: { percent: number }) {
  return (
    <svg className="ring" width={22} height={22} viewBox="0 0 22 22" aria-hidden="true">
      <circle className="ring-track" cx={11} cy={11} r={9} />
      {percent > 0 && (
        <circle className="ring-fill" cx={11} cy={11} r={9} pathLength={100} strokeDasharray={`${Math.min(percent, 100)} 100`} />
      )}
    </svg>
  );
}

/** Стан сторінки під заголовком: кольорова крапка, слово й пояснення. Замість картки з чипом. */
export function StateLine({ text, tone = "quiet", children }: { text: string; tone?: Tone; children?: ReactNode }) {
  return (
    <div className={`state-line tone-${tone}`}>
      <b>{text}</b>
      {children && <p>{children}</p>}
    </div>
  );
}

/** Смуга оплати на всю ширину екрана: строк дрібно, сума великим. */
export function Strip({
  title,
  sub,
  bad = false,
  button,
}: {
  title: string;
  sub: string;
  bad?: boolean;
  /** Немає кнопки — дії від людини зараз не треба (оплата на підтвердженні). */
  button?: { label: string; onClick: () => void };
}) {
  return (
    <section className={`strip${bad ? " bad" : ""}${button ? "" : " calm"}`}>
      <div>
        <h2>{title}</h2>
        <p>{sub}</p>
      </div>
      {button && (
        <button type="button" className="button" onClick={button.onClick}>
          {button.label}
        </button>
      )}
    </section>
  );
}

// ------------------------------------------------------------ що вже бачили

const SEEN_KEY = "domovyk.sections.seen";
const SEEN_MAX = 200;

function readSeen(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Розділ з'явився чи змінився (`version`) після того, як його відкривали на цьому пристрої. */
export function isFresh(section: string, version: string): boolean {
  return readSeen()[section] !== version;
}

/** Розділ відкрили — кружок зникає до наступної зміни. */
export function markSeen(section: string, version: string): void {
  try {
    const rest = Object.entries(readSeen()).filter(([key]) => key !== section);
    const entries = [...rest, [section, version] as const].slice(-SEEN_MAX);
    localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Немає сховища — кружок просто лишиться.
  }
}

// ------------------------------------------------------------ тексти стану

export function money(v: string | number): string {
  return `${Number(v).toLocaleString("uk-UA", { maximumFractionDigits: 2 })} ₴`;
}

/** «5 січня» — для строків у межах кількох місяців. */
export function dayMonth(iso: string): string {
  return new Date(iso).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv", day: "numeric", month: "long" });
}

const STRIP_TITLE = { rent: "strip_rent", utilities: "strip_utilities", deposit: "strip_deposit", other: "strip_rent" } as const;

/** Назва смуги оплати: «Оплата до 5 січня», «Прострочено з 5 січня». */
export function chargeTitle(c: Pick<Charge, "kind" | "status" | "due_date">): string {
  return t(c.status === "overdue" ? "strip_overdue" : STRIP_TITLE[c.kind], { date: dayMonth(c.due_date) });
}

type Life = NonNullable<PropertyOverview["life"]>;
type Payer = "landlord" | "tenant";

export function paymentsLine(life: Life | null | undefined, who: Payer): Line | null {
  if (!life) return null;
  if (life.to_confirm) return who === "tenant" ? { text: t("row_pay_reported") } : { text: t("row_pay_confirm"), tone: "strong" };
  const next = life.next_charge;
  if (next?.status === "overdue") return { text: t("row_pay_overdue", { date: dayMonth(next.due_date) }), tone: "bad" };
  // В орендаря найближча сума вже у смузі — рядок її не повторює.
  if (next && who === "landlord") return { text: t("row_pay_next", { sum: money(next.remaining), date: dayMonth(next.due_date) }) };
  return null;
}

export function metersLine(life: Life | null | undefined): Line | null {
  return life?.meters && life.meters_due ? { text: t("row_mt_due"), tone: "strong" } : null;
}

const OWNERSHIP: Record<Property["ownership_status"], Line | null> = {
  verified: null,
  pending: { text: t("own_pending_title") },
  unverified: { text: t("row_own_unverified"), tone: "action" },
  rejected: { text: t("home_st_rejected"), tone: "bad" },
};

export function ownershipLine(status: Property["ownership_status"]): Line | null {
  return OWNERSHIP[status];
}

/** Рядок стану об'єкта на головній власника: найважливіше одне. */
export function propertyLine(ov: PropertyOverview): Line {
  const code: NowOut["code"] = ov.now.code;
  const until = ov.ends_on ? formatDate(ov.ends_on) : "";
  if (ov.stage === "signing") {
    if (ov.new_applications > 0 && ov.now.tone !== "action") return { text: tn("apps_new", ov.new_applications), tone: "action" };
    return ov.now.tone === "action" ? { text: t("home_st_signing_action"), tone: "action" } : { text: t("home_st_signing") };
  }
  switch (code) {
    case "new_applications":
      return { text: tn("apps_new", ov.new_applications), tone: "action" };
    case "deals_waiting":
      return { text: t("home_st_deals"), tone: "action" };
    case "confirm_payment":
      return { text: t("home_st_confirm_payment"), tone: "action" };
    case "rent_overdue":
      return { text: t("home_st_overdue"), tone: "bad" };
    case "listing_blocked":
      return { text: t("home_st_blocked"), tone: "bad" };
    case "verify_ownership":
      return { text: t("home_st_verify"), tone: "action" };
    case "ownership_rejected":
      return { text: t("home_st_rejected"), tone: "bad" };
    case "ownership_pending":
      return { text: t("home_st_pending") };
    case "fill_profile":
      return { text: t("home_st_profile"), tone: "action" };
    case "publish_listing":
      return { text: t("home_st_publish"), tone: "action" };
    case "listing_paused":
      return { text: t("home_st_paused") };
    case "wait_applications":
      return { text: t("home_st_listed") };
    default:
      return { text: t(ov.stage === "ending" ? "home_st_ending" : "home_st_rented", { date: until }) };
  }
}

/** Список рядків без карток. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className="sec-rows">{children}</div>;
}

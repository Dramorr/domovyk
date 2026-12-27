// Аркуш «Умови» (ADR 0045): рядки бланка, згин «Усі умови» і правки на місці. Правити — тапнути
// підкреслене значення: варіант обводять, суму змінюють ± або вписують. Стара умова закреслена, нова поруч.

import { useEffect, useState, type ReactNode } from "react";

import type { ApplicationCard, Lease, LeaseTerms } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { MoneyInput } from "../money";
import { isFresh, markSeen, money } from "../sections";
import { formatDate } from "../ui";
import { Big, Row, Sides, Value, type Cell, type Side } from "./Paper";

const k = (key: string) => t(key as TextKey);

export type Terms = Omit<NonNullable<ApplicationCard["deal"]>["now"], "months" | "deposit_amount"> & { deposit_amount?: number | null };
/** Правки: те саме, що приймає сервер. Дату завершення рахуємо з місяців. */
export type Draft = Omit<Terms, "end_date"> & { months: number };

const RENT_STEP = 500;
const MONTHS_MAX = 35;
const DUE_DAY_MAX = 28;

/** «з 05.01.2027 до 04.12.2027». */
export function periodText(from: string, to: string): string {
  return t("dp_period", { from: formatDate(from), to: formatDate(to) });
}

/** Останній день оренди на N місяців — як на сервері: 01.12.2026 + 11 міс → 31.10.2027. */
export function endDate(start: string, months: number): string {
  const [y = 0, m = 1, d = 1] = start.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last) - 1)).toISOString().slice(0, 10);
}

export function toDraft(x: Terms & { months: number }): Draft {
  return {
    start_date: x.start_date,
    months: x.months,
    rent_amount: x.rent_amount,
    rent_due_day: x.rent_due_day,
    deposit_amount: x.deposit_amount || null,
    terms: x.terms,
  };
}

export function leaseDraft(l: Lease): Draft {
  return toDraft({ ...l, months: l.months_total });
}

/** Чи є що надсилати: щось змінено, і заповнено все потрібне. */
export function canSend(draft: Draft, ...same: Draft[]): boolean {
  const text = JSON.stringify(draft);
  return !!draft.start_date && draft.rent_amount > 0 && same.every((x) => JSON.stringify(x) !== text);
}

function asTerms(d: Draft): Terms {
  return { ...d, end_date: d.start_date ? endDate(d.start_date, d.months) : "" };
}

// ------------------------------------------------------------ рядки умов

type Option = { on: boolean; label: string; pick: Partial<LeaseTerms> };
type TermRow = { key: string; label: string; text: (x: LeaseTerms) => string; options: (x: LeaseTerms) => Option[] };

function choice<K extends keyof LeaseTerms>(key: K, label: string, values: readonly LeaseTerms[K][], text: (v: LeaseTerms[K]) => string, read = (x: LeaseTerms) => x[key]): TermRow {
  return {
    key,
    label,
    text: (x) => text(read(x)),
    options: (x) => values.map((v) => ({ on: read(x) === v, label: text(v), pick: { [key]: v } as Partial<LeaseTerms> })),
  };
}

const notice = (n: string) => t("ls_notice_in", { n });
const TERMS = {
  utilities: choice("utilities_payer", t("ls_utilities"), ["tenant_direct", "landlord", "included"], (v) => k(`tm_util_${v}`)),
  minor: choice("minor_repairs", t("ls_minor"), ["tenant", "landlord"], (v) => k(`ls_side_${v}`)),
  // Стара оренда не знає, кого саме можна (ADR 0033).
  pets: choice("pets", t("pf_pets"), ["no", "cats", "small_dogs", "any"], (v) => k(`tm_pets_${v}`), (x) => x.pets ?? (x.pets_allowed ? "any" : "no")),
  registration: choice("residence_registration", t("tm_registration"), [true, false], (v) => t(v ? "tm_yes" : "tm_no")),
  visits: choice("visits_notice_hours", t("ls_visits_short"), [12, 24, 48], (n) => notice(t("ls_hours_n", { n: String(n) }))),
  early: choice("early_termination_notice_days", t("ls_early_short"), [14, 30, 60], (n) => notice(t("ls_days_n", { n: String(n) }))),
};

const RING = (
  <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
    <path pathLength="1" d="M58 3C28 0 3 7 3 20s24 18 50 17 45-7 44-19S70 1 38 5" />
  </svg>
);

/** −/+ навколо значення або поля. */
function Steps({ less, more, children }: { less?: () => void; more?: () => void; children: ReactNode }) {
  return (
    <span className="deal-steps">
      <button type="button" aria-label={t("tm_less")} disabled={!less} onClick={less}>
        <Icon name="minus" size={20} />
      </button>
      {children}
      <button type="button" aria-label={t("tm_more")} disabled={!more} onClick={more}>
        <Icon name="plus" size={20} />
      </button>
    </span>
  );
}

function Sum({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <Steps less={value > 0 ? () => onChange(Math.max(0, value - RENT_STEP)) : undefined} more={() => onChange(value + RENT_STEP)}>
      <MoneyInput className="deal-input" aria-label={label} value={value ? String(value) : ""} placeholder="0" onChange={(v) => onChange(Number(v) || 0)} />
    </Steps>
  );
}

export type Editing = { draft: Draft; set: (patch: Partial<Draft>) => void };

export function TermsPage({
  now,
  next,
  news,
  pay,
  landlord,
  sides,
  cells,
  busy,
  edit,
  notes = [],
  onInviteCo,
}: {
  now: Terms;
  /** Змінені умови: нове видно поруч зі старим. */
  next?: Terms | null;
  /** Змінила інша сторона: під цим ключем пам'ятаємо, чи згорнуті зміни вже переглянуто. */
  news?: string | null;
  /** Куди платити, словами. */
  pay: string | null;
  /** Хто здає — орендареві: у власника на аркуші людина в шапці. */
  landlord?: string;
  sides: Side[];
  cells?: Cell[];
  busy?: boolean;
  /** Правимо просто на аркуші. */
  edit?: Editing | null;
  /** Рядки під умовами: співмешканці, неприйняті запрошення. */
  notes?: string[];
  onInviteCo?: () => void;
}) {
  const [field, setField] = useState<string | null>(null);
  const editing = !!edit;
  useEffect(() => setField(null), [editing]);
  const shown = edit ? asTerms(edit.draft) : (next ?? now);
  const [open, setOpen] = useState(false);
  // Що змінилось під згином: згорнуто — на «Усі умови» бульбашка, доки не розгорнуть.
  const changed = Object.values(TERMS)
    .filter((r) => r.text(now.terms) !== r.text(shown.terms))
    .map((r) => `${r.key}=${r.text(shown.terms)}`);
  const version = changed.join(";");
  const fresh = !!news && !open && changed.length > 0 && isFresh(news, version);
  useEffect(() => {
    if (news && open && version) markSeen(news, version);
  }, [news, open, version]);

  const deposit = (x: Terms) => (x.deposit_amount ? money(x.deposit_amount) : t("dp_no_deposit"));
  const due = (x: Terms) => t("lf_due_value", { day: String(x.rent_due_day) });
  const period = (x: Terms) => periodText(x.start_date, x.end_date);
  const value = (text: (x: Terms) => string) => <Value now={text(now)} next={text(shown)} />;

  /** Рядок, який можна правити: тап відкриває поле під ним. */
  const line = (key: string, label: string | undefined, text: ReactNode, control: (e: Editing) => ReactNode) =>
    edit ? (
      <div key={key} className="deal-edit">
        <button type="button" aria-expanded={field === key} onClick={() => setField(field === key ? null : key)}>
          <Row label={label}>{text}</Row>
        </button>
        {field === key && <div className="deal-control">{control(edit)}</div>}
      </div>
    ) : (
      <Row key={key} label={label}>
        {text}
      </Row>
    );
  const locked = (label: string, text: string) => (
    <div className={edit ? "deal-locked" : undefined}>
      <Row label={label}>{text}</Row>
    </div>
  );
  const term = (r: TermRow) =>
    line(r.key, r.label, <Value now={r.text(now.terms)} next={r.text(shown.terms)} />, ({ draft, set }) => (
      <div className="deal-options" role="radiogroup" aria-label={r.label}>
        {r.options(draft.terms).map((o) => (
          <button key={o.label} type="button" role="radio" aria-checked={o.on} onClick={() => set({ terms: { ...draft.terms, ...o.pick } })}>
            {o.label}
            {o.on && RING}
          </button>
        ))}
      </div>
    ));

  const price = <Big small={t("dp_per_month")}>{value((x) => money(x.rent_amount))}</Big>;
  return (
    <>
      {edit ? (
        <div className="deal-edit">
          <button type="button" aria-expanded={field === "rent"} onClick={() => setField(field === "rent" ? null : "rent")}>
            {price}
          </button>
          {field === "rent" && (
            <div className="deal-control">
              <Sum label={t("ls_rent_monthly")} value={edit.draft.rent_amount} onChange={(n) => edit.set({ rent_amount: n })} />
            </div>
          )}
        </div>
      ) : (
        price
      )}
      <div className="deal-rows">
        {line("dates", undefined, value(period), ({ draft, set }) => (
          <>
            <input className="deal-input date" type="date" aria-label={t("ls_start")} value={draft.start_date} onChange={(e) => set({ start_date: e.target.value })} />
            <Steps
              less={draft.months > 1 ? () => set({ months: draft.months - 1 }) : undefined}
              more={draft.months < MONTHS_MAX ? () => set({ months: draft.months + 1 }) : undefined}
            >
              <output>{t("tm_months", { n: String(draft.months) })}</output>
            </Steps>
          </>
        ))}
        {line("due", t("lf_due"), value(due), ({ draft, set }) => (
          <Steps
            less={draft.rent_due_day > 1 ? () => set({ rent_due_day: draft.rent_due_day - 1 }) : undefined}
            more={draft.rent_due_day < DUE_DAY_MAX ? () => set({ rent_due_day: draft.rent_due_day + 1 }) : undefined}
          >
            <output>{t("lf_due_value", { day: String(draft.rent_due_day) })}</output>
          </Steps>
        ))}
        {line("deposit", t("lf_deposit"), value(deposit), ({ draft, set }) => (
          <Sum label={t("lf_deposit")} value={draft.deposit_amount ?? 0} onChange={(n) => set({ deposit_amount: n || null })} />
        ))}
        {landlord && locked(t("dp_landlord"), landlord)}
      </div>

      {!edit && (
        <button type="button" className="deal-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{t(open ? "tm_fold" : "tm_all")}</span>
          {fresh && <u aria-label={t("sec_new_n", { n: String(changed.length) })}>{changed.length}</u>}
          <Icon name="chevron" size={18} />
        </button>
      )}
      {(open || edit) && (
        <div className="deal-more">
          <h3>{t("tm_home")}</h3>
          {term(TERMS.utilities)}
          {term(TERMS.minor)}
          {/* Капітальний ремонт — завжди власник, піднайм — лише з його згоди (ADR 0028). */}
          {locked(t("tm_major"), t("ls_side_landlord"))}
          <h3>{t("tm_living")}</h3>
          {term(TERMS.pets)}
          {term(TERMS.registration)}
          {term(TERMS.visits)}
          <h3>{t("tm_leaving")}</h3>
          {term(TERMS.early)}
          {locked(t("tm_sublet"), t("tm_sublet_value"))}
          {pay && locked(t("lf_pay"), pay)}
          {notes.map((x) => (
            <p key={x} className="deal-note">
              {x}
            </p>
          ))}
          {onInviteCo && !edit && (
            <button type="button" className="link with-icon" onClick={onInviteCo}>
              <Icon name="plus" size={18} />
              {t("ls_invite_co")}
            </button>
          )}
        </div>
      )}
      <Sides sides={sides} cells={edit ? [] : cells} busy={busy} />
    </>
  );
}

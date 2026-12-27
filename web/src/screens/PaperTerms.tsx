// Аркуш «Умови» (ADR 0045, 0050): рядки бланка, згин «Усі умови» і правки на місці. Підкреслене значення
// саме й є полем: суму вписують у ньому, решту обирають у списку телефона. Стара умова — закреслена над новою.

import { useEffect, useState, type ReactNode } from "react";

import type { ApplicationCard, Lease, LeaseTerms } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { formatMoneyInput, MoneyInput } from "../money";
import { isFresh, markSeen, money } from "../sections";
import { useUnfold } from "../stackHeight";
import { formatDate } from "../ui";
import { Big, Row, Sides, Value, type Cell, type Side } from "./Paper";

const k = (key: string) => t(key as TextKey);

export type Terms = Omit<NonNullable<ApplicationCard["deal"]>["now"], "months" | "deposit_amount"> & { deposit_amount?: number | null };
/** Правки: те саме, що приймає сервер. Дату завершення рахуємо з місяців. */
export type Draft = Omit<Terms, "end_date"> & { months: number };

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

/** Значення, що саме є полем: змінили — старе лишається над ним. */
function Live({ was, now, children }: { was: string; now: string; children: ReactNode }) {
  const changed = was !== now;
  return (
    <span className={`deal-live${changed ? " deal-was" : ""}`}>
      {changed && <s>{was}</s>}
      <span className="deal-set">{children}</span>
    </span>
  );
}

/** Прозорий список телефона поверх значення: видно лише саме значення. */
function Pick({ name, text, value, options, onPick }: { name: string; text: string; value: number; options: { value: number; label: string }[]; onPick: (value: number) => void }) {
  return (
    <span className="deal-pick">
      {text}
      <select aria-label={name} value={value} onChange={(e) => onPick(Number(e.target.value))}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}

function DatePick({ name, value, onPick }: { name: string; value: string; onPick: (value: string) => void }) {
  return (
    <span className="deal-pick">
      {formatDate(value)}
      <input
        type="date"
        aria-label={name}
        value={value}
        // На комп'ютері календар відкриває лише значок, а його не видно.
        onClick={(e) => {
          try {
            e.currentTarget.showPicker();
          } catch {
            // Не вміє — дату впишуть з клавіатури.
          }
        }}
        onChange={(e) => e.target.value && onPick(e.target.value)}
      />
    </span>
  );
}

/** Сума вписується там, де стоїть; порожня показує `empty`. */
function Sum({ name, value, empty = "0", onChange }: { name: string; value: number; empty?: string; onChange: (n: number) => void }) {
  const text = value ? formatMoneyInput(String(value)) : empty;
  return (
    <>
      <MoneyInput
        className="deal-num"
        style={{ width: `${text.length}ch` }}
        aria-label={name}
        value={value ? String(value) : ""}
        placeholder={empty}
        onFocus={(e) => e.target.select()}
        onChange={(v) => onChange(Number(v) || 0)}
      />
      {(!!value || empty === "0") && "\u00a0₴"}
    </>
  );
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

export type Editing = { draft: Draft; set: (patch: Partial<Draft>) => void };

export function TermsPage({
  now,
  next,
  news,
  pay,
  people,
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
  /** Перші рядки: власник і орендар. */
  people: ReactNode;
  sides: Side[];
  cells?: Cell[];
  busy?: boolean;
  /** Правимо просто на аркуші. */
  edit?: Editing | null;
  /** Рядки під умовами: співмешканці, неприйняті запрошення. */
  notes?: string[];
  onInviteCo?: () => void;
}) {
  const shown = edit ? asTerms(edit.draft) : (next ?? now);
  const [open, setOpen] = useState(false);
  const unfolded = open || !!edit;
  const more = useUnfold(unfolded);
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

  /** Рядок умови; правимо — на місці значення його поле. */
  const line = (label: string | undefined, text: (x: Terms) => string, field: (e: Editing) => ReactNode, key?: string) => (
    <Row key={key} label={label} edit={!!edit}>
      {edit ? (
        <Live was={text(now)} now={text(shown)}>
          {field(edit)}
        </Live>
      ) : (
        value(text)
      )}
    </Row>
  );
  const locked = (label: string, text: string) => (
    <div className={edit ? "deal-locked" : undefined}>
      <Row label={label}>{text}</Row>
    </div>
  );
  const term = (r: TermRow) =>
    line(
      r.label,
      (x) => r.text(x.terms),
      ({ draft, set }) => {
        const options = r.options(draft.terms);
        return (
          <Pick
            name={r.label}
            text={r.text(draft.terms)}
            value={options.findIndex((o) => o.on)}
            options={options.map((o, i) => ({ value: i, label: o.label }))}
            onPick={(i) => set({ terms: { ...draft.terms, ...options[i]?.pick } })}
          />
        );
      },
      r.key,
    );

  const rent = (x: Terms) => money(x.rent_amount);
  const [from, to] = t("dp_period", { from: "|", to: "|" }).split("|");
  return (
    <>
      {edit ? (
        <label className="deal-price edit">
          <Live was={rent(now)} now={rent(shown)}>
            <Sum name={t("ls_rent_monthly")} value={edit.draft.rent_amount} onChange={(n) => edit.set({ rent_amount: n })} />
          </Live>{" "}
          <small>{t("dp_per_month")}</small>
        </label>
      ) : (
        <Big small={t("dp_per_month")}>{value(rent)}</Big>
      )}
      <div className="deal-rows">
        {people}
        {line(undefined, period, ({ draft, set }) => (
          <>
            {from}
            <DatePick name={t("ls_start")} value={draft.start_date} onPick={(start_date) => set({ start_date })} />
            {to}
            <Pick
              name={t("dp_until")}
              text={formatDate(endDate(draft.start_date, draft.months))}
              value={draft.months}
              options={range(MONTHS_MAX).map((n) => ({ value: n, label: `${formatDate(endDate(draft.start_date, n))} · ${t("tm_months", { n: String(n) })}` }))}
              onPick={(months) => set({ months })}
            />
          </>
        ))}
        {line(t("lf_due"), due, ({ draft, set }) => (
          <Pick
            name={t("lf_due")}
            text={due(shown)}
            value={draft.rent_due_day}
            options={range(DUE_DAY_MAX).map((n) => ({ value: n, label: t("lf_due_value", { day: String(n) }) }))}
            onPick={(rent_due_day) => set({ rent_due_day })}
          />
        ))}
        {line(t("lf_deposit"), deposit, ({ draft, set }) => (
          <Sum name={t("lf_deposit")} empty={t("dp_no_deposit")} value={draft.deposit_amount ?? 0} onChange={(n) => set({ deposit_amount: n || null })} />
        ))}
      </div>

      {!edit && (
        <button type="button" className="deal-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{t(open ? "tm_fold" : "tm_all")}</span>
          {fresh && <u aria-label={t("sec_new_n", { n: String(changed.length) })}>{changed.length}</u>}
          <Icon name="chevron" size={18} />
        </button>
      )}
      {/* Згорнуте лишається на аркуші, лише без висоти: так він плавно росте вниз і так само складається.
          Зовнішній div ховає стіс, коли аркуш лягає під інший (.path-sheet > *). */}
      <div>
        <div ref={more} className={`deal-more${unfolded ? " open" : ""}`}>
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
      </div>
      <Sides sides={sides} cells={edit ? [] : cells} busy={busy} />
    </>
  );
}

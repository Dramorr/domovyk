// Умови оренди: спільне для форми оренди (Leases.tsx) й сторінки умов квартири (RentTerms.tsx) —
// поля, спосіб оплати, правила рядками зі шторками.

import { useState, type ReactNode } from "react";

import type { Lease, LeaseTerms, PayMethod, Property, RentOffer, RentOfferIn } from "../api/client";
import { Option } from "../choice";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { MoneyInput } from "../money";
import { OptionIcon } from "../optionIcons";
import { RULE_FIELDS } from "../profileSpec";
import { errorCode, errorField, errorText, Field, formatDate, Sheet, SheetHead } from "../ui";
import { maskTyped, PayMethodRows, PaySheet, type DetailMethod, type Method } from "./PayMethods";
import { EditSheet, summary, type Values } from "./ProfileQuestions";

const k = (key: string) => t(key as TextKey);

export function money(n: number): string {
  return n.toLocaleString("uk-UA");
}

// Банку monobank більше не пропонуємо; у старих орендах вона лишається, доки умови не змінять.
export const METHODS: Method[] = ["card", "iban", "fop", "cash"];

export type Form = {
  unitId: string | null;
  start: string;
  months: number;
  /** Умови квартири: мінімальний строк; null — «не визначено» (ADR 0028). */
  minMonths: number | null;
  rent: string;
  /** null — день початку оренди (до 28-го): гроші в день підписання. */
  dueDay: number | null;
  deposit: string;
  /** Депозит правили руками — більше не копіюємо в нього вартість. */
  depositTouched: boolean;
  methods: Method[];
  card: string;
  iban: string;
  fop: string;
  recipient: string;
  terms: LeaseTerms;
  /** Правила квартири, яких немає в договорі (ADR 0033): діти, максимум людей. */
  rules: Values;
};

export const DEFAULT_TERMS: LeaseTerms = {
  visits_notice_hours: 24,
  minor_repairs: "tenant",
  pets_allowed: false,
  utilities_payer: "tenant_direct",
  residence_registration: false,
  early_termination_notice_days: 30,
};

export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** День оплати за замовчуванням — день початку оренди, не пізніше 28-го (як на сервері). */
export function startDay(start: string): number {
  const day = Number(start.slice(8, 10));
  return day ? Math.min(day, 28) : 1;
}

export function blankForm(start: string, rent = ""): Form {
  return {
    unitId: null,
    start,
    months: 6,
    minMonths: 1,
    rent,
    dueDay: null,
    deposit: rent,
    depositTouched: false,
    methods: [],
    card: "",
    iban: "",
    fop: "",
    recipient: "",
    terms: DEFAULT_TERMS,
    rules: {},
  };
}

function payMethods(pay: { method: PayMethod; methods?: PayMethod[] }): Method[] {
  const all = pay.methods && pay.methods.length ? pay.methods : [pay.method];
  return METHODS.filter((m) => all.includes(m));
}

/** Умови, які погоджують у заявці (ADR 0043). */
export function fromDeal(d: Pick<Lease, "start_date" | "rent_amount" | "rent_due_day" | "terms"> & { months: number; deposit_amount?: number | null }): Form {
  return {
    ...blankForm(d.start_date, String(d.rent_amount)),
    months: d.months,
    dueDay: d.rent_due_day,
    deposit: d.deposit_amount ? String(d.deposit_amount) : "",
    depositTouched: true,
    terms: { ...DEFAULT_TERMS, ...d.terms },
  };
}

export function fromLease(l: Lease): Form {
  return { ...fromDeal({ ...l, months: l.months_total }), methods: payMethods(l.pay) };
}

/** Умови квартири (ADR 0027, 0028) у форму. Реквізити не повертаються (лише маски) —
 *  порожні поля означають «лишити збережені». */
export function fromOffer(o: RentOffer, start: string): Form {
  return {
    ...blankForm(start, String(o.rent_amount)),
    minMonths: o.min_months ?? null,
    months: Math.max(o.min_months ?? 0, 6),
    deposit: o.deposit_amount ? String(o.deposit_amount) : "",
    depositTouched: true,
    methods: payMethods(o.pay),
    terms: { ...DEFAULT_TERMS, ...o.terms },
  };
}

export function monthsInput(raw: string): number | null {
  const n = Number(raw.replace(/\D/g, ""));
  return n ? Math.min(35, n) : null;
}

/** Правила з анкети об'єкта: старі умови не знають, кого саме можна (ADR 0033). */
export function withPropertyRules(form: Form, property: Property | undefined, saved: boolean): Form {
  const d = property?.details;
  if (!d) return form;
  const rules: Values = { children: d.children ?? null, max_occupants: d.max_occupants ?? null };
  if (form.terms.pets) return { ...form, rules };
  const registration = saved ? form.terms.residence_registration : d.residence_registration === true;
  return { ...form, rules, terms: { ...form.terms, pets: d.pets ?? null, residence_registration: registration } };
}

/** Умови квартири формою. «Вільна з» — типово сьогодні: минула чи порожня дата означає «вже вільна». */
export function offerForm(offer: RentOffer | null, property: Property, today: string): Form {
  const from = offer?.available_from && offer.available_from > today ? offer.available_from : today;
  return withPropertyRules(offer ? fromOffer(offer, from) : blankForm(from), property, !!offer);
}

export function payDetails(f: Form) {
  if (!f.methods.some((m) => m !== "cash")) return null;
  return { card: f.card || null, iban: f.iban || null, fop_iban: f.fop || null, recipient_name: f.recipient || null };
}

export function offerBody(f: Form, today: string): RentOfferIn {
  return {
    min_months: f.minMonths,
    rent_amount: Number(f.rent) || 0,
    deposit_amount: Number(f.deposit) || null,
    available_from: f.start && f.start > today ? f.start : null,
    pay_methods: f.methods,
    pay_details: payDetails(f),
    terms: f.terms,
    ...(f.rules as Pick<RentOfferIn, "children" | "max_occupants">),
  };
}

type Patch = (patch: Partial<Form>) => void;

/** Строк умов квартири: мінімальний строк і «вільна з» замість дат оренди. */
export function OfferTermFields({ f, set, today }: { f: Form; set: Patch; today: string }) {
  return (
    <>
      <Field label={t("ro_min_months")}>
        <input
          className="input"
          inputMode="numeric"
          placeholder={t("ro_min_none")}
          value={f.minMonths == null ? "" : String(f.minMonths)}
          onChange={(e) => set({ minMonths: monthsInput(e.target.value) })}
        />
      </Field>
      <Field label={t("lst_from")}>
        <input className="input" type="date" min={today} value={f.start} onChange={(e) => set({ start: e.target.value || today })} />
      </Field>
    </>
  );
}

export function offerTermText(f: Form, today: string): string {
  return t("ro_summary_term", {
    n: f.minMonths == null ? t("ro_min_none") : t("ro_min_from", { n: String(f.minMonths) }),
    from: f.start > today ? t("ro_from", { date: formatDate(f.start) }) : t("ro_free_now").toLowerCase(),
  });
}

export function PriceFields({ f, set }: { f: Form; set: Patch }) {
  return (
    <>
      <Field label={t("ls_rent_monthly")}>
        <MoneyInput
          value={f.rent}
          placeholder="15 000"
          onChange={(v) => set(f.depositTouched ? { rent: v } : { rent: v, deposit: v })}
        />
      </Field>
      <Field label={t("ls_deposit")}>
        <MoneyInput value={f.deposit} placeholder={t("ro_no_deposit")} onChange={(v) => set({ deposit: v, depositTouched: true })} />
      </Field>
    </>
  );
}

export function priceText(f: Form): string[] {
  const deposit = Number(f.deposit) || 0;
  return [
    t("ls_rent_month", { rent: money(Number(f.rent) || 0) }),
    deposit ? t("ro_deposit", { sum: money(deposit) }) : t("ro_no_deposit"),
  ];
}

/** Способи оплати: рядки, шторка реквізитів (`sheet` — поза слайдером і поза іншою шторкою) і чи все заповнено. */
export function usePay(f: Form, stored: Lease["pay"] | null, set: Patch) {
  /** Спосіб, чию шторку реквізитів відкрито. */
  const [open, setOpen] = useState<DetailMethod | null>(null);
  // Що вже збережено (лише маски): порожні поля реквізитів — «лишити як є».
  const storedMask = (m: Method) => stored?.masks?.[m] ?? (stored?.method === m ? stored.masked : null) ?? null;
  const mask = (m: DetailMethod) => maskTyped(m, f[m]) ?? storedMask(m);
  const nonCash = f.methods.some((m) => m !== "cash");
  // Сервер вимагає реквізити кожного обраного способу — нові або вже збережені.
  const has = (m: Method, typed: boolean) => !f.methods.includes(m) || typed || !!storedMask(m);
  const ok =
    f.methods.length > 0 &&
    has("card", digitsOnly(f.card).length >= 16) &&
    has("iban", f.iban.replace(/\s/g, "").length >= 29) &&
    has("fop", f.fop.replace(/\s/g, "").length >= 29) &&
    (!nonCash || f.recipient.trim().length >= 3 || !!stored?.recipient);
  const text = f.methods
    .map((m) => {
      const shown = m === "cash" ? null : mask(m);
      return `${k(`ls_pay_${m}`)}${shown ? ` ${shown}` : ""}`;
    })
    .join(", ");
  const rows = (
    <>
      <PayMethodRows
        label={t("ls_pay_how")}
        options={METHODS}
        chosen={f.methods}
        mask={mask}
        onOpen={setOpen}
        onToggle={(m) =>
          set({ methods: f.methods.includes(m) ? f.methods.filter((x) => x !== m) : METHODS.filter((x) => x === m || f.methods.includes(x)) })
        }
      />
      {!nonCash && f.methods.length > 0 && <p className="hint small">{t("ls_pay_cash_hint")}</p>}
    </>
  );
  const sheet = open && (
    <PaySheet
      method={open}
      value={f[open]}
      recipient={f.recipient}
      storedMask={storedMask(open)}
      storedRecipient={stored?.recipient ?? null}
      onDone={(value, recipient) =>
        set({ [open]: value, recipient, methods: METHODS.filter((m) => m === open || f.methods.includes(m)) })
      }
      onClose={() => setOpen(null)}
    />
  );
  return { ok, text, rows, sheet };
}

/** Крок «Правила»: про що йдеться — щоб реєстрація не стояла поруч з тваринами. */
const RULE_GROUPS: { title: TextKey; keys: string[] }[] = [
  { title: "ls_rules_people", keys: ["children", "pets", "max_occupants"] },
  { title: "ls_rules_home", keys: ["utilities_payer", "minor_repairs", "visits_notice_hours"] },
  { title: "ls_rules_contract", keys: ["residence_registration", "early_termination_notice_days"] },
];

type ContractRule = {
  key: string;
  name: string;
  title: string;
  hint?: string;
  text: string;
  options: (done: () => void) => ReactNode;
};

/** Пункт договору: рядок у списку й варіанти для шторки. */
function contractRule<T extends string | number>(r: {
  key: string;
  name: string;
  title?: string;
  hint?: string;
  value: T;
  options: readonly T[];
  label: (v: T) => string;
  /** Відповідь у рядку, якщо інша за підпис варіанта («за 24 год»). */
  text?: (label: string) => string;
  /** Одна іконка на всі варіанти; без неї — своя в кожного. */
  icon?: string;
  onPick: (v: T) => void;
}): ContractRule {
  const title = r.title ?? r.name;
  const label = r.label(r.value);
  return {
    key: r.key,
    name: r.name,
    title,
    hint: r.hint,
    text: r.text ? r.text(label) : label,
    options: (done) => (
      <div className="pq-options" role="radiogroup" aria-label={title}>
        {r.options.map((v) => (
          <Option
            key={v}
            kind="one"
            on={v === r.value}
            icon={<OptionIcon field={r.icon ?? r.key} option={r.icon ? "any" : String(v)} />}
            onClick={() => {
              r.onPick(v);
              done();
            }}
          >
            {r.label(v)}
          </Option>
        ))}
      </div>
    ),
  };
}

/**
 * Правила — рядками «питання — відповідь», як в анкеті: варіанти відкриває шторка (`sheet` — поза слайдером).
 * Тварини й реєстрація — пункти договору; решта (ADR 0033) — лише про квартиру (`all`).
 */
export function useRules(
  f: Form,
  {
    all,
    legacyPets = false,
    onChange,
    onClose,
  }: {
    all: boolean;
    /** Стара оренда без відповіді «кого саме»: показати хоча б «можна / ні». */
    legacyPets?: boolean;
    /** `settled` — відповідь остаточна; число ще друкують, його завершує `onClose`. */
    onChange: (patch: Partial<Form>, settled: boolean) => void;
    onClose?: () => void;
  },
) {
  /** Правило, чию шторку відкрито. */
  const [editing, setEditing] = useState<string | null>(null);
  const term = (patch: Partial<LeaseTerms>) => onChange({ terms: { ...f.terms, ...patch } }, true);
  const living = RULE_FIELDS.filter((r) => all || r.key === "pets" || r.key === "residence_registration");
  const values: Values = Object.fromEntries(
    living.map((r) => {
      if (r.key === "pets") return [r.key, f.terms.pets ?? (legacyPets ? (f.terms.pets_allowed ? "any" : "no") : null)];
      if (r.key === "residence_registration") return [r.key, f.terms.residence_registration];
      return [r.key, f.rules[r.key]];
    }),
  );
  function setRule(key: string, v: unknown) {
    if (key === "pets") term({ pets: v as LeaseTerms["pets"], ...(v === null ? { pets_allowed: false } : {}) });
    else if (key === "residence_registration") term({ residence_registration: v === true });
    else onChange({ rules: { ...f.rules, [key]: v } }, living.find((r) => r.key === key)?.kind !== "int");
  }
  const ruleName = (key: string) =>
    k(key === "residence_registration" || key === "max_occupants" ? `pf_digest_${key}` : `pf_${key}`);
  const close = () => {
    setEditing(null);
    onClose?.();
  };
  const contractRules: ContractRule[] = [
    contractRule({
      key: "utilities_payer",
      name: t("ls_utilities"),
      value: f.terms.utilities_payer,
      options: ["tenant_direct", "landlord", "included"],
      label: (v) => k(`ls_util_${v}`),
      onPick: (v) => term({ utilities_payer: v }),
    }),
    contractRule({
      key: "minor_repairs",
      name: t("ls_minor"),
      hint: t("ls_minor_hint"),
      value: f.terms.minor_repairs,
      options: ["tenant", "landlord"],
      label: (v) => k(`ls_side_${v}`),
      onPick: (v) => term({ minor_repairs: v }),
    }),
    contractRule({
      key: "visits_notice_hours",
      name: t("ls_visits_short"),
      title: t("ls_visits"),
      value: f.terms.visits_notice_hours,
      options: [12, 24, 48],
      label: (n) => t("ls_hours_n", { n: String(n) }),
      text: (label) => t("ls_notice_in", { n: label }),
      icon: "hours",
      onPick: (n) => term({ visits_notice_hours: n }),
    }),
    contractRule({
      key: "early_termination_notice_days",
      name: t("ls_early_short"),
      title: t("ls_early"),
      value: f.terms.early_termination_notice_days,
      options: [14, 30, 60],
      label: (n) => t("ls_days_n", { n: String(n) }),
      text: (label) => t("ls_notice_in", { n: label }),
      icon: "days",
      onPick: (n) => term({ early_termination_notice_days: n }),
    }),
  ];
  const ruleRow = (key: string): { name: string; text: string | null } | null => {
    const spec = living.find((r) => r.key === key);
    if (spec) return { name: ruleName(key), text: summary(spec, values) };
    return contractRules.find((r) => r.key === key) ?? null;
  };
  const livingEdit = living.find((r) => r.key === editing);
  const contractEdit = contractRules.find((r) => r.key === editing);

  const list = (
    <div className="rule-list">
      {RULE_GROUPS.map((g) => (
        <section key={g.title}>
          <h2>{t(g.title)}</h2>
          <ul>
            {g.keys.map((key) => {
              const r = ruleRow(key);
              return (
                r && (
                  <li key={key}>
                    <RuleRow
                      icon={<OptionIcon field="rule" option={key} />}
                      name={r.name}
                      text={r.text}
                      onClick={() => setEditing(key)}
                    />
                  </li>
                )
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
  const sheet = (
    <>
      {livingEdit && <EditSheet spec={livingEdit} values={values} onChange={setRule} onClose={close} />}
      {contractEdit && (
        <Sheet label={contractEdit.title} onClose={close} className="pq-sheet">
          {(shut) => (
            <>
              <SheetHead title={contractEdit.title} onClose={shut} />
              {contractEdit.hint && <p className="hint small">{contractEdit.hint}</p>}
              {contractEdit.options(shut)}
            </>
          )}
        </Sheet>
      )}
    </>
  );
  return { list, sheet };
}

/** Рядок «питання — відповідь». */
export function RuleRow({ icon, name, text, onClick }: { icon: ReactNode; name: string; text: string | null; onClick: () => void }) {
  return (
    <button type="button" className="rule-row" onClick={onClick}>
      {icon}
      <span className="rule-text">
        <span className="rule-name">{name}</span>
        <span className={`rule-value${text === null ? " empty" : ""}`}>{text ?? t("pf_set")}</span>
      </span>
      <Icon name="chevron" size={18} />
    </button>
  );
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, "");
}

export function leaseError(e: unknown): string {
  const field = errorField(e);
  if (errorCode(e) === "conflict" && field === "unit_id") return t("ls_err_unit_busy");
  return field ? t("prp_bad_field", { field: fieldLabel(field) }) : errorText(e);
}

function fieldLabel(field: string): string {
  const map: Record<string, TextKey> = {
    card: "ls_card",
    iban: "ls_iban",
    fop_iban: "ls_fop_iban",
    recipient_name: "ls_recipient",
    rent_amount: "ls_rent_monthly",
    min_months: "ro_min_months",
    available_from: "lst_from",
    rent_due_day: "ls_due_day",
    deposit_amount: "ls_deposit",
    end_date: "ls_months",
    months: "ls_months",
    unit_id: "ls_unit",
  };
  return map[field] ? t(map[field]) : field;
}

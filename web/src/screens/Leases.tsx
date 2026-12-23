// Оренда (BOT_FLOWS §7, §9): список, нова оренда, запрошення, умови, сповіщення. Картка — LeaseCard.tsx.

import { useEffect, useState, type ReactNode } from "react";

import {
  api,
  ApiFailure,
  type Invite,
  type InvitePreview,
  type Lease,
  type LeaseConditions,
  type LeaseSummary,
  type LeaseTerms,
  type NotifyPrefs,
  type PayMethod,
  type Property,
  type RentOffer,
  type RentOfferIn,
} from "../api/client";
import { botLink } from "../config";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { Stepper, type Step } from "./Stepper";
import { confirm, openTelegramLink, type WebApp } from "../telegram";
import { errorCode, errorField, errorText, Field, formatAddress, formatDate, Screen, Sheet, SheetHead, toast } from "../ui";
import { MoneyInput } from "../money";
import { OneOf, Option } from "../choice";
import { OptionIcon } from "../optionIcons";
import { RULE_FIELDS } from "../profileSpec";
import { EditSheet, summary, type Values } from "./ProfileQuestions";
import { maskTyped, PayMethodRows, PaySheet, type DetailMethod, type Method } from "./PayMethods";

const k = (key: string) => t(key as TextKey);

function money(n: number): string {
  return n.toLocaleString("uk-UA");
}

export function leaseAddress(l: LeaseSummary): string {
  return formatAddress({ street: l.street, house_number: l.house_number, apartment: l.apartment });
}

export function inviteLink(token: string): string {
  return botLink(`inv_${token}`);
}

/** На телефоні — системна шторка «Поділитися» (Viber, WhatsApp, Signal…); де її немає — вибір чату в Telegram. */
export async function shareLink(webApp: WebApp | null, link: string): Promise<void> {
  const text = t("ls_share_text");
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ text, url: link });
      return;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  openTelegramLink(webApp, `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
}

// ------------------------------------------------------------------ список

/** Меню «⋯» на рядку списку (окремою кнопкою: кнопка в кнопці — некоректний HTML). */
function RowMenu({ label, danger, onPick }: { label: string; danger?: boolean; onPick: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  return (
    <>
      <button
        className="row-menu-btn"
        aria-label={t("ls_row_actions")}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <Icon name="more" size={22} />
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          <button
            role="menuitem"
            className={danger ? "danger" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onPick();
            }}
          >
            {label}
          </button>
        </div>
      )}
    </>
  );
}

const OPEN_STATUSES: Lease["status"][] = ["draft", "awaiting_tenant", "awaiting_signatures", "active", "ending"];

/** Незавершена оренда: займає квартиру, показуємо як поточну. */
export function isOpenLease(status: Lease["status"]): boolean {
  return OPEN_STATUSES.includes(status);
}

export function rentText(n: number): string {
  return t("rent_per_month", { rent: money(n) });
}

/** Рядки оренд. Завершені й скасовані можна прибрати зі списку (меню «⋯»). */
export function LeaseRows({
  items,
  onOpen,
  webApp,
  onHidden,
  showAddress = true,
}: {
  items: LeaseSummary[];
  onOpen: (id: string) => void;
  webApp: WebApp;
  onHidden: (id: string) => void;
  showAddress?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error && <p className="error">{error}</p>}
      {items.map((l) => {
        const closed = !isOpenLease(l.status);
        return (
          <div key={l.id} className={closed ? "row-with-menu" : undefined}>
            <button type="button" className="sec-row" onClick={() => onOpen(l.id)}>
              <Icon name="key" size={22} />
              <span className="sec-body">
                <span className="sec-label">{showAddress ? leaseAddress(l) : t("ls_period", { from: formatDate(l.start_date), to: formatDate(l.end_date) })}</span>
                <span className="sec-line">
                  {k(`ls_status_${l.status}`)} · {showAddress ? k(`ls_role_${l.my_role}`).toLowerCase() : rentText(l.rent_amount)}
                </span>
              </span>
              {l.unread > 0 && <span className="sec-count">{l.unread}</span>}
              <span className="sec-chevron">
                <Icon name="chevron" size={18} />
              </span>
            </button>
            {closed && (
              <RowMenu
                label={t("ls_delete")}
                danger
                onPick={async () => {
                  const text = l.status === "ended" ? t("ls_hide_ended_confirm") : t("ls_delete_confirm");
                  if (!(await confirm(webApp, text))) return;
                  try {
                    await api.hideLease(l.id);
                    onHidden(l.id);
                  } catch (e) {
                    setError(errorText(e));
                  }
                }}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

// -------------------------------------------------------- нова оренда / умови

// Банку monobank більше не пропонуємо; у старих орендах вона лишається, доки умови не змінять.
const METHODS: Method[] = ["card", "iban", "fop", "cash"];

type Form = {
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
};

const DEFAULT_TERMS: LeaseTerms = {
  visits_notice_hours: 24,
  minor_repairs: "tenant",
  pets_allowed: false,
  utilities_payer: "tenant_direct",
  residence_registration: false,
  early_termination_notice_days: 30,
};

function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function firstOfNextMonth(): string {
  const d = new Date();
  return isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

/** День оплати за замовчуванням — день початку оренди, не пізніше 28-го (як на сервері). */
function startDay(start: string): number {
  const day = Number(start.slice(8, 10));
  return day ? Math.min(day, 28) : 1;
}

function blankForm(start: string, rent = ""): Form {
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
  };
}

function payMethods(pay: { method: PayMethod; methods?: PayMethod[] }): Method[] {
  const all = pay.methods && pay.methods.length ? pay.methods : [pay.method];
  return METHODS.filter((m) => all.includes(m));
}

function fromLease(l: Lease): Form {
  return {
    ...blankForm(l.start_date, String(l.rent_amount)),
    months: l.months_total,
    dueDay: l.rent_due_day,
    deposit: l.deposit_amount ? String(l.deposit_amount) : "",
    depositTouched: true,
    methods: payMethods(l.pay),
    terms: { ...DEFAULT_TERMS, ...l.terms },
  };
}

/** Умови квартири (ADR 0027, 0028) у форму. Реквізити не повертаються (лише маски) —
 *  порожні поля означають «лишити збережені». */
function fromOffer(o: RentOffer, start: string): Form {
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

const MONTHS = [6, 11, 12, 24, 35];

function monthsInput(raw: string): number | null {
  const n = Number(raw.replace(/\D/g, ""));
  return n ? Math.min(35, n) : null;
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

/** LSE-NEW / RO-EDIT: слайдер кроків. Той самий для зміни умов і пропозицій орендаря. */
export function LeaseForm({
  property,
  lease,
  onBack,
  onCreated,
  onSaved,
  onOpenLease,
  propose = false,
  applicationId,
  initialRent,
  offer,
  offerMode = false,
  onOfferSaved,
}: {
  property?: Property;
  lease?: Lease;
  onBack: () => void;
  onCreated?: (lease: Lease, invite: Invite) => void;
  onSaved?: (lease: Lease) => void;
  /** Умови квартири (ADR 0027): у новій оренді — як заготовка, в offerMode — що редагуємо. */
  offer?: RentOffer | null;
  /** Редагуємо умови оренди квартири, а не оренду: мінімальний строк і «вільна з» замість дат. */
  offerMode?: boolean;
  onOfferSaved?: (offer: RentOffer) => void;
  /** Об'єкт уже зайнятий — відкрити наявну оренду. */
  onOpenLease?: (id: string) => void;
  /** Орендар пропонує зміни (FR-LSE-10): без реквізитів оплати. */
  propose?: boolean;
  /** Оренда з погодженої заявки (FR-APP-6): без запрошення, заявник уже відповідальний. */
  applicationId?: string;
  /** Ціна з оголошення — щоб не вводити вдруге. */
  initialRent?: number;
}) {
  const today = isoDate(new Date());
  function initial(): Form {
    if (lease) return fromLease(lease);
    if (offerMode) {
      // «Вільна з» — за замовчуванням сьогодні: минула чи порожня дата означає «вже вільна».
      const from = offer?.available_from && offer.available_from > today ? offer.available_from : today;
      return offer ? fromOffer(offer, from) : blankForm(from, initialRent ? String(initialRent) : "");
    }
    const next = firstOfNextMonth();
    if (offer) return fromOffer(offer, offer.available_from && offer.available_from > next ? offer.available_from : next);
    return blankForm(next, initialRent ? String(initialRent) : "");
  }
  const [f, setF] = useState<Form>(() => {
    const form = initial();
    // Старі умови не знають, кого саме можна: відповідь лежить в об'єкті (ADR 0033).
    const d = property?.details;
    if (lease || form.terms.pets || !d) return form;
    const registration = offer ? form.terms.residence_registration : d.residence_registration === true;
    return { ...form, terms: { ...form.terms, pets: d.pets ?? null, residence_registration: registration } };
  });
  // Зміна наявного відкривається з підсумку: олівцем — у потрібний розділ.
  const [at, setAt] = useState(lease || (offerMode && offer) ? 3 : 0);
  /** Правило, чию шторку відкрито. */
  const [editing, setEditing] = useState<string | null>(null);
  /** Спосіб оплати, чию шторку реквізитів відкрито. */
  const [paying, setPaying] = useState<DetailMethod | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Незавершені оренди цього об'єкта: другу на те саме не створити (сервер відповість 409).
  const [taken, setTaken] = useState<LeaseSummary[]>([]);
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  // Правила квартири, яких немає в договорі; тварини й реєстрація живуть у f.terms.
  const [rules, setRules] = useState<Values>(() => {
    const d = (property?.details ?? {}) as Values;
    return { children: d.children ?? null, max_occupants: d.max_occupants ?? null };
  });
  const ruleValue = (key: string): unknown => {
    if (key === "pets") return f.terms.pets ?? (lease ? (f.terms.pets_allowed ? "any" : "no") : null);
    if (key === "residence_registration") return f.terms.residence_registration;
    return rules[key];
  };
  const setRule = (key: string, v: unknown) => {
    if (key === "pets") term({ pets: v as LeaseTerms["pets"], ...(v === null ? { pets_allowed: false } : {}) });
    else if (key === "residence_registration") term({ residence_registration: v === true });
    else setRules((s) => ({ ...s, [key]: v }));
  };
  const term = (patch: Partial<LeaseTerms>) => setF((s) => ({ ...s, terms: { ...s.terms, ...patch } }));

  useEffect(() => {
    if (!property || lease || offerMode) return;
    api
      .leases()
      .then((all) => setTaken(all.filter((l) => l.property_id === property.id && isOpenLease(l.status))))
      .catch(() => setTaken([]));
  }, [property, lease, offerMode]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [at]);

  const go = (i: number) => {
    setError(null);
    setAt(i);
  };

  // Кімнати поки не здаємо (ADR 0013): будь-яка незавершена оренда займає об'єкт.
  const blocking = taken[0];
  // Що вже збережено (лише маски): порожні поля реквізитів — «лишити як є».
  const stored = lease?.pay ?? offer?.pay ?? null;
  const storedMask = (m: Method) => stored?.masks?.[m] ?? (stored?.method === m ? stored.masked : null) ?? null;
  const toggle = (m: Method) =>
    set({ methods: f.methods.includes(m) ? f.methods.filter((x) => x !== m) : METHODS.filter((x) => x === m || f.methods.includes(x)) });

  const typed = (m: DetailMethod) => f[m];
  const payMask = (m: DetailMethod) => maskTyped(m, typed(m)) ?? storedMask(m);

  const rent = Number(f.rent) || 0;
  const deposit = Number(f.deposit) || 0;
  const nonCash = f.methods.filter((m) => m !== "cash");

  function payDetails() {
    if (!nonCash.length) return null;
    return { card: f.card || null, iban: f.iban || null, fop_iban: f.fop || null, recipient_name: f.recipient || null };
  }

  function body(): LeaseConditions {
    return {
      start_date: f.start,
      months: f.months,
      rent_amount: rent,
      rent_due_day: f.dueDay,
      deposit_amount: deposit || null,
      pay_methods: f.methods,
      pay_details: payDetails(),
      terms: f.terms,
    };
  }

  function offerBody(): RentOfferIn {
    return {
      min_months: f.minMonths,
      rent_amount: rent,
      deposit_amount: deposit || null,
      available_from: f.start && f.start > today ? f.start : null,
      pay_methods: f.methods,
      pay_details: payDetails(),
      terms: f.terms,
      ...(rules as Pick<RentOfferIn, "children" | "max_occupants">),
    };
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (offerMode && property) {
        onOfferSaved?.(await api.saveRentOffer(property.id, offerBody()));
      } else if (lease && propose) {
        onSaved?.(
          await api.proposeChanges(lease.id, {
            start_date: f.start,
            months: f.months,
            rent_amount: rent,
            rent_due_day: f.dueDay,
            deposit_amount: deposit || null,
            terms: f.terms,
          }),
        );
      } else if (lease) {
        onSaved?.(await api.updateConditions(lease.id, body()));
      } else if (applicationId) {
        onSaved?.(await api.leaseFromApplication(applicationId, body()));
      } else if (property) {
        const r = await api.createLease({ ...body(), property_id: property.id, unit_id: f.unitId });
        onCreated?.(r.lease, r.invite);
      }
    } catch (e) {
      setError(leaseError(e));
      // Помилка в полі — повертаємо на крок, де це поле.
      const field = errorField(e);
      const where = steps.findIndex((s) => s.fields?.includes(field ?? ""));
      if (where >= 0) setAt(where);
      setBusy(false);
    }
  }

  const rentOk = rent > 0;
  // Сервер вимагає реквізити кожного обраного способу — нові або вже збережені.
  const has = (m: Method, typed: boolean) => !f.methods.includes(m) || typed || !!storedMask(m);
  const payOk =
    f.methods.length > 0 &&
    has("card", digitsOnly(f.card).length >= 16) &&
    has("iban", f.iban.replace(/\s/g, "").length >= 29) &&
    has("fop", f.fop.replace(/\s/g, "").length >= 29) &&
    (!nonCash.length || f.recipient.trim().length >= 3 || !!stored?.recipient);
  const moneyOk = rentOk && (propose || payOk);
  const next = (i: number, disabled = false) => ({ label: t("next"), disabled, onClick: () => go(i + 1) });

  const payLine = f.methods
    .map((m) => {
      const mask = m === "cash" ? null : payMask(m);
      return `${k(`ls_pay_${m}`)}${mask ? ` ${mask}` : ""}`;
    })
    .join(", ");
  const moneyLine = [
    t("ls_rent_month", { rent: money(rent) }),
    deposit ? t("ro_deposit", { sum: money(deposit) }) : t("ro_no_deposit"),
    offerMode ? null : t("ls_due_line", { day: String(f.dueDay ?? startDay(f.start)) }),
  ]
    .filter(Boolean)
    .join(" · ");

  // Правила — рядками «питання — відповідь», як в анкеті: варіанти відкриває шторка.
  // Тварини й реєстрація — пункти договору; решта (ADR 0033) — лише про квартиру.
  const living = RULE_FIELDS.filter((r) => offerMode || r.key === "pets" || r.key === "residence_registration");
  const ruleValues: Values = Object.fromEntries(living.map((r) => [r.key, ruleValue(r.key)]));
  const ruleName = (key: string) =>
    k(key === "residence_registration" || key === "max_occupants" ? `pf_digest_${key}` : `pf_${key}`);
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
  const ruleRow = (key: string): { key: string; name: string; text: string | null } | null => {
    const spec = living.find((r) => r.key === key);
    if (spec) return { key, name: ruleName(key), text: summary(spec, ruleValues) };
    return contractRules.find((r) => r.key === key) ?? null;
  };
  const livingEdit = living.find((r) => r.key === editing);
  const contractEdit = contractRules.find((r) => r.key === editing);

  type LeaseStep = Step & { fields?: string[] };
  const steps: LeaseStep[] = [
    offerMode
      ? {
          key: "dates",
          title: t("ro_step_term_title"),
          fields: ["min_months", "available_from"],
          content: (
            <section className="card">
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
            </section>
          ),
          action: next(0),
        }
      : {
          key: "dates",
          title: t("ls_step_dates_title"),
          text: lease ? undefined : applicationId ? t("ls_new_hint_app") : t("ls_new_hint"),
          fields: ["unit_id", "start_date", "months", "end_date"],
          content: (
            <>
              {blocking && (
                <section className="card notice">
                  <p>{t("ls_busy_property", { status: k(`ls_status_${blocking.status}`).toLowerCase() })}</p>
                  {onOpenLease && (
                    <button className="button ghost small" onClick={() => onOpenLease(blocking.id)}>
                      <Icon name="key" size={18} />
                      {t("ls_open_existing")}
                    </button>
                  )}
                </section>
              )}
              {/* Зайнятий об'єкт — заповнювати нічого. */}
              {!blocking && (
                <section className="card">
                  <Field label={t("ls_start")}>
                    <input className="input" type="date" value={f.start} onChange={(e) => set({ start: e.target.value })} />
                  </Field>
                  <div className="chips">
                    <button type="button" className={`chip${f.start === firstOfNextMonth() ? " active" : ""}`} onClick={() => set({ start: firstOfNextMonth() })}>
                      {t("ls_start_next_month")}
                    </button>
                    <button type="button" className={`chip${f.start === today ? " active" : ""}`} onClick={() => set({ start: today })}>
                      {t("ls_start_today")}
                    </button>
                  </div>
                  <p className="field">{t("ls_months")}</p>
                  <OneOf<number> name={t("ls_months")} value={f.months} options={MONTHS} label={String} onChange={(n) => set({ months: n })} />
                  {!MONTHS.includes(f.months) && <p className="hint small">{t("ls_months_custom", { n: String(f.months) })}</p>}
                  <Field label={t("ls_months_other")}>
                    <input className="input" inputMode="numeric" value={String(f.months)} onChange={(e) => set({ months: monthsInput(e.target.value) ?? 1 })} />
                  </Field>
                  {f.minMonths != null && f.months < f.minMonths && (
                    <p className="hint small">{t("ls_months_below_min", { n: String(f.minMonths) })}</p>
                  )}
                  <p className="hint small">{t("ls_months_hint")}</p>
                </section>
              )}
            </>
          ),
          action: next(0, !!blocking || !f.start),
        },
    {
      key: "money",
      title: t("ls_step_pay_title"),
      fields: ["rent_amount", "rent_due_day", "deposit_amount", "card", "iban", "fop_iban", "recipient_name", "pay_details", "pay_methods"],
      content: (
        <>
          <section className="card">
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
            {!offerMode && (
              <>
                <Field label={t("ls_due_day")}>
                  <input
                    className="input"
                    inputMode="numeric"
                    value={String(f.dueDay ?? startDay(f.start))}
                    onChange={(e) => {
                      const n = Number(e.target.value.replace(/\D/g, ""));
                      set({ dueDay: n ? Math.min(28, n) : null });
                    }}
                  />
                </Field>
                <p className="hint small">{t("ls_due_day_hint")}</p>
              </>
            )}
          </section>
          {!propose && (
            <section className="card">
              <h2>{t("ls_pay_how")}</h2>
              <PayMethodRows
                label={t("ls_pay_how")}
                options={METHODS}
                chosen={f.methods}
                mask={payMask}
                onOpen={setPaying}
                onToggle={toggle}
              />
              {nonCash.length === 0 && f.methods.length > 0 && <p className="hint small">{t("ls_pay_cash_hint")}</p>}
            </section>
          )}
        </>
      ),
      action: next(1, !moneyOk),
    },
    {
      key: "rules",
      title: t("ls_step_rules_title"),
      fields: ["visits_notice_hours", "minor_repairs", "utilities_payer", "pets_allowed", "residence_registration", "max_occupants", "early_termination_notice_days"],
      content: (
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
                        <button type="button" className="rule-row" onClick={() => setEditing(key)}>
                          <OptionIcon field="rule" option={key} />
                          <span className="rule-text">
                            <span className="rule-name">{r.name}</span>
                            <span className={`rule-value${r.text === null ? " empty" : ""}`}>{r.text ?? t("pf_set")}</span>
                          </span>
                          <Icon name="chevron" size={18} />
                        </button>
                      </li>
                    )
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ),
      action: next(2),
    },
    {
      key: "confirm",
      title: t(lease ? "ls_step_confirm_edit_title" : "ls_step_confirm_title"),
      content: (
        <section className="card">
          <dl className="summary-list">
            <SummaryRow
              label={offerMode ? t("ro_sec_term") : t("ls_sec_dates")}
              value={
                offerMode
                  ? t("ro_summary_term", {
                      n: f.minMonths == null ? t("ro_min_none") : t("ro_min_from", { n: String(f.minMonths) }),
                      from: f.start > today ? t("ro_from", { date: formatDate(f.start) }) : t("ro_free_now").toLowerCase(),
                    })
                  : t("ls_summary_dates", { from: formatDate(f.start), n: String(f.months) })
              }
              onEdit={() => go(0)}
            />
            <SummaryRow label={t("ls_sec_money")} value={moneyLine} onEdit={() => go(1)} />
            {!propose && <SummaryRow label={t("ls_sec_pay")} value={payLine} onEdit={() => go(1)} />}
            <SummaryRow label={t("ls_sec_terms")} value={t("ls_summary_terms")} onEdit={() => go(2)} />
          </dl>
        </section>
      ),
      action: {
        label: busy ? t("saving") : offerMode ? t("ro_save") : lease ? t(propose ? "ls_propose_send" : "ls_save") : t("ls_create"),
        final: true,
        icon: lease || offerMode ? "check" : "send",
        disabled: busy || !moneyOk || !!blocking,
        onClick: () => void submit(),
      },
    },
  ];

  const title = offerMode ? t("ro_title") : propose ? t("ls_propose_title") : lease ? t("ls_edit_title") : t("ls_new_title");
  const where = property ? formatAddress(property) : lease ? leaseAddress(lease) : undefined;
  return (
    <>
      <Stepper
        steps={steps}
        at={at}
        onGo={go}
        onExit={onBack}
        title={title}
        subtitle={where}
        error={error}
        open={!!lease || (offerMode && !!offer)}
      />
      {/* Поза слайдером: свайп у шторці не має гортати кроки. */}
      {paying && (
        <PaySheet
          method={paying}
          value={typed(paying)}
          recipient={f.recipient}
          storedMask={storedMask(paying)}
          storedRecipient={stored?.recipient ?? null}
          onDone={(value, recipient) =>
            set({
              [paying]: value,
              recipient,
              methods: METHODS.filter((m) => m === paying || f.methods.includes(m)),
            })
          }
          onClose={() => setPaying(null)}
        />
      )}
      {livingEdit && <EditSheet spec={livingEdit} values={ruleValues} onChange={setRule} onClose={() => setEditing(null)} />}
      {contractEdit && (
        <Sheet label={contractEdit.title} onClose={() => setEditing(null)} className="pq-sheet">
          {(close) => (
            <>
              <SheetHead title={contractEdit.title} onClose={close} />
              {contractEdit.hint && <p className="hint small">{contractEdit.hint}</p>}
              {contractEdit.options(close)}
            </>
          )}
        </Sheet>
      )}
    </>
  );
}

function SummaryRow({ label, value, onEdit }: { label: string; value: string; onEdit: () => void }) {
  return (
    <div className="summary-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
      <button type="button" className="icon-button" aria-label={t("edit")} onClick={onEdit}>
        <Icon name="edit" size={18} />
      </button>
    </div>
  );
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, "");
}

function leaseError(e: unknown): string {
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

/** Власник змінив умови оренди — «Зберегти ці умови для наступних орендарів?» (ADR 0027). */
export async function offerToKeep(webApp: WebApp | null, lease: Lease): Promise<void> {
  if (lease.my_role !== "landlord") return;
  if (!(await confirm(webApp, t("ro_keep_question")))) return;
  try {
    await api.saveLeaseAsOffer(lease.id);
    toast(t("ro_kept"));
  } catch {
    // Не вийшло — не страшно: умови квартири лишились попередні, оренда вже збережена.
  }
}

// -------------------------------------------------------------- запрошення

export function InviteShare({
  invite,
  webApp,
  onDone,
}: {
  invite: Invite;
  webApp: WebApp;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const link = inviteLink(invite.token);

  const share = () => shareLink(webApp, link);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Screen onBack={onDone} title={t("ls_invite_title")}>
      <p className="hint">{invite.role === "responsible" ? t("ls_invite_tip") : t("ls_invite_tip_co")}</p>
      {link ? (
        <section className="card">
          <p className="invite-link">{link}</p>
          <p className="hint small">{t("ls_invite_until", { date: formatDate(invite.expires_at) })}</p>
          <button className="button" onClick={() => void share()}>
            <Icon name="send" size={20} />
            {t("ls_share")}
          </button>
          <button className="button secondary" onClick={copy}>
            {copied ? t("ls_copied") : t("ls_copy")}
          </button>
        </section>
      ) : (
        <p className="error">{t("ls_no_bot")}</p>
      )}
      <button className="button ghost" onClick={onDone}>
        {t("ls_open_lease")}
      </button>
    </Screen>
  );
}

export function InviteAccept({
  token,
  onBack,
  onJoined,
}: {
  token: string;
  onBack: () => void;
  onJoined: (lease: Lease) => void;
}) {
  const [p, setP] = useState<InvitePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.previewInvite(token).then(setP).catch((e: unknown) => setError(errorText(e)));
  }, [token]);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.acceptInvite(token));
    } catch (e) {
      const reason = e instanceof ApiFailure ? e.reason : undefined;
      const code = errorCode(e);
      setError(
        code === "lease_limit"
          ? t("ls_invite_lease_limit")
          : code === "invite_invalid"
            ? k(`ls_invite_${reason ?? "not_found"}`)
            : errorText(e),
      );
      setBusy(false);
    }
  }

  return (
    <Screen onBack={onBack} title={t("ls_accept_title")}>
      {!p && !error && <div className="skeleton" style={{ height: 160 }} />}
      {p && !p.valid && <p className="error">{k(`ls_invite_${p.reason}`)}</p>}
      {p && p.valid && (
        <>
          <p className="hint">
              {p.role === "responsible"
                ? t("ls_accept_responsible", { name: p.landlord_name ?? "" })
                : t("ls_accept_co", { name: p.landlord_name ?? "" })}
            </p>
          <section className="card">
            <h2>{formatAddress({ street: p.street ?? "", house_number: p.house_number ?? "", apartment: p.apartment })}</h2>
            <p className="hint">{t("ls_period", { from: formatDate(p.start_date), to: formatDate(p.end_date) })}</p>
            {p.rent_amount != null && (
              <p className="row-title">
                {[
                  t("ls_rent_month", { rent: money(p.rent_amount) }),
                  p.months != null ? t("ro_months", { n: String(p.months) }) : null,
                  p.deposit_amount ? t("ro_deposit", { sum: money(p.deposit_amount) }) : p.terms ? t("ro_no_deposit") : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            {p.rent_due_day != null && <p className="hint small">{t("ls_inv_due", { day: String(p.rent_due_day) })}</p>}
          </section>
          {/* Запрошення від квартири (ADR 0027): умови видно до приєднання, а змінити їх можна вже в оренді. */}
          {p.terms && (
            <section className="card">
              <h2>{t("ls_sec_terms")}</h2>
              <ul className="lines">
                {termsLines(p.terms).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="hint small">{t("ls_inv_terms_hint")}</p>
            </section>
          )}
          <button className="button" disabled={busy} onClick={join}>
            {t("ls_join")}
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Screen>
  );
}

// -------------------------------------------------------------- картка

export function termsLines(terms: LeaseTerms): string[] {
  return [
    t("ls_t_visits", { n: String(terms.visits_notice_hours) }),
    // Капітальний ремонт — завжди власник, піднайм — лише з письмової згоди (ADR 0028).
    t("ls_t_repairs", { minor: k(`ls_side_${terms.minor_repairs}`), major: k("ls_side_landlord") }),
    terms.pets
      ? t("ls_t_pets", { who: k(`pf_pets__${terms.pets}`) })
      : t(terms.pets_allowed ? "ls_t_pets_yes" : "ls_t_pets_no"),
    t("ls_t_util", { who: k(`ls_util_${terms.utilities_payer}`) }),
    terms.residence_registration ? t("ls_t_reg_yes") : t("ls_t_reg_no"),
    t("ls_t_early", { n: String(terms.early_termination_notice_days) }),
    t("ls_t_sublet_no"),
  ];
}

const TERMINATION_REASONS = ["ls_term_r_moving", "ls_term_r_landlord", "ls_term_r_breach"] as const;

/** FR-LSE-7: розірвання — форма для активної оренди й стан «завершується». */
export function TerminationBlock({
  l,
  webApp,
  busy,
  run,
}: {
  l: Lease;
  webApp: WebApp;
  busy: boolean;
  run: (action: () => Promise<Lease | void>) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(l.termination_earliest ?? l.end_date);
  const [reason, setReason] = useState("");
  const mine = l.termination && l.termination.by === l.my_role;

  if (l.status === "ending" && l.termination) {
    return (
      <section className="card">
        <h2>{t("ls_term_ending_title", { date: formatDate(l.termination.date) })}</h2>
        <p className="hint left">
          {k(`ls_term_by_${l.termination.by}`)}: «{l.termination.reason}»
        </p>
        <p className="hint small">{t("ls_term_ending_tip")}</p>
        {mine && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={async () => {
              if (!(await confirm(webApp, t("ls_term_withdraw_confirm")))) return;
              await run(() => api.withdrawTermination(l.id));
            }}
          >
            {t("ls_term_withdraw")}
          </button>
        )}
      </section>
    );
  }
  if (l.status !== "active" || !l.can_terminate) return null;
  if (!open) {
    return (
      <section className="card">
        <h2>{t("ls_term_title")}</h2>
        <p className="hint">
          {t("ls_term_hint", { end: formatDate(l.end_date), n: String(l.terms.early_termination_notice_days) })}
        </p>
        <button className="button ghost" onClick={() => setOpen(true)}>
          {t("ls_term_start")}
        </button>
      </section>
    );
  }
  return (
    <section className="card">
      <h2>{t("ls_term_title")}</h2>
      <Field label={t("ls_term_date")}>
        <input
          className="input"
          type="date"
          value={date}
          min={l.termination_earliest ?? undefined}
          max={l.end_date}
          onChange={(e) => setDate(e.target.value)}
        />
      </Field>
      <p className="hint small">
        {t("ls_term_date_hint", { n: String(l.terms.early_termination_notice_days), date: formatDate(l.termination_earliest ?? l.end_date) })}
      </p>
      <div className="field">
        {t("ls_term_reason")}
        <div className="chips">
          {TERMINATION_REASONS.map((key) => (
            <button key={key} className={`chip${reason === t(key) ? " active" : ""}`} onClick={() => setReason(t(key))}>
              {t(key)}
            </button>
          ))}
        </div>
        <textarea
          className="input"
          rows={3}
          maxLength={500}
          value={reason}
          placeholder={t("ls_term_reason_placeholder")}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <button
        className="button"
        disabled={busy || reason.trim().length < 3 || !date}
        onClick={async () => {
          if (!(await confirm(webApp, t("ls_term_confirm", { date: formatDate(date) })))) return;
          await run(async () => {
            const r = await api.requestTermination(l.id, date, reason);
            setOpen(false);
            return r;
          });
        }}
      >
        {t("ls_term_send")}
      </button>
      <button className="link" onClick={() => setOpen(false)}>
        {t("cancel")}
      </button>
    </section>
  );
}

// --------------------------------------------------------- сповіщення

export function LeaseNotifications({ id, onBack }: { id: string; onBack: () => void }) {
  const [p, setP] = useState<NotifyPrefs | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.notifyPrefs(id).then(setP).catch((e: unknown) => setError(errorText(e)));
  }, [id]);

  if (!p) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" />}</Screen>;
  }
  const patch = (x: Partial<NotifyPrefs>) => {
    setP({ ...p, ...x });
    setSaved(false);
  };
  const hours = Array.from({ length: 24 }, (_, i) => i);

  return (
    <Screen onBack={onBack} title={t("nt_title")}>
      <p className="hint">{t("nt_tip")}</p>
      <section className="card">
        <div className="field">
          {t("nt_chat")}
          <OneOf<boolean> name={t("nt_chat")} value={p.chat_message ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ chat_message: b })} />
        </div>
        <div className="field">
          {t("nt_lease")}
          <OneOf<boolean> name={t("nt_lease")} value={p.lease_update ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ lease_update: b })} />
        </div>
        <div className="field">
          {t("nt_meters")}
          <OneOf<boolean> name={t("nt_meters")} value={p.meter_reminder ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ meter_reminder: b })} />
        </div>
        <div className="field">
          {t("nt_quiet")}
          <div className="pair">
            <Field label={t("nt_from")}>
              <select className="input" value={p.quiet_from ?? 22} onChange={(e) => patch({ quiet_from: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
              </select>
            </Field>
            <Field label={t("nt_to")}>
              <select className="input" value={p.quiet_to ?? 8} onChange={(e) => patch({ quiet_to: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
              </select>
            </Field>
          </div>
        </div>
      </section>
      {error && <p className="error">{error}</p>}
      {saved && <p className="ok">{t("prof_saved")}</p>}
      <button
        className="button"
        onClick={() =>
          api
            .setNotifyPrefs(id, p)
            .then((r) => {
              setP(r);
              setSaved(true);
            })
            .catch((e: unknown) => setError(errorText(e)))
        }
      >
        {t("nt_save")}
      </button>
    </Screen>
  );
}

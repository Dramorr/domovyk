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
import { useHelper } from "../helper";
import { Chip, errorCode, errorField, errorText, formatAddress, formatDate, ListRow, MascotTip, PathSteps, Screen, toast } from "../ui";
import { MoneyInput } from "../money";
import { ManyOf, OneOf } from "../choice";
import { RULE_FIELDS } from "../profileSpec";
import { Answer, type Values } from "./ProfileQuestions";

const k = (key: string) => t(key as TextKey);

const STATUS_TONE: Record<Lease["status"], "neutral" | "ok" | "warn" | "info" | "bad"> = {
  draft: "neutral",
  awaiting_tenant: "warn",
  awaiting_signatures: "info",
  active: "ok",
  ending: "warn",
  ended: "neutral",
  cancelled: "bad",
};

export function LeaseStatusChip({ status }: { status: Lease["status"] }) {
  return <Chip tone={STATUS_TONE[status]}>{k(`ls_status_${status}`)}</Chip>;
}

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

/** Умови оренди коротко: ціна жирним і рядок «депозит 16 000 ₴ · на 11 міс · комуналка окремо». */
export function OfferSummary({ offer: o, price = true }: { offer: RentOffer; price?: boolean }) {
  return (
    <>
      {price && <p className="row-title">{t("ls_rent_month", { rent: money(o.rent_amount) })}</p>}
      <p className="hint small">{offerLine(o)}</p>
    </>
  );
}

function offerLine(o: RentOffer): string {
  return [
    o.deposit_amount ? t("ro_deposit", { sum: money(o.deposit_amount) }) : t("ro_no_deposit"),
    o.min_months ? t("ro_min_from", { n: String(o.min_months) }) : null,
    k(`ro_util_${o.terms.utilities_payer}`),
    o.available_from ? t("ro_from", { date: formatDate(o.available_from) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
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
  return t("ls_rent_month", { rent: money(n) });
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
            <ListRow
              icon="key"
              title={showAddress ? leaseAddress(l) : t("ls_period", { from: formatDate(l.start_date), to: formatDate(l.end_date) })}
              sub={
                <>
                  <LeaseStatusChip status={l.status} />
                  <span>{showAddress ? k(`ls_role_${l.my_role}`) : rentText(l.rent_amount)}</span>
                </>
              }
              right={l.unread > 0 && <span className="count">{l.unread}</span>}
              onClick={() => onOpen(l.id)}
            />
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

const LIVE_APPLICATION = new Set<string>(["pending", "approved", "showing_scheduled", "showing_done"]);

/** Шлях орендаря на порожній головній. */
const TENANT_PATH = [
  { icon: "search", title: "path_t_search", sub: "path_t_search_sub" },
  { icon: "home", title: "path_t_apply", sub: "path_t_apply_sub" },
  { icon: "pen", title: "path_t_sign", sub: "path_t_sign_sub" },
  { icon: "meter", title: "path_t_live", sub: "path_t_live_sub" },
  { icon: "star", title: "path_t_end", sub: "path_t_end_sub" },
] as const;

/** Головна орендаря: банер і мої оренди (де я орендар чи співмешканець). */
export function TenantHome({
  hero,
  webApp,
  onOpen,
  onSearch,
  onApplications,
}: {
  hero: ReactNode;
  webApp: WebApp;
  onOpen: (id: string) => void;
  onSearch: () => void;
  onApplications: () => void;
}) {
  const [items, setItems] = useState<LeaseSummary[] | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .leases()
      .then((all) => setItems(all.filter((l) => l.my_role !== "landlord")))
      .catch((e: unknown) => setError(errorText(e)));
    // Жива заявка — людина вже на кроці «Заявка й показ». Шлях видно лише без оренд, тож заявка
    // «оренду створено» тут завжди стара (оренду скасовано чи завершено) і кроку не зсуває.
    api
      .myApplications()
      .then((apps) =>
        setStep(apps.some((a) => LIVE_APPLICATION.has(a.status)) ? 1 : 0),
      )
      .catch(() => setStep(0));
  }, []);

  useHelper(
    items?.length === 0
      ? { key: "home:tenant-start", text: t("helper_tenant_start"), tone: "action", button: { label: t("path_go_search"), onClick: onSearch } }
      : null,
  );

  return (
    <Screen>
      {hero}
      {error && <p className="error">{error}</p>}
      {!items && !error && <div className="skeleton" />}
      {items && items.length > 0 && (
        <>
          <h2>{t("ls_my_title")}</h2>
          <LeaseRows items={items} webApp={webApp} onOpen={onOpen} onHidden={(id) => setItems((xs) => xs?.filter((x) => x.id !== id) ?? null)} />
        </>
      )}
      {items && items.length === 0 && (
        <>
          <PathSteps
            steps={TENANT_PATH}
            current={step}
            go={step === 1 ? { label: "path_go_apps", onClick: onApplications } : { label: "path_go_search", onClick: onSearch }}
          />
        </>
      )}
      <div className="home-cta">
        <button className="button accent" onClick={onSearch}>
          <Icon name="search" size={20} />
          {t("home_q_search")}
        </button>
      </div>
    </Screen>
  );
}

// -------------------------------------------------------- нова оренда / умови

type Method = PayMethod;

const METHODS: Method[] = ["card", "iban", "jar", "cash"];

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
  jar: string;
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
    methods: ["card"],
    card: "",
    iban: "",
    jar: "",
    recipient: "",
    terms: DEFAULT_TERMS,
  };
}

function payMethods(pay: { method: Method; methods?: Method[] }): Method[] {
  return pay.methods && pay.methods.length ? pay.methods : [pay.method];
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Незавершені оренди цього об'єкта: другу на те саме не створити (сервер відповість 409).
  const [taken, setTaken] = useState<LeaseSummary[]>([]);
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  // Правила квартири, яких немає в договорі; тварини й реєстрація живуть у f.terms.
  const [rules, setRules] = useState<Values>(() => {
    const d = (property?.details ?? {}) as Values;
    return { children: d.children ?? null, smoking: d.smoking ?? null, max_occupants: d.max_occupants ?? null };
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

  const rent = Number(f.rent) || 0;
  const deposit = Number(f.deposit) || 0;
  const nonCash = f.methods.filter((m) => m !== "cash");

  function payDetails() {
    if (!nonCash.length) return null;
    return { card: f.card || null, iban: f.iban || null, jar_url: f.jar || null, recipient_name: f.recipient || null };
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
      ...(rules as Pick<RentOfferIn, "children" | "smoking" | "max_occupants">),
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
    has("jar", f.jar.trim().length > 10) &&
    (!nonCash.length || f.recipient.trim().length >= 3 || !!stored?.recipient);
  const moneyOk = rentOk && (propose || payOk);
  const next = (i: number, disabled = false) => ({ label: t("next"), disabled, onClick: () => go(i + 1) });

  const payLine = f.methods
    .map((m) => {
      const mask = m === "cash" ? null : storedMask(m);
      return `${k(`ls_pay_${m}`)}${mask && !(m === "card" ? f.card : m === "iban" ? f.iban : f.jar) ? ` ${mask}` : ""}`;
    })
    .join(", ");
  const moneyLine = [
    t("ls_rent_month", { rent: money(rent) }),
    deposit ? t("ro_deposit", { sum: money(deposit) }) : t("ro_no_deposit"),
    offerMode ? null : t("ls_due_line", { day: String(f.dueDay ?? startDay(f.start)) }),
  ]
    .filter(Boolean)
    .join(" · ");

  type LeaseStep = Step & { fields?: string[] };
  const steps: LeaseStep[] = [
    offerMode
      ? {
          key: "dates",
          title: t("ro_step_term_title"),
          text: offer ? undefined : t("ro_hint"),
          fields: ["min_months", "available_from"],
          content: (
            <section className="card">
              <label className="field">
                {t("ro_min_months")}
                <input
                  className="input"
                  inputMode="numeric"
                  placeholder={t("ro_min_none")}
                  value={f.minMonths == null ? "" : String(f.minMonths)}
                  onChange={(e) => set({ minMonths: monthsInput(e.target.value) })}
                />
              </label>
              <p className="hint small">{t("ro_min_hint")}</p>
              <label className="field">
                {t("lst_from")}
                <input className="input" type="date" min={today} value={f.start} onChange={(e) => set({ start: e.target.value || today })} />
              </label>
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
                  <label className="field">
                    {t("ls_start")}
                    <input className="input" type="date" value={f.start} onChange={(e) => set({ start: e.target.value })} />
                  </label>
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
                  <label className="field">
                    {t("ls_months_other")}
                    <input className="input" inputMode="numeric" value={String(f.months)} onChange={(e) => set({ months: monthsInput(e.target.value) ?? 1 })} />
                  </label>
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
      fields: ["rent_amount", "rent_due_day", "deposit_amount", "card", "iban", "jar_url", "recipient_name", "pay_details", "pay_methods"],
      content: (
        <>
          <section className="card">
            <label className="field">
              {t("ls_rent_monthly")}
              <MoneyInput
                value={f.rent}
                placeholder="15 000"
                onChange={(v) => set(f.depositTouched ? { rent: v } : { rent: v, deposit: v })}
              />
            </label>
            <label className="field">
              {t("ls_deposit")}
              <MoneyInput value={f.deposit} placeholder={t("ro_no_deposit")} onChange={(v) => set({ deposit: v, depositTouched: true })} />
            </label>
            {!f.depositTouched && <p className="hint small">{t("ls_deposit_copy_hint")}</p>}
            {!offerMode && (
              <>
                <label className="field">
                  {t("ls_due_day")}
                  <input
                    className="input"
                    inputMode="numeric"
                    value={String(f.dueDay ?? startDay(f.start))}
                    onChange={(e) => {
                      const n = Number(e.target.value.replace(/\D/g, ""));
                      set({ dueDay: n ? Math.min(28, n) : null });
                    }}
                  />
                </label>
                <p className="hint small">{t("ls_due_day_hint")}</p>
              </>
            )}
          </section>
          {!propose && (
            <section className="card">
              <p className="field">{t("ls_pay_how")}</p>
              <ManyOf<Method>
                name={t("ls_pay_how")}
                values={f.methods}
                options={METHODS}
                label={(m) => k(`ls_pay_${m}_short`)}
                onToggle={toggle}
              />
              <p className="hint small">{t("ls_pay_several_hint")}</p>
              {f.methods.includes("card") && (
                <label className="field">
                  {t("ls_card")}
                  <input className="input" inputMode="numeric" autoComplete="off" value={f.card} placeholder={storedMask("card") ?? "0000 0000 0000 0000"} onChange={(e) => set({ card: e.target.value })} />
                </label>
              )}
              {f.methods.includes("iban") && (
                <label className="field">
                  {t("ls_iban")}
                  <input className="input" autoComplete="off" value={f.iban} placeholder={storedMask("iban") ?? "UA…"} onChange={(e) => set({ iban: e.target.value })} />
                </label>
              )}
              {f.methods.includes("jar") && (
                <label className="field">
                  {t("ls_jar")}
                  <input className="input" value={f.jar} placeholder={storedMask("jar") ?? "https://send.monobank.ua/jar/…"} onChange={(e) => set({ jar: e.target.value })} />
                </label>
              )}
              {nonCash.length > 0 && (
                <label className="field">
                  {t("ls_recipient")}
                  <input className="input" value={f.recipient} placeholder={stored?.recipient ?? ""} onChange={(e) => set({ recipient: e.target.value })} />
                </label>
              )}
              {nonCash.some((m) => storedMask(m)) && <p className="hint small">{t("ls_pay_stored_hint")}</p>}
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
        <section className="card">
          <p className="field">{t("ls_visits")}</p>
          <OneOf<number>
            name={t("ls_visits")}
            value={f.terms.visits_notice_hours}
            options={[12, 24, 48]}
            label={(n) => t("ls_hours_n", { n: String(n) })}
            onChange={(n) => term({ visits_notice_hours: n })}
          />
          <p className="field">{t("ls_minor")}</p>
          <OneOf<LeaseTerms["minor_repairs"]>
            name={t("ls_minor")}
            value={f.terms.minor_repairs}
            options={["tenant", "landlord"]}
            label={(v) => k(`ls_side_${v}`)}
            onChange={(v) => term({ minor_repairs: v })}
          />
          <div className="field">
            {t("ls_utilities")}
            <OneOf<LeaseTerms["utilities_payer"]>
name={t("ls_utilities")}
              value={f.terms.utilities_payer}
              options={["tenant_direct", "landlord", "included"]}
              label={(v) => k(`ls_util_${v}`)}
              onChange={(v) => term({ utilities_payer: v })}
            />
          </div>
          {/* Тварини й реєстрація — пункти договору; решта правил (ADR 0033) — лише про квартиру. */}
          {RULE_FIELDS.filter((r) => offerMode || r.key === "pets" || r.key === "residence_registration").map((r) => (
            <div key={r.key} className="rule-field">
              <p className="field">{k(`pf_${r.key}`)}</p>
              <Answer spec={r} value={ruleValue(r.key)} onChange={(v) => setRule(r.key, v)} />
            </div>
          ))}
          <p className="field">{t("ls_early")}</p>
          <OneOf<number>
            name={t("ls_early")}
            value={f.terms.early_termination_notice_days}
            options={[14, 30, 60]}
            label={(n) => t("ls_days_n", { n: String(n) })}
            onChange={(n) => term({ early_termination_notice_days: n })}
          />
          <p className="hint small">{t("ls_rules_fixed_hint")}</p>
        </section>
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
    jar_url: "ls_jar",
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
      <MascotTip>
        <p>{invite.role === "responsible" ? t("ls_invite_tip") : t("ls_invite_tip_co")}</p>
      </MascotTip>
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
          <MascotTip>
            <p>
              {p.role === "responsible"
                ? t("ls_accept_responsible", { name: p.landlord_name ?? "" })
                : t("ls_accept_co", { name: p.landlord_name ?? "" })}
            </p>
          </MascotTip>
          <section className="card">
            <h2>{formatAddress({ street: p.street ?? "", house_number: p.house_number ?? "", apartment: p.apartment })}</h2>
            <p>{t("ls_period", { from: formatDate(p.start_date), to: formatDate(p.end_date) })}</p>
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
              <h3>{t("ls_sec_terms")}</h3>
              <ul className="plain">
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
      <section className="card accent">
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
    <section className="card accent">
      <h2>{t("ls_term_title")}</h2>
      <label className="field">
        {t("ls_term_date")}
        <input
          className="input"
          type="date"
          value={date}
          min={l.termination_earliest ?? undefined}
          max={l.end_date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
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
      <MascotTip>
        <p>{t("nt_tip")}</p>
      </MascotTip>
      <section className="card">
        <div className="field">
          {t("nt_chat")}
          <OneOf<boolean> name={t("nt_chat")} value={p.chat_message ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ chat_message: b })} />
name={t("nt_chat")}
        </div>
        <div className="field">
          {t("nt_lease")}
          <OneOf<boolean> name={t("nt_lease")} value={p.lease_update ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ lease_update: b })} />
name={t("nt_lease")}
        </div>
        <div className="field">
          {t("nt_meters")}
          <OneOf<boolean> name={t("nt_meters")} value={p.meter_reminder ?? true} options={[true, false]} label={(b) => (b ? t("pf_yes") : t("pf_no"))} onChange={(b) => patch({ meter_reminder: b })} />
name={t("nt_meters")}
        </div>
        <div className="field">
          {t("nt_quiet")}
          <div className="pair">
            <label className="field">
              {t("nt_from")}
              <select className="input" value={p.quiet_from ?? 22} onChange={(e) => patch({ quiet_from: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
              </select>
            </label>
            <label className="field">
              {t("nt_to")}
              <select className="input" value={p.quiet_to ?? 8} onChange={(e) => patch({ quiet_to: Number(e.target.value) })}>
                {hours.map((h) => (
                  <option key={h} value={h}>{`${String(h).padStart(2, "0")}:00`}</option>
                ))}
              </select>
            </label>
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

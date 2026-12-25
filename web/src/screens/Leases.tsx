// Оренда (BOT_FLOWS §7, §9): список, нова оренда, запрошення, умови, сповіщення. Картка — LeaseCard.tsx.

import { useEffect, useState } from "react";

import {
  api,
  ApiFailure,
  type ApplicationCard,
  type Invite,
  type InvitePreview,
  type Lease,
  type LeaseConditions,
  type LeaseSummary,
  type LeaseTerms,
  type NotifyPrefs,
  type Property,
  type RentOffer,
} from "../api/client";
import { botLink } from "../config";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { Stepper, type Step } from "./Stepper";
import { confirm, openTelegramLink, type WebApp } from "../telegram";
import { errorCode, errorField, errorText, Field, formatAddress, formatDate, Screen, toast } from "../ui";
import { OneOf } from "../choice";
import {
  blankForm,
  type Form,
  fromDeal,
  fromLease,
  fromOffer,
  isoDate,
  leaseError,
  money,
  monthsInput,
  offerBody,
  offerForm,
  OfferTermFields,
  payDetails,
  PriceFields,
  priceText,
  startDay,
  usePay,
  useRules,
  withPropertyRules,
} from "./TermsForm";

const k = (key: string) => t(key as TextKey);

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

function firstOfNextMonth(): string {
  const d = new Date();
  return isoDate(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

const MONTHS = [6, 11, 12, 24, 35];

/** LSE-NEW / RO-EDIT: слайдер кроків. Той самий для зміни умов і пропозицій орендаря. */
export function LeaseForm({
  property,
  lease,
  onBack,
  onCreated,
  onSaved,
  onOpenLease,
  propose: proposeLease = false,
  application,
  offer,
  offerMode = false,
  canPublish = false,
  onOfferSaved,
}: {
  property?: Property;
  lease?: Lease;
  onBack: () => void;
  onCreated?: (lease: Lease, invite: Invite) => void;
  onSaved?: (lease?: Lease) => void;
  /** Умови квартири (ADR 0027): заготовка нової оренди. */
  offer?: RentOffer | null;
  /** Перше заповнення умов квартири, а не оренда: мінімальний строк і «вільна з» замість дат. */
  offerMode?: boolean;
  /** Власність і анкета готові: умови можна зберегти й одразу опублікувати. */
  canPublish?: boolean;
  onOfferSaved?: (offer: RentOffer, publish: boolean) => Promise<void>;
  /** Об'єкт уже зайнятий — відкрити наявну оренду. */
  onOpenLease?: (id: string) => void;
  /** Орендар пропонує зміни (FR-LSE-10): без реквізитів оплати. */
  propose?: boolean;
  /** Умови, які погоджують у заявці (ADR 0043): куди платити, тут не питаємо. */
  application?: ApplicationCard;
}) {
  const deal = application?.deal;
  // Свою ще не погоджену пропозицію орендар править далі, а не починає з чинних умов.
  const mine = application?.my_role === "tenant" ? (deal?.proposal ?? deal?.now) : deal?.now;
  const propose = proposeLease || !!mine;
  const asks = proposeLease || application?.my_role === "tenant";
  const existing = !!lease || !!mine;
  const today = isoDate(new Date());
  function initial(): Form {
    if (lease) return fromLease(lease);
    if (mine) return fromDeal(mine);
    if (offerMode && property) return offerForm(null, property, today);
    const next = firstOfNextMonth();
    if (offer) return fromOffer(offer, offer.available_from && offer.available_from > next ? offer.available_from : next);
    return blankForm(next);
  }
  const [f, setF] = useState<Form>(() => (existing ? initial() : withPropertyRules(initial(), property, !!offer)));
  // Зміна наявного відкривається з підсумку: олівцем — у потрібний розділ.
  const [at, setAt] = useState(existing ? 3 : 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Незавершені оренди цього об'єкта: другу на те саме не створити (сервер відповість 409).
  const [taken, setTaken] = useState<LeaseSummary[]>([]);
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  const pay = usePay(f, lease?.pay ?? offer?.pay ?? null, set);
  const rules = useRules(f, { all: offerMode, legacyPets: existing, onChange: set });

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
  const rent = Number(f.rent) || 0;
  const deposit = Number(f.deposit) || 0;
  function body(): LeaseConditions {
    return {
      start_date: f.start,
      months: f.months,
      rent_amount: rent,
      rent_due_day: f.dueDay,
      deposit_amount: deposit || null,
      pay_methods: f.methods,
      pay_details: payDetails(f),
      terms: f.terms,
    };
  }

  async function submit(publish = false) {
    setBusy(true);
    setError(null);
    try {
      if (offerMode && property) {
        await onOfferSaved?.(await api.saveRentOffer(property.id, offerBody(f, today)), publish);
      } else if (propose) {
        const terms = { start_date: f.start, months: f.months, rent_amount: rent, rent_due_day: f.dueDay, deposit_amount: deposit || null, terms: f.terms };
        if (application) {
          await api.changeTerms(application.id, terms);
          onSaved?.();
        } else if (lease) onSaved?.(await api.proposeChanges(lease.id, terms));
      } else if (lease) {
        onSaved?.(await api.updateConditions(lease.id, body()));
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

  const moneyOk = rent > 0 && (propose || pay.ok);
  const next = (i: number, disabled = false) => ({ label: t("next"), disabled, onClick: () => go(i + 1) });

  const moneyLine = [...priceText(f), t("ls_due_line", { day: String(f.dueDay ?? startDay(f.start)) })].join(" · ");

  type LeaseStep = Step & { fields?: string[] };
  const all: LeaseStep[] = [
    offerMode
      ? {
          key: "dates",
          title: t("ro_step_term_title"),
          fields: ["min_months", "available_from"],
          content: (
            <section className="card">
              <OfferTermFields f={f} set={set} today={today} />
            </section>
          ),
          action: next(0),
        }
      : {
          key: "dates",
          title: t("ls_step_dates_title"),
          text: existing ? undefined : t("ls_new_hint"),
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
            <PriceFields f={f} set={set} />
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
              {pay.rows}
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
      content: rules.list,
      action: offerMode
        ? {
            label: busy ? t("saving") : t(canPublish ? "lst_publish" : "save"),
            final: true,
            icon: canPublish ? "send" : "check",
            disabled: busy || !moneyOk,
            onClick: () => void submit(canPublish),
            side: canPublish ? { label: t("save"), onClick: () => void submit() } : undefined,
          }
        : next(2),
    },
    {
      key: "confirm",
      title: t(existing ? "ls_step_confirm_edit_title" : "ls_step_confirm_title"),
      content: (
        <section className="card">
          <dl className="summary-list">
            <SummaryRow
              label={t("ls_sec_dates")}
              value={t("ls_summary_dates", { from: formatDate(f.start), n: String(f.months) })}
              onEdit={() => go(0)}
            />
            <SummaryRow label={t("ls_sec_money")} value={moneyLine} onEdit={() => go(1)} />
            {!propose && <SummaryRow label={t("ls_sec_pay")} value={pay.text} onEdit={() => go(1)} />}
            <SummaryRow label={t("ls_sec_terms")} value={t("ls_summary_terms")} onEdit={() => go(2)} />
          </dl>
        </section>
      ),
      action: {
        label: busy ? t("saving") : existing ? t(asks ? "ls_propose_send" : "ls_save") : t("ls_create"),
        final: true,
        icon: existing ? "check" : "send",
        disabled: busy || !moneyOk || !!blocking,
        onClick: () => void submit(),
      },
    },
  ];
  // Умови квартири перевіряти окремим екраном нема потреби: далі вони — звичайна сторінка (RentTerms.tsx).
  const steps = offerMode ? all.slice(0, 3) : all;

  const title = offerMode ? t("ro_title") : asks ? t("ls_propose_title") : existing ? t("ls_edit_title") : t("ls_new_title");
  const where = property ? formatAddress(property) : lease ? leaseAddress(lease) : application ? formatAddress({ ...application.listing, apartment: application.contacts?.apartment }) : undefined;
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
        open={existing}
      />
      {/* Поза слайдером: свайп у шторці не має гортати кроки. */}
      {pay.sheet}
      {rules.sheet}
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

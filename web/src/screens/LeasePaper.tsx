// Чинна оренда й договір на аркушах (ADR 0058, 0060): на першому — найближча оплата, посилання, чат і дзвінок,
// на другому — розділи договору, підписи й сам документ. Розірвання — під аркушем, у шторці.

import { useCallback, useEffect, useMemo, useReducer, useState, type ReactNode } from "react";

import { api, type Charge, type ContractState, type Guide, type Lease, type LeaseOverview, type PaymentsOverview } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon, type IconName } from "../icons";
import { useLiveData, useOnline } from "../live";
import { recall, remember } from "../memory";
import { confirm, type WebApp } from "../telegram";
import { dayMonth, isFresh, markSeen, money, StateLine } from "../sections";
import { Avatar, errorText, formatDate, ScreenEnd, Sheet, toast } from "../ui";
import { Unfold } from "../unfold";
import { downloadContract } from "./Contract";
import { contractSide, leaseHead, LeasePeople, payText, phoneCell, ROLES, useDeskTint } from "./DealPath";
import { termsLines } from "./Leases";
import { GuideFacts } from "./Guide";
import type { LeasePart } from "./LeaseCard";
import { Big, OnlineContext, PaperHead, Row, Sides, type Action, type Cell } from "./Paper";
import { periodText } from "./PaperTerms";

const k = (key: string) => t(key as TextKey);

/** «7 листопада 2027»: строк оренди може бути й через рік. */
export const fullDate = (iso: string) => `${dayMonth(iso)} ${new Date(iso).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv", year: "numeric" })}`;

/** Один аркуш на столі — без стосу під ним. */
export function Desk({ children }: { children: ReactNode }) {
  useDeskTint();
  return (
    <section className="path-desk">
      <div className="path-stack">
        <article className="path-sheet">{children}</article>
      </div>
    </section>
  );
}

// ------------------------------------------------------------ оренда

const isLive = (l: Lease) => l.status === "active" || l.status === "ending";

/** Номер іншої сторони: власникові — з картки орендаря, орендареві — із заявки. */
function usePhone(l: Lease): string | null {
  const { id, my_role: role, application_id: appId } = l;
  const key = `phone:${id}`;
  const [phone, setPhone] = useState<string | null>(recall(key));
  const live = isLive(l);
  useEffect(() => {
    if (!live) return;
    let alive = true;
    const ask =
      role === "landlord"
        ? api.leaseTenant(id).then((x) => x.phone)
        : role === "responsible" && appId
          ? api.application(appId).then((x) => x.contacts?.phone)
          : null;
    // Без номера на аркуші лишається сам чат.
    ask
      ?.then((x) => {
        if (!alive) return;
        remember(key, x);
        setPhone(x ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id, role, appId, live, key]);
  return phone;
}

/** До якого дня оренда або коли вона скінчилась. */
function term(l: Lease): string {
  const date = fullDate(l.termination?.date ?? l.end_date);
  const lead =
    l.status === "cancelled" ? t("lv_cancelled") : l.status === "ended" ? t("lv_ended", { date }) : l.status === "ending" ? t("lv_ending", { date }) : t("lv_until", { date });
  return l.my_role === "co_tenant" ? t("lv_co_tenant", { lead }) : lead;
}

/** Те саме для власника, коротко: «Строк», а під «Орендою» на сторінці квартири — поруч з ім'ям орендаря. */
export const till = (l: Lease): string => (l.status === "ending" ? t("lv_till_ending", { date: fullDate(l.termination?.date ?? l.end_date) }) : term(l));

type Life = LeaseOverview["life"] | undefined;

/** У «Платежах» є справа для мене: підтвердити оплату, розібратись із боргом чи подати показник. */
export const payTask = (life: Life, landlord: boolean): boolean =>
  !!life && (!!life.meters_due || (landlord && (!!life.to_confirm || life.next_charge?.status === "overdue")));

const DUE = { rent: "lp_due_rent", deposit: "lp_due_deposit", utilities: "lp_due_utilities", other: "lp_due_rent" } as const;

/** Рядок аркуша, що веде на інший аркуш. */
function PaperLink({ icon, label, mark, onClick }: { icon: IconName; label: string; mark: boolean; onClick: () => void }) {
  return (
    <button type="button" className="paper-link" onClick={onClick}>
      <Icon name={icon} size={20} />
      <span>{label}</span>
      {mark && <i className="sec-dot" role="img" aria-label={t("sec_new")} />}
      <Icon name="chevron" size={18} />
    </button>
  );
}

/** «Як тут усе працює» від власника: коди й паролі, тож лише тут, на аркуші. Кружок — написано або змінено. */
function GuideFold({ leaseId, version }: { leaseId: string; version: string }) {
  // Вантажимо наперед: розділ розгортається одразу на повну висоту.
  const { data, error } = useLiveData<Guide>(useCallback(() => api.leaseGuide(leaseId), [leaseId]), null, `lease-guide:${leaseId}`);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const key = `${leaseId}:guide`;
  return (
    <Fold
      icon="key"
      label={t("gd_section")}
      end={isFresh(key, version) && <i className="sec-dot" role="img" aria-label={t("sec_new")} />}
      onToggle={() => {
        markSeen(key, version);
        redraw();
      }}
    >
      {data ? <GuideFacts items={data.items} /> : error ? <p className="error">{error}</p> : <div className="skeleton" />}
    </Fold>
  );
}

export function LeasePaper({
  l,
  life,
  moveIn,
  guideAt,
  onChat,
  onPay,
  onSection,
  onMeters,
  onPerson,
}: {
  l: Lease;
  life: Life;
  /** Окремо від `life`: стан при заселенні видно й після завершення оренди. */
  moveIn: LeaseOverview["move_in"];
  guideAt: LeaseOverview["guide_at"];
  onChat: () => void;
  onPay?: (charge: Charge) => void;
  onSection: (section: LeasePart) => void;
  /** Лічильники заповнює власник, тож у нього це окремий рядок (ADR 0061). */
  onMeters: () => void;
  onPerson?: () => void;
}) {
  const live = isLive(l);
  const landlord = l.my_role === "landlord";
  const phone = usePhone(l);
  const online = useOnline(useMemo(() => (live ? () => api.leaseOnline(l.id) : null), [live, l.id]));
  const head = leaseHead(l);
  const waits = landlord && life?.to_confirm && life.to_confirm_amount;
  const charge = life?.next_charge;

  // Кружок: є справа для мене або розділ змінився, відколи його відкривали.
  const version = { payments: life?.last_payment_at ?? "", contract: life?.contract_signed_at ?? "1" };
  const fresh = (section: keyof typeof version) => live && !!life && !!version[section] && isFresh(`${l.id}:${section}`, version[section]);
  const open = (section: keyof typeof version) => {
    markSeen(`${l.id}:${section}`, version[section]);
    onSection(section);
  };
  const task = live && payTask(life, landlord);

  const sum = !live ? null : waits ? (
    <Big small={t("lp_to_confirm")}>{money(waits)}</Big>
  ) : charge ? (
    <Big small={t(charge.status === "overdue" ? "lp_overdue" : DUE[charge.kind], { date: dayMonth(charge.due_date) })} bad={charge.status === "overdue"}>
      {money(charge.remaining)}
    </Big>
  ) : (
    <Big small={life?.next_rent_on ? t("lp_due_rent", { date: dayMonth(life.next_rent_on) }) : t("dp_per_month")}>{money(l.rent_amount)}</Big>
  );
  const acts: Action[] = waits
    ? [{ label: t("lp_see_payment"), icon: "wallet", onClick: () => open("payments") }]
    : live && !landlord && charge && onPay
      ? [{ label: t("pay_pay"), icon: "wallet", onClick: () => onPay(charge) }]
      : [];
  const cells: Cell[] = l.status === "cancelled" ? [] : [{ icon: "chat", label: t("ls_tab_chat"), mark: l.unread, onClick: onChat }, ...phoneCell(phone)];

  return (
    <OnlineContext.Provider value={online ? (landlord ? "tenant" : "landlord") : null}>
      <Desk>
        <PaperHead {...head} sub={landlord ? head.sub : term(l)} kind={t("lp_kind")} onPic={landlord && onPerson ? { name: t("person_title"), go: onPerson } : undefined} />
        {sum}
        <div className="deal-rows">
          {/* У власника в шапці орендар і адреса, тож строк — рядком. */}
          {landlord ? <Row label={isLive(l) ? t("lv_term") : undefined}>{till(l)}</Row> : <LeasePeople l={l} only={l.my_role === "co_tenant" ? undefined : "landlord"} />}
        </div>
        <nav className="paper-folds">
          {l.status !== "cancelled" && <PaperLink icon="wallet" label={t("pay_section")} mark={task || (!landlord && fresh("payments"))} onClick={() => open("payments")} />}
          {landlord && l.status !== "cancelled" && <PaperLink icon="meter" label={t("mt_title")} mark={live && life?.meters === 0} onClick={onMeters} />}
          <PaperLink icon="doc" label={t("ls_tab_contract")} mark={fresh("contract")} onClick={() => open("contract")} />
          {(moveIn || (landlord && live)) && (
            <PaperLink icon="photo" label={t("mi_title")} mark={live && l.my_role === "responsible" && moveIn?.status === "sent"} onClick={() => onSection("move-in")} />
          )}
          {live && !landlord && guideAt && <GuideFold leaseId={l.id} version={guideAt} />}
        </nav>
        <Sides sides={[]} cells={cells} acts={acts} />
      </Desk>
    </OnlineContext.Provider>
  );
}

// ------------------------------------------------------------ договір

/** Розділ договору: рядок на всю ширину паперу, що розгортається на місці. */
export function Fold({
  icon,
  label,
  end,
  start = false,
  onToggle,
  children,
}: {
  icon?: IconName;
  label: string;
  end?: ReactNode;
  start?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(start);
  return (
    <div className="paper-fold">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          onToggle?.();
        }}
      >
        {icon && <Icon name={icon} size={20} />}
        <span>{label}</span>
        {end}
        <Icon name="chevron" size={18} />
      </button>
      <Unfold open={open} className="paper-fold-body">
        {children}
      </Unfold>
    </div>
  );
}

export const Tick = () => (
  <span className="paper-tick" role="img" aria-label={t("pay_c_paid")}>
    <Icon name="check" size={14} />
  </span>
);

export type Planned = NonNullable<PaymentsOverview["schedule"]>[number];
const closed = (x: Planned) => x.status === "paid" || x.status === "waived";

/** Усі місячні плати за договором: оплачені — з галочкою, найближча — жирна. */
function Schedule({ items }: { items: Planned[] }) {
  const now = items.find((x) => !closed(x));
  return (
    <ul className="paper-dues">
      {items.map((x) => (
        <li key={x.period_month} className={closed(x) ? "paid" : `${x === now ? "now" : ""}${x.status === "overdue" ? " bad" : ""}`}>
          <span>{t("lp_due_rent", { date: formatDate(x.due_date) })}</span>
          <i aria-hidden="true" />
          <b>{money(x.amount)}</b>
          {x.status === "paid" ? <Tick /> : <span className="paper-tick empty" role="img" aria-label={k(`pay_c_${x.status}`)} />}
        </li>
      ))}
    </ul>
  );
}

function Payments({ l }: { l: Lease }) {
  const { data } = useLiveData<PaymentsOverview>(useCallback(() => api.payments(l.id), [l.id]), null, `payments:${l.id}`);
  const [open, setOpen] = useState(false);
  const schedule = data?.schedule ?? [];
  const paid = data?.charges.find((c) => c.kind === "deposit")?.status === "paid";
  const monthly = (
    <>
      <span>{t("lp_monthly")}</span>
      <i aria-hidden="true" />
      <b>{money(l.rent_amount)}</b>
    </>
  );
  return (
    <>
      {schedule.length > 0 ? (
        <button type="button" className="paper-line" aria-expanded={open} onClick={() => setOpen(!open)}>
          {monthly}
          <Icon name="chevron" size={16} />
        </button>
      ) : (
        <div className="paper-line">{monthly}</div>
      )}
      <Unfold open={open && schedule.length > 0}>
        <Schedule items={schedule} />
      </Unfold>
      {!!l.deposit_amount && (
        <div className="paper-line">
          <span>{t("lf_deposit")}</span>
          <i aria-hidden="true" />
          <b>{money(l.deposit_amount)}</b>
          {paid && <Tick />}
        </div>
      )}
      <Row label={t("lf_pay")}>{payText(l.pay)}</Row>
    </>
  );
}

export function LeaseContract({
  l,
  contract,
  webApp,
  busy,
  run,
  onOpen,
  onInviteCo,
  onInviteAgain,
  leave,
}: {
  l: Lease;
  contract: ContractState | null;
  webApp: WebApp;
  busy: boolean;
  run: (action: () => Promise<Lease | void>) => Promise<void>;
  /** Переглянути документ. */
  onOpen: () => void;
  onInviteCo?: () => void;
  onInviteAgain?: () => void;
  /** Співмешканець виходить з оренди сам. */
  leave?: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [ending, setEnding] = useState(false);
  const c = contract?.contract;
  const signed = c?.status === "signed";
  const generated = c?.source === "generated";
  const hasTenant = l.members.some((m) => m.role === "responsible");

  async function save() {
    if (!c) return;
    setSaving(true);
    try {
      const note = await downloadContract(webApp, c.id, generated ? "package" : "pdf");
      if (note) toast(note);
    } catch {
      toast(t("ct_err_unavailable"));
    } finally {
      setSaving(false);
    }
  }

  const cells: Cell[] = c?.files_deleted
    ? []
    : [
        ...(hasTenant ? [{ icon: "eye" as const, label: t("lp_view"), onClick: onOpen }] : []),
        ...(signed ? [{ icon: "doc" as const, label: t("ct_download_package"), onClick: () => void (saving || save()) }] : []),
      ];
  // За попередженням договір скінчиться не раніше, ніж сам — розривати вже нічого.
  const until = l.can_terminate && l.termination_earliest && l.termination_earliest < l.end_date ? l.termination_earliest : null;

  return (
    <>
      <Desk>
        <PaperHead {...leaseHead(l)} kind={t("ls_tab_contract")} />
        <div className="deal-rows">
          <Row>{periodText(l.start_date, l.end_date)}</Row>
        </div>
        <div className="paper-folds">
          <Fold icon="wallet" label={t("lp_by_contract")} start>
            {/* Розірвали чи передумали — графік інший. */}
            <Payments key={l.status} l={l} />
          </Fold>
          <Fold icon="list" label={t("ls_terms_title")}>
            <ul className="paper-terms">
              {termsLines(l.terms).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Fold>
          <Fold icon="users" label={t("ls_sec_people")}>
            {l.members.map((m) => (
              <div key={m.user_id} className="person">
                <Avatar userId={m.user_id} name={m.display_name} size={40} />
                <span className="person-body">
                  <b>{m.display_name}</b>
                  <span className="hint small">{k(`ls_member_${m.role}`)}</span>
                </span>
              </div>
            ))}
            {l.pending_invites.map((i) => (
              <p key={i.role} className="hint small">
                {t("ls_pending_invite", { role: k(`ls_member_${i.role}`), date: formatDate(i.expires_at) })}
              </p>
            ))}
            {(onInviteCo || onInviteAgain) && (
              <button type="button" className="link with-icon" disabled={busy} onClick={onInviteAgain ?? onInviteCo}>
                <Icon name="plus" size={18} />
                {t(onInviteAgain ? "ls_invite_again" : "ls_invite_co")}
              </button>
            )}
          </Fold>
        </div>
        {c?.files_deleted ? (
          <p className="deal-note">{t("ct_files_deleted")}</p>
        ) : (
          signed && c?.kept_until && <p className="deal-note">{t("ct_kept_until", { date: formatDate(c.kept_until) })}</p>
        )}
        {/* Підписаний поза Домовиком договір підтверджували цілком — граф для підписів немає. */}
        <Sides sides={contract && signed && generated ? ROLES.map((role) => contractSide(contract, role)) : []} cells={cells} busy={busy} />
      </Desk>

      {l.status === "ending" && l.termination && (
        <>
          <StateLine text={t("ls_term_ending_title", { date: formatDate(l.termination.date) })} tone="action">
            {k(`ls_term_by_${l.termination.by}`)}
            {l.termination.reason && `: «${l.termination.reason}»`}. {t("ls_term_ending_tip")}
          </StateLine>
          {l.termination.by === l.my_role && (
            <button
              type="button"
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
        </>
      )}
      {(until || leave) && (
        <ScreenEnd>
          {leave ?? (
            <button type="button" className="link danger" disabled={busy} onClick={() => setEnding(true)}>
              {t("ls_term_start")}
            </button>
          )}
        </ScreenEnd>
      )}
      {ending && until && <EndSheet l={l} until={until} run={run} onClose={() => setEnding(false)} />}
    </>
  );
}

/** «Розірвати договір?»: з якого дня його вже не буде і що до того дня (FR-LSE-7). */
function EndSheet({ l, until, run, onClose }: { l: Lease; until: string; run: (action: () => Promise<Lease | void>) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet label={t("ls_term_title")} onClose={onClose}>
      {(close) => (
        <>
          <h2>{t("ls_term_title")}</h2>
          <p>{t(l.my_role === "landlord" ? "ls_term_text_landlord" : "ls_term_text_tenant", { date: fullDate(until) })}</p>
          {error && <p className="error">{error}</p>}
          <div className="buttons">
            <button type="button" className="button secondary" disabled={busy} onClick={close}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className="button danger solid"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const next = await api.requestTermination(l.id, until);
                  close();
                  await run(async () => next);
                } catch (e) {
                  setError(errorText(e));
                  setBusy(false);
                }
              }}
            >
              {t("ls_term_send")}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

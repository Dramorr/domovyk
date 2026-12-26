// Шлях оренди (ADR 0043): Заявка → Умови → Договір → Ключі. Кожен етап — аркуш, пройдені
// відгортаються вбік, крапки внизу лише показують прогрес. Однаковий для орендаря й власника.
// Чий хід і відповіді — у графах підпису на самому аркуші (PaperSides, ADR 0044).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Application, ApplicationCard, ContractState, Lease } from "../api/client";
import { t, tn, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { dayMonth, money } from "../sections";
import { useStackHeight } from "../stackHeight";
import { useSwipe } from "../swipe";
import { formatDate, ScatterText } from "../ui";
import { writeSheet } from "../writing";
import { termsLines } from "./Leases";
import { INK_MS, Sides, type Peel, type Role, type Side, type TabAction } from "./PaperSides";

export type PathPage = { title: string; body?: ReactNode };

// Де людина була востаннє: етап змінився — видно, як аркуш відгортається.
const lastAt = new Map<string, number>();

export function DealPath({ id, pages, at, children }: { id: string; pages: PathPage[]; at: number; children?: ReactNode }) {
  // Етап, до якого вже догорнули: новий відкриваємо, коли людина побачила, що в графі написано.
  const [now, setNow] = useState(() => Math.min(lastAt.get(id) ?? at, at));
  const [view, setView] = useState(now);
  const stack = useStackHeight(view);
  // Щойно відкритий етап пишеться на очах; далі аркуш лежить уже написаний.
  const opened = useRef(now);
  useLayoutEffect(() => {
    if (view <= opened.current) return;
    opened.current = view;
    const sheet = stack.current?.children[view];
    if (sheet instanceof HTMLElement) writeSheet(sheet);
  }, [view, stack]);
  useEffect(() => {
    if (now === at) {
      lastAt.set(id, at);
      return;
    }
    const timer = window.setTimeout(() => {
      setNow(at);
      setView(at);
    }, at > now ? INK_MS : 0);
    return () => window.clearTimeout(timer);
  }, [id, at, now]);
  // Вперед за поточний етап і назад за перший гортати нікуди.
  const { shift, handlers } = useSwipe({ next: view < now, prev: view > 0 }, (dir) => setView(view + dir));

  const place = (i: number) => (i < view ? " past" : i === view ? "" : i === view + 1 ? " next" : " far");
  const dragged = (i: number) => {
    if (!shift) return undefined;
    if (shift < 0 && i === view) return { transform: `translateX(${shift}px) rotate(${shift / 70}deg)`, transition: "none" };
    if (shift > 0 && i === view - 1) return { transform: `translateX(calc(-100% - 13px + ${shift}px)) rotate(-2deg)`, transition: "none" };
    return undefined;
  };

  return (
    <>
      <section className="path-desk">
        <div ref={stack} className="path-stack" {...handlers}>
          {pages.map((p, i) => (
            <article
              key={p.title}
              className={`path-sheet${place(i)}${shift < 0 && i === view + 1 && i <= now ? " peek" : ""}`}
              style={{ zIndex: pages.length - i, ...dragged(i) }}
              aria-hidden={i !== view}
              ref={(el) => {
                if (el) el.inert = i !== view;
              }}
            >
              {i <= at && (
                <>
                  <span className="deal-title">{p.title}</span>
                  {p.body}
                </>
              )}
            </article>
          ))}
        </div>
        <ol className="path-dots">
          {pages.map((p, i) => (
            <li key={p.title}>
              <button
                type="button"
                className={`${i <= now ? "done" : ""}${i === view ? " here" : ""}`}
                disabled={i > now}
                aria-label={t("path_step", { n: String(i + 1), of: String(pages.length), title: p.title })}
                aria-current={i === view ? "step" : undefined}
                onClick={() => setView(i)}
              />
            </li>
          ))}
        </ol>
      </section>
      {view !== now && (
        <button type="button" className="button secondary path-back" onClick={() => setView(now)}>
          {t("path_to_now")}
        </button>
      )}
      {/* Не прибираємо, а ховаємо: у договорі людина могла вже щось вписати. */}
      <div hidden={view !== now}>{children}</div>
    </>
  );
}

// ------------------------------------------------------------ вміст аркушів

function Big({ children, small }: { children: ReactNode; small?: string }) {
  return (
    <span className="deal-price">
      <span>{children}</span> {small && <small>{small}</small>}
    </span>
  );
}

/** Рядок без назви (`null`) каже все сам — на всю ширину. */
function Facts({ rows }: { rows: [string | null, ReactNode][] }) {
  return (
    <span className="deal-facts">
      {rows.map(([label, value]) => (label === null ? <b key="-" className="whole">{value}</b> : [<span key={label}>{label}</span>, <b key={`${label}=`}>{value}</b>]))}
    </span>
  );
}

function Action({ icon, label, onClick }: { icon: "edit" | "doc"; label: string; onClick: () => void }) {
  return (
    <div className="deal-actions">
      <button type="button" onClick={onClick}>
        <Icon name={icon} size={20} />
        {label}
      </button>
    </div>
  );
}

/** Умова на папері; запропоновано іншу — стара закреслена, нова поруч. */
function Value({ now, next }: { now: string; next?: string }) {
  if (next === undefined || next === now) return <>{now}</>;
  return (
    <>
      <s>{now}</s> <ins>{next}</ins>
    </>
  );
}

/** «з 05.01.2027 до 04.12.2027». */
export function periodText(from: string, to: string): string {
  return t("dp_period", { from: formatDate(from), to: formatDate(to) });
}

const ROLES: Role[] = ["landlord", "tenant"];

// ------------------------------------------------------------ Заявка

const personTitle = (name: string, age?: number | null) => [name, age != null ? tn("person_age", age) : null].filter(Boolean).join(", ");

/** Та сама заявка, ще не надіслана: ім'я й вік уже вписані, лишилось розповісти про себе. */
export function ApplicationDraft({
  name,
  age,
  landlord,
  text,
  sent,
  busy,
  onText,
  onSend,
}: {
  name: string;
  age: number | null;
  landlord: string;
  text: string;
  /** Надіслано — графа вже підписана. */
  sent: boolean;
  busy: boolean;
  onText: (text: string) => void;
  onSend: (peel: Peel) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // Поле росте разом з текстом (і зі збереженою чернеткою): свого прокручування на аркуші немає.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  return (
    <div className="path-stack">
      <span className="path-sheet next" aria-hidden />
      <span className="path-sheet far" aria-hidden />
      <article className="path-sheet draft">
        <span className="deal-title">{t("path_app")}</span>
        <Big>{personTitle(name, age)}</Big>
        <div className="deal-field">
          <textarea
            ref={field}
            className="deal-write"
            rows={6}
            maxLength={500}
            value={text}
            readOnly={busy}
            aria-label={t("ap_new_placeholder")}
            placeholder=" "
            onChange={(e) => onText(e.target.value)}
          />
          <span className="deal-hint" aria-hidden>
            <ScatterText text={t("ap_new_placeholder")} />
          </span>
        </div>
        <Sides
          busy={busy}
          sides={[
            { role: "landlord", name: landlord, kind: "wait", text: "" },
            { role: "tenant", name: t("dp_you"), kind: "done", text: t("dp_sent"), tabs: sent ? undefined : [{ label: t("dp_send"), onClick: onSend }] },
          ]}
        />
      </article>
    </div>
  );
}

/** Заявку колись погодили — навіть якщо потім хтось не прийшов на огляд. */
const APPROVED = new Set<Application["status"]>(["approved", "showing_scheduled", "showing_done", "no_show", "lease_created"]);

/** Графи заявки: відповідь власника й підпис орендаря. Без дій (`acts`) — лише стани. */
export function applicationSides(card: Application, acts: { approve?: TabAction["onClick"]; decline?: TabAction["onClick"]; withdraw?: TabAction["onClick"] } = {}): Side[] {
  const me: Role = card.my_role === "landlord" ? "landlord" : "tenant";
  const nameOf = (role: Role) => (role === me ? t("dp_you") : card.other.display_name);
  const landlord: Side = { role: "landlord", name: nameOf("landlord"), kind: "wait", text: "" };
  if (APPROVED.has(card.status)) Object.assign(landlord, { kind: "done", text: t("dp_agreed") });
  else if (card.status === "declined") Object.assign(landlord, { kind: "no", text: t("dp_declined") });
  else if (card.status === "expired") landlord.text = t("ap_status_expired");
  else if (card.status === "pending") {
    landlord.text = t(card.viewed ? "dp_seen" : "dp_unseen");
    if (acts.approve && acts.decline)
      landlord.tabs = [
        { label: t("ap_approve"), onClick: acts.approve },
        { label: t("ap_decline"), tone: "no", onClick: acts.decline },
      ];
  }
  const withdrawn = card.status === "withdrawn";
  return [
    landlord,
    {
      role: "tenant",
      name: nameOf("tenant"),
      kind: withdrawn ? "no" : "done",
      text: t(withdrawn ? "ap_status_withdrawn" : "dp_sent"),
      below: card.status === "pending" && acts.withdraw ? { label: t("dp_withdraw"), tone: "no", onClick: acts.withdraw } : undefined,
    },
  ];
}

export function ApplicationPage({ card, sides, busy }: { card: Application; sides: Side[]; busy?: boolean }) {
  const landlord = card.my_role !== "tenant";
  const { display_name: name, age } = card.other;
  const price = money(card.listing.price_amount);
  const rows: [string, ReactNode][] = [[t("dp_sent"), dayMonth(card.created_at)]];
  if (card.status === "pending") rows.push([t("dp_answer_until"), dayMonth(card.expires_at)]);
  if (landlord) rows.push([t("dp_listing_price"), price]);
  return (
    <>
      {landlord ? <Big>{personTitle(name, age)}</Big> : <Big small={t("dp_per_month")}>{price}</Big>}
      <Facts rows={rows} />
      {card.message && (
        <p className="deal-quote">
          <span>«{card.message}»</span>
        </p>
      )}
      <Sides sides={sides} busy={busy} />
    </>
  );
}

// ------------------------------------------------------------ Умови

type Terms = NonNullable<ApplicationCard["deal"]>["now"];
type TermsLike = Omit<Terms, "months" | "deposit_amount"> & { deposit_amount?: number | null };

export function payText(pay: Lease["pay"]): string {
  // Кілька способів (ADR 0028): «на картку **** 1111, готівка · Ірина К.».
  return (
    (pay.methods?.length ? pay.methods : [pay.method])
      .map((m) => {
        const mask = pay.masks?.[m] ?? (m === pay.method ? pay.masked : null);
        return m === "cash" ? t("ls_pay_cash") : `${t(`ls_pay_${m}` as TextKey)}${mask ? ` ${mask}` : ""}`;
      })
      .join(", ") + (pay.recipient ? ` · ${pay.recipient.replace(/ /g, "\u00a0")}` : "")
  );
}

export function TermsPage({
  now,
  next,
  pay,
  sides,
  busy,
  notes = [],
  onInviteCo,
}: {
  now: TermsLike;
  /** Запропоновані зміни: нове видно поруч зі старим. */
  next?: TermsLike | null;
  /** Куди платити, словами. */
  pay: string | null;
  sides: Side[];
  busy?: boolean;
  /** Рядки під умовами: співмешканці, неприйняті запрошення. */
  notes?: string[];
  onInviteCo?: () => void;
}) {
  const lines = termsLines(now.terms);
  const nextLines = next ? termsLines(next.terms) : lines;
  // Змінили самі умови — розгортаємо одразу, щоб не довелось шукати.
  const changed = lines.some((line, i) => line !== nextLines[i]);
  const [open, setOpen] = useState(changed);
  useEffect(() => {
    if (changed) setOpen(true);
  }, [changed]);
  const deposit = (n: number | null | undefined) => (n ? money(n) : t("dp_no_deposit"));
  const due = (x: TermsLike) => t("lf_due_value", { day: String(x.rent_due_day) });
  const period = (x: TermsLike) => periodText(x.start_date, x.end_date);
  return (
    <>
      <Big small={t("dp_per_month")}>
        <Value now={money(now.rent_amount)} next={next ? money(next.rent_amount) : undefined} />
      </Big>
      <Facts
        rows={[
          [null, <Value key="p" now={period(now)} next={next ? period(next) : undefined} />],
          [t("lf_due"), <Value key="d" now={due(now)} next={next ? due(next) : undefined} />],
          [t("lf_deposit"), <Value key="s" now={deposit(now.deposit_amount)} next={next ? deposit(next.deposit_amount) : undefined} />],
        ]}
      />
      <div className="deal-terms">
        <button type="button" className="deal-terms-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t("dp_terms")}
          <Icon name="chevron" size={18} />
        </button>
        {open && (
          <>
            <ul>
              {lines.map((line, i) => (
                <li key={line}>
                  <Value now={line} next={nextLines[i]} />
                </li>
              ))}
              {pay && <li>{t("dp_pay", { how: pay })}</li>}
              {notes.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {onInviteCo && (
              <button type="button" className="link with-icon" onClick={onInviteCo}>
                <Icon name="plus" size={18} />
                {t("ls_invite_co")}
              </button>
            )}
          </>
        )}
      </div>
      <Sides sides={sides} busy={busy} />
    </>
  );
}

type TermsActs = {
  /** Погодити чинні умови або запропоновані зміни. */
  yes?: TabAction["onClick"];
  /** Відхилити запропоновані зміни. */
  no?: TabAction["onClick"];
  /** Змінити чи запропонувати зміни — лише тому, хто зараз може. */
  edit?: () => void;
};

/** Графи умов: хто погодив, хто пропонує зміни, від кого чекаємо відповіді. */
function termsSides(names: Record<Role, string>, me: Role | null, agreed: Record<Role, boolean>, proposedBy: Role | null, acts: TermsActs): Side[] {
  return ROLES.map((role): Side => {
    const mine = role === me;
    const base = { role, name: names[role] };
    const below: TabAction | undefined = mine && acts.edit ? { label: t("ls_edit"), tone: "edit", onClick: acts.edit } : undefined;
    if (proposedBy === role) return { ...base, kind: "swap", text: t("dp_proposed"), below };
    if (!proposedBy && agreed[role]) return { ...base, kind: "done", text: t("dp_agreed"), below };
    const waiting: Side = { ...base, kind: "wait", text: t(proposedBy ? "dp_considers" : "dp_waiting") };
    if (!mine || !acts.yes) return waiting;
    const tabs: TabAction[] = [{ label: t(proposedBy ? "ls_proposal_accept" : "ls_accept_terms"), onClick: acts.yes }];
    if (acts.no) tabs.push({ label: t("ls_proposal_decline"), tone: "no", onClick: acts.no });
    else if (acts.edit) tabs.push({ label: t("dp_edit"), tone: "edit", onClick: acts.edit });
    return { ...waiting, tabs };
  });
}

/** Графи умов у заявці. Чинні умови завжди власникові, тож його згода — вже є. */
export function dealSides(card: ApplicationCard, acts: TermsActs & { setup?: () => void; contract?: TabAction["onClick"] }): Side[] {
  const me: Role = card.my_role === "landlord" ? "landlord" : "tenant";
  const names = { landlord: card.other.display_name, tenant: card.other.display_name, [me]: t("dp_you") };
  if (!card.deal)
    return [
      { role: "landlord", name: names.landlord, kind: "wait", text: t("dp_sets"), tabs: acts.setup && [{ label: t("dp_set_terms"), onClick: acts.setup }] },
      { role: "tenant", name: names.tenant, kind: "wait", text: "" },
    ];
  const agreed = card.deal_turn === "agreed";
  const sides = termsSides(names, me, { landlord: true, tenant: agreed }, card.deal.proposal ? "tenant" : null, acts);
  const landlord = sides[0];
  // Умови погоджено — далі крок власника: договір.
  if (agreed && landlord) {
    if (!acts.contract) sides[0] = { ...landlord, kind: "wait", text: t("dp_prepares") };
    else {
      const tabs: TabAction[] = [{ label: t("ap_to_contract"), onClick: acts.contract }];
      if (acts.edit) tabs.push({ label: t("dp_edit"), tone: "edit", onClick: acts.edit });
      sides[0] = { ...landlord, tabs, below: undefined };
    }
  }
  return sides;
}

function leaseNames(l: Lease): Record<Role, string> {
  const of = (role: Role) => {
    const wanted = role === "tenant" ? "responsible" : "landlord";
    return l.my_role === wanted ? t("dp_you") : (l.members.find((m) => m.role === wanted)?.display_name ?? "—");
  };
  return { landlord: of("landlord"), tenant: of("tenant") };
}

/** Графи умов оренди, створеної без заявки (за запрошенням). */
export function leaseSides(l: Lease, acts: TermsActs): Side[] {
  const me: Role | null = l.my_role === "landlord" ? "landlord" : l.my_role === "responsible" ? "tenant" : null;
  // Далі етапу «Умови» погоджено обома.
  const done = l.status !== "awaiting_tenant" && l.status !== "draft";
  const agreed = { landlord: done || l.agreement.landlord === "agreed", tenant: done || l.agreement.tenant === "agreed" };
  const by = done || !l.proposal ? null : l.proposal.by === "landlord" ? "landlord" : "tenant";
  const sides = termsSides(leaseNames(l), me, agreed, by, acts);
  if (l.members.some((m) => m.role === "responsible")) return sides;
  // Орендаря ще немає: чекаємо, доки відкриють запрошення.
  return sides.map((s) => (s.role === "tenant" ? { ...s, name: "—", kind: "wait", text: t("dp_not_joined") } : s));
}

// ------------------------------------------------------------ Договір

/** Що робить закладка власного кроку: вписати ПІБ, сформувати договір чи підписати. */
export type ContractActs = { name: () => void; generate: TabAction["onClick"]; sign: () => void };

function contractSide(s: ContractState, role: Role, base: Pick<Side, "role" | "name">, acts: ContractActs): Side {
  const party = s.parties.find((p) => p.role === role);
  const mine = !!party?.is_me;
  const live = !!s.contract && ["sent", "partially_signed", "signed"].includes(s.contract.status) && !s.stale;
  const wait = (key: TextKey, tab?: TabAction | false): Side => ({ ...base, kind: "wait", text: t(key), tabs: tab ? [tab] : undefined });
  if (live) {
    const sig = party?.signature?.state;
    if (sig === "accepted") return { ...base, kind: "signed", text: t("ct_sig_accepted") };
    if (sig === "review") return { ...base, kind: "swap", text: t("dp_checking") };
    const sign = mine && s.can_sign && { label: t("dp_sign"), onClick: acts.sign };
    if (sig === "rejected" && !sign) return { ...base, kind: "no", text: t("dp_sig_rejected") };
    return wait("dp_not_signed", sign);
  }
  if (!party?.legal_name) return wait("dp_name_wait", mine && { label: t("dp_name_write"), onClick: acts.name });
  // ПІБ є в обох — договір формує власник.
  if (role === "landlord" && !s.needs_names) return wait("dp_prepares", mine && s.can_generate && { label: t("dp_generate"), onClick: acts.generate });
  return { ...base, kind: "done", text: t("dp_name_done") };
}

export function ContractPage({ l, contract, acts, busy, onOpen }: { l: Lease; contract: ContractState | null; acts: ContractActs; busy?: boolean; onOpen: () => void }) {
  const names = leaseNames(l);
  // Договір, підписаний поза Домовиком, підтверджують цілком — граф для підписів немає.
  const sides = contract && contract.contract?.source !== "uploaded_external" ? ROLES.map((role) => contractSide(contract, role, { role, name: names[role] }, acts)) : [];
  const people = ROLES.flatMap((role): [string, ReactNode][] => {
    const name = contract?.parties.find((p) => p.role === role)?.legal_name;
    return name ? [[t(role === "landlord" ? "dp_landlord" : "dp_tenant"), name]] : [];
  });
  return (
    <>
      <Big small={t("dp_per_month")}>{money(l.rent_amount)}</Big>
      <Facts rows={[[null, periodText(l.start_date, l.end_date)], ...people]} />
      <Sides sides={sides} busy={busy} />
      <Action icon="doc" label={t("dp_open")} onClick={onOpen} />
    </>
  );
}

/** Договір, підписаний поза Домовиком: граф немає, тож чий хід — рядком під аркушем. */
export function externalState(s: ContractState | null): { text: string; tone?: "action" } | null {
  if (s?.contract?.source !== "uploaded_external" || s.lease_status !== "awaiting_signatures") return null;
  if (s.awaiting_my_confirmation) return { text: t("ss_confirm_contract"), tone: "action" };
  return { text: t(s.my_role === "landlord" ? "ss_wait_tenant_confirm" : "ap_wait_landlord") };
}

// ------------------------------------------------------------ Ключі

export function KeysPage({ l }: { l: Lease }) {
  const deposit = l.deposit_amount ?? 0;
  return (
    <>
      <Big>{t("dp_move_in", { date: dayMonth(l.start_date) })}</Big>
      <Facts
        rows={[
          [t("dp_first_pay"), money(l.rent_amount)],
          ...(deposit
            ? ([
                [t("lf_deposit"), money(deposit)],
                [t("dp_total"), money(l.rent_amount + deposit)],
              ] as [string, ReactNode][])
            : []),
        ]}
      />
    </>
  );
}

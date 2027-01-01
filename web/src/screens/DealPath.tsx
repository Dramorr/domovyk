// Шлях оренди (ADR 0043): Заявка → Умови → Договір → Ключі. Кожен етап — аркуш, пройдені
// відгортаються вбік, крапки внизу лише показують прогрес. Однаковий для орендаря й власника.
// Усе потрібне — на самому аркуші: шапка, стани в графах, люди й дії (Paper, ADR 0045).

import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Application, ApplicationCard, ContractState, Lease } from "../api/client";
import { t, tn, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { Facade } from "../facade";
import { dayMonth, money } from "../sections";
import { useStackHeight } from "../stackHeight";
import { pulled, useSwipe } from "../swipe";
import { moveDots } from "../sheetMotion";
import { tintChrome } from "../telegram";
import { Avatar, formatAddress, formatPhone, MeContext, roomsText, ScatterText } from "../ui";
import { writeSheet } from "../writing";
import { PhotoImage } from "./Photos";
import { Big, INK_MS, OnlineContext, PaperHead, People, Row, Sides, type Action, type Cell, type Head, type Role, type Side } from "./Paper";
import { periodText, TermsPage, type Editing } from "./PaperTerms";
import { showingCell } from "./Showings";

export type PathPage = { title: string; /** Рядок над заголовком; без нього — назва етапу. */ kind?: string; /** Збережений стан аркуша: змінився — аркуш пишеться наново. */ mark?: string; body?: ReactNode };

// Де людина була востаннє: етап змінився — видно, як аркуш відгортається.
const lastAt = new Map<string, number>();

/** Сторінка з аркушами — вся в кольорі столу (styles.css), і панелі Telegram теж. */
export function useDeskTint(): void {
  useEffect(() => tintChrome(getComputedStyle(document.documentElement).getPropertyValue("--brand-50").trim()), []);
}

export function DealPath({
  id,
  head,
  other,
  pages,
  at,
  locked = false,
  online = false,
  all,
  children,
}: {
  id: string;
  /** Шапка в усіх аркушів одна: чия квартира або хто орендар. */
  head: Head;
  /** Хто навпроти: на його аватарі крапка, коли він у застосунку. */
  other: Role;
  pages: PathPage[];
  at: number;
  /** Правлять умови — аркуш не гортається. */
  locked?: boolean;
  /** Інша сторона зараз у застосунку. */
  online?: boolean;
  /** «Всі заявки» — одразу під аркушем, на будь-якому етапі. */
  all?: ReactNode;
  children?: ReactNode;
}) {
  // Етап, до якого вже догорнули: новий відкриваємо, коли людина побачила, що в графі написано.
  const [now, setNow] = useState(() => Math.min(lastAt.get(id) ?? at, at));
  const [view, setView] = useState(now);
  const stack = useStackHeight(view);
  // Прийшли сюди від дії, яка веде далі: відповідь пишеться в графі, тоді гортаємо.
  const [arrived] = useState(now < at);
  // Щойно відкритий етап пишеться на очах; далі аркуш лежить уже написаний.
  const opened = useRef(now);
  useLayoutEffect(() => {
    if (view <= opened.current) return;
    opened.current = view;
    const sheet = stack.current?.children[view];
    if (sheet instanceof HTMLElement) writeSheet(sheet);
  }, [view, stack]);
  // Погодили, зберегли, відповіли — аркуш переписується: видно, що дія пройшла (ADR 0050).
  // Веде далі — новий етап і так напишеться сам.
  const marks = useRef<(string | undefined)[]>([]);
  const mark = pages[view]?.mark;
  useLayoutEffect(() => {
    if (locked) return;
    const was = marks.current[view];
    marks.current[view] = mark;
    if (was === undefined || mark === undefined || was === mark || at !== now) return;
    const sheet = stack.current?.children[view];
    if (sheet instanceof HTMLElement) writeSheet(sheet);
  }, [mark, locked, view, at, now, stack]);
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
  // Вперед тягнемо верхній аркуш, назад — попередній: він лежить збоку (.past).
  const { dir, handlers } = useSwipe(
    { next: !locked && view < now, prev: !locked && view > 0 },
    (desk, to) => (to === 1 ? { el: desk.children[view], at: pulled } : { el: desk.children[view - 1], at: (x) => `translateX(calc(-100% - 13px + ${x}px)) rotate(-2deg)` }),
    (to) => setView(view + to),
  );

  const place = (i: number) => (i < view ? " past" : i === view ? "" : i === view + 1 ? " next" : " far");

  const dots = useRef<HTMLOListElement>(null);
  const marked = useRef(view);
  useLayoutEffect(() => {
    if (dots.current && marked.current !== view) moveDots(dots.current, marked.current, view);
    marked.current = view;
  }, [view]);

  useDeskTint();
  return (
    <OnlineContext.Provider value={online ? other : null}>
      <section className="path-desk">
        <div ref={stack} className={`path-stack${arrived ? " arrived" : ""}`} {...handlers}>
          {pages.map((p, i) => (
            <article
              key={p.title}
              className={`path-sheet${place(i)}${dir === 1 && i === view + 1 && i <= now ? " seen-under" : ""}`}
              style={{ zIndex: pages.length - i }}
              aria-hidden={i !== view}
              ref={(el) => {
                if (el) el.inert = i !== view;
              }}
            >
              {i <= at && (
                <>
                  <PaperHead {...head} kind={p.kind ?? p.title} />
                  {p.body}
                </>
              )}
            </article>
          ))}
        </div>
        <ol ref={dots} className="path-dots">
          {pages.map((p, i) => (
            <li key={p.title}>
              <button
                type="button"
                className={`${i <= now ? "done" : ""}${i === view ? " here" : ""}`}
                disabled={i > now || (locked && i !== view)}
                aria-label={t("path_step", { n: String(i + 1), of: String(pages.length), title: p.title })}
                aria-current={i === view ? "step" : undefined}
                onClick={() => setView(i)}
              />
            </li>
          ))}
        </ol>
      </section>
      {!locked && all}
      {view !== now && (
        <button type="button" className="button secondary path-back" onClick={() => setView(now)}>
          {t("path_to_now")}
        </button>
      )}
      {/* Не прибираємо, а ховаємо: у договорі людина могла вже щось вписати. */}
      <div hidden={view !== now}>{children}</div>
    </OnlineContext.Provider>
  );
}

// ------------------------------------------------------------ вміст аркушів

export const ROLES: Role[] = ["landlord", "tenant"];

const personTitle = (name: string, age?: number | null) => [name, age != null ? tn("person_age", age) : null].filter(Boolean).join(", ");

/** Шапка заявки: орендареві — квартира, власникові — людина. */
export function applicationHead(card: Application & Partial<Pick<ApplicationCard, "contacts" | "deal">>, onListing: (listingId: string) => void): Head {
  const { listing, other, contacts: c } = card;
  // Номер квартири, під'їзд і поверх сервер віддає лише після схвалення (правило 9).
  const address = formatAddress({ ...listing, apartment: c?.apartment });
  if (card.my_role !== "tenant")
    return { title: personTitle(other.display_name, other.age), sub: address, face: true, pic: <Avatar userId={other.user_id} version={other.avatar_version} name={other.display_name} size={64} /> };
  // Поки умов немає, ціна — з оголошення; далі вона в умовах і може бути вже інша.
  const where = [c?.entrance ? t("ap_entrance", { n: c.entrance }) : null, c?.floor != null ? t("ap_floor", { n: String(c.floor) }) : null];
  return {
    title: address,
    sub: [roomsText(listing.rooms), ...(card.deal || card.lease_id ? where : [`${money(listing.price_amount)} ${t("dp_per_month")}`])].filter(Boolean).join(", "),
    pic: listing.cover_photo_id ? (
      <PhotoImage src={{ kind: "listing", id: listing.listing_id }} photo={{ id: listing.cover_photo_id, position: 0, width: 3, height: 4 }} mode="cover" />
    ) : (
      <Facade id={listing.listing_id} house={false} />
    ),
    onPic: { name: t("lst_title"), go: () => onListing(listing.listing_id) },
  };
}

/** Шапка оренди, що не виросла із заявки (за запрошенням). */
export function leaseHead(l: Lease): Head {
  const address = formatAddress(l);
  const tenant = l.my_role === "landlord" ? l.members.find((m) => m.role === "responsible") : null;
  if (tenant) return { title: tenant.display_name, sub: address, face: true, pic: <Avatar userId={tenant.user_id} name={tenant.display_name} size={64} /> };
  return { title: address, pic: <Facade id={l.property_id} house={false} /> };
}

// ------------------------------------------------------------ Заявка

/** Та сама заявка, ще не надіслана: ім'я й вік уже вписані, лишилось розповісти про себе. */
export function ApplicationDraft({
  name,
  age,
  text,
  sent,
  busy,
  onText,
  onSend,
}: {
  name: string;
  age: number | null;
  text: string;
  /** Надіслано — графа вже підписана. */
  sent: boolean;
  busy: boolean;
  onText: (text: string) => void;
  onSend: () => void;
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
        <PaperHead kind={t("path_app")} title={personTitle(name, age)} />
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
            { role: "landlord", kind: "wait", text: "" },
            { role: "tenant", kind: "done", text: t("dp_sent"), acts: sent ? undefined : [{ label: t("dp_send"), icon: "send", onClick: onSend }] },
          ]}
        />
      </article>
    </div>
  );
}

/** Заявку колись погодили — навіть якщо потім хтось не прийшов на огляд. */
const APPROVED = new Set<Application["status"]>(["approved", "showing_scheduled", "showing_done", "no_show", "lease_created"]);

/** Графи заявки: відповідь власника й підпис орендаря. Без дій (`acts`) — лише стани. */
export function applicationSides(card: Application, acts: { approve?: () => void; decline?: () => void } = {}): Side[] {
  const landlord: Side = { role: "landlord", kind: "wait", text: "" };
  if (APPROVED.has(card.status)) Object.assign(landlord, { kind: "done", text: t("dp_agreed") });
  else if (card.status === "declined") Object.assign(landlord, { kind: "no", text: t("dp_declined") });
  else if (card.status === "expired") landlord.text = t("ap_status_expired");
  else if (card.status === "pending") {
    landlord.text = t(card.viewed ? "dp_seen" : "dp_unseen");
    if (acts.approve && acts.decline)
      landlord.acts = [
        { label: t("ap_approve"), icon: "check", onClick: acts.approve },
        { label: t("ap_decline"), icon: "close", tone: "no", onClick: acts.decline },
      ];
  }
  const withdrawn = card.status === "withdrawn";
  return [landlord, { role: "tenant", kind: withdrawn ? "no" : "done", text: t(withdrawn ? "ap_status_withdrawn" : "dp_sent") }];
}

/** «Заявка · 26 грудня». */
export function applicationKind(card: Application): string {
  return `${t("path_app")} · ${dayMonth(card.created_at)}`;
}

/** Обидві сторони заявки. Власникові — ні: себе він знає, а орендар — у шапці аркуша. */
export function ApplicationPeople({ card }: { card: Application }) {
  const me = useContext(MeContext);
  return card.my_role === "tenant" ? <People landlord={card.other} tenant={me} /> : null;
}

/** Сторони оренди; у договорі — під повними іменами, щойно їх вписано. */
export function LeasePeople({ l, contract, only }: { l: Lease; contract?: ContractState | null; /** Лише ця сторона: себе людина знає. */ only?: Role }) {
  const of = (role: Role) => {
    const p = l.members.find((m) => m.role === (role === "landlord" ? "landlord" : "responsible"));
    return p && { ...p, legal_name: contract?.parties.find((x) => x.role === role)?.legal_name };
  };
  return <People landlord={only !== "tenant" ? of("landlord") : null} tenant={only !== "landlord" ? of("tenant") : null} />;
}

export function ApplicationPage({ card, sides, busy }: { card: Application; sides: Side[]; busy?: boolean }) {
  return (
    <>
      {card.my_role === "tenant" && (
        <div className="deal-rows">
          <ApplicationPeople card={card} />
        </div>
      )}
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

type TermsActs = {
  /** Погодити чинні умови або запропоновані зміни. */
  yes?: () => void;
  /** Відхилити запропоновані зміни. */
  no?: () => void;
  /** Змінити чи запропонувати зміни — лише тому, хто зараз може. */
  edit?: () => void;
  /** Уже змінює на аркуші: відповідь — надіслати чи скасувати. */
  editing?: { label: string; ready: boolean; save: () => void; cancel: () => void };
};

/** Графи умов: хто погодив, хто пропонує зміни, від кого чекаємо відповіді. */
function termsSides(me: Role | null, agreed: Record<Role, boolean>, proposedBy: Role | null, acts: TermsActs): Side[] {
  const edit: Action | undefined = acts.edit && { label: t("dp_edit"), icon: "pen", tone: "quiet", onClick: acts.edit };
  return ROLES.map((role): Side => {
    const mine = role === me;
    const also = mine ? edit : undefined;
    if (mine && acts.editing)
      return {
        role,
        kind: "wait",
        text: "",
        acts: [
          { label: acts.editing.label, icon: "check", disabled: !acts.editing.ready, onClick: acts.editing.save },
          { label: t("cancel"), icon: "close", tone: "quiet", onClick: acts.editing.cancel },
        ],
      };
    if (proposedBy === role) return { role, kind: "swap", text: t(mine ? "dp_proposing" : "dp_proposed"), also };
    if (!proposedBy && agreed[role]) return { role, kind: "done", text: t("dp_agreed"), also };
    const waiting: Side = { role, kind: "wait", text: t(proposedBy ? "dp_considers" : "dp_waiting") };
    if (!mine || !acts.yes) return waiting;
    const answers: Action[] = [{ label: t(proposedBy ? "ls_proposal_accept" : "ls_accept_terms"), icon: "check", onClick: acts.yes }];
    if (acts.no) answers.push({ label: t("ls_proposal_decline"), icon: "close", tone: "no", onClick: acts.no });
    else if (edit) answers.push(edit);
    return { ...waiting, acts: answers };
  });
}

/** Графи умов у заявці. Чинні умови завжди власникові, тож його згода — вже є. */
export function dealSides(card: ApplicationCard, acts: TermsActs & { setup?: () => void; contract?: () => void }): Side[] {
  if (!card.deal)
    return [
      { role: "landlord", kind: "wait", text: t("dp_sets"), acts: acts.setup && [{ label: t("dp_set_terms"), icon: "pen", onClick: acts.setup }] },
      { role: "tenant", kind: "wait", text: "" },
    ];
  const agreed = card.deal_turn === "agreed";
  const sides = termsSides(card.my_role === "landlord" ? "landlord" : "tenant", { landlord: true, tenant: agreed }, card.deal.proposal ? "tenant" : null, acts);
  const landlord = sides[0];
  // Умови погоджено — далі крок власника: договір. Доти він може обирати між кількома людьми.
  if (agreed && landlord && !landlord.acts) {
    if (card.my_role === "tenant") sides[0] = { ...landlord, kind: "wait", text: t("dp_choosing") };
    else if (acts.contract) sides[0] = { ...landlord, acts: [{ label: t("ap_to_contract"), icon: "doc", onClick: acts.contract }, ...(landlord.also ? [landlord.also] : [])], also: undefined };
  }
  return sides;
}

/** Що зі сторін умов може зробити саме той, хто дивиться. */
export function dealMoves(card: ApplicationCard) {
  const { deal, deal_turn: turn } = card;
  const landlord = card.my_role === "landlord";
  const answers = landlord && turn === "landlord" && !!deal?.proposed_at;
  return {
    yes: answers || (!landlord && turn === "tenant" && !!deal),
    no: answers,
    edit: !!deal && (!landlord || !deal.proposal),
    setup: landlord && turn === "setup",
    contract: card.can_create_lease,
  };
}

/** Рядок «Огляд, Чат, Дзвінок» унизу аркуша. */
export function contactCells(
  card: ApplicationCard | null,
  { onShowing, chat }: { onShowing: () => void; chat: { unread: number; open: () => void } | null },
): Cell[] {
  const showing = card && showingCell(card);
  const phone = card?.contacts?.phone;
  return [
    ...(showing ? [{ icon: "calendar" as const, ...showing, onClick: onShowing }] : []),
    ...(chat ? [{ icon: "chat" as const, label: t("ls_tab_chat"), mark: chat.unread, onClick: chat.open }] : []),
    ...phoneCell(phone),
  ];
}

export function phoneCell(phone: string | null | undefined): Cell[] {
  return phone ? [{ icon: "phone", label: t("ap_call"), name: t("person_call", { phone: formatPhone(phone) }), href: `tel:${phone}` }] : [];
}

/** Аркуш «Умови» заявки. */
export function DealPage({ card, sides, cells, busy, edit }: { card: ApplicationCard; sides: Side[]; cells: Cell[]; busy?: boolean; edit?: Editing | null }) {
  const { deal } = card;
  if (!deal)
    return (
      <>
        <p className="deal-quote">
          <span>{t("ap_no_terms")}</span>
        </p>
        <Sides sides={sides} cells={cells} busy={busy} />
      </>
    );
  return (
    <TermsPage
      now={(!deal.proposal && deal.before) || deal.now}
      next={deal.proposal ?? deal.now}
      news={(card.my_role === "landlord" ? deal.proposal : deal.before) && `terms:${card.id}`}
      pay={deal.pay ? payText(deal.pay) : null}
      people={<ApplicationPeople card={card} />}
      sides={sides}
      cells={cells}
      busy={busy}
      edit={edit}
    />
  );
}

/** Графи умов оренди, створеної без заявки (за запрошенням). */
export function leaseSides(l: Lease, acts: TermsActs): Side[] {
  const me: Role | null = l.my_role === "landlord" ? "landlord" : l.my_role === "responsible" ? "tenant" : null;
  // Далі етапу «Умови» погоджено обома.
  const done = l.status !== "awaiting_tenant" && l.status !== "draft";
  const agreed = { landlord: done || l.agreement.landlord === "agreed", tenant: done || l.agreement.tenant === "agreed" };
  const by = done || !l.proposal ? null : l.proposal.by === "landlord" ? "landlord" : "tenant";
  const sides = termsSides(me, agreed, by, acts);
  if (l.members.some((m) => m.role === "responsible")) return sides;
  // Орендаря ще немає: чекаємо, доки відкриють запрошення.
  return sides.map((s) => (s.role === "tenant" ? { ...s, kind: "wait", text: t("dp_not_joined") } : s));
}

// ------------------------------------------------------------ Договір

/** Власний крок договору: вписати ПІБ, сформувати чи підписати. */
export type ContractActs = { generate: () => void; sign: () => void };

export function contractSide(s: ContractState, role: Role, acts?: ContractActs): Side {
  const party = s.parties.find((p) => p.role === role);
  const mine = !!party?.is_me;
  const live = !!s.contract && ["sent", "partially_signed", "signed"].includes(s.contract.status) && !s.stale;
  const wait = (key: TextKey, act?: Action | false): Side => ({ role, kind: "wait", text: t(key), acts: act ? [act] : undefined });
  if (live) {
    const sig = party?.signature?.state;
    if (sig === "accepted") return { role, kind: "done", text: t("dp_signed") };
    if (sig === "review") return { role, kind: "swap", text: t("dp_checking") };
    const sign: Action | false = !!acts && mine && s.can_sign && { label: t("dp_sign"), icon: "pen", onClick: acts.sign };
    if (sig === "rejected" && !sign) return { role, kind: "no", text: t("dp_sig_rejected") };
    return wait("dp_not_signed", sign);
  }
  if (!party?.legal_name) return wait("dp_name_wait");
  // ПІБ є в обох — договір формує власник.
  if (role === "landlord" && !s.needs_names) return wait("dp_prepares", !!acts && mine && s.can_generate && { label: t("dp_generate"), icon: "doc", onClick: acts.generate });
  return { role, kind: "done", text: t("dp_name_done") };
}

export function ContractPage({
  l,
  contract,
  acts,
  cells,
  busy,
  onOpen,
}: {
  l: Lease;
  contract: ContractState | null;
  acts: ContractActs;
  cells?: Cell[];
  busy?: boolean;
  onOpen: () => void;
}) {
  // Договір, підписаний поза Домовиком, підтверджують цілком — граф для підписів немає.
  const sides = contract && contract.contract?.source !== "uploaded_external" ? ROLES.map((role) => contractSide(contract, role, acts)) : [];
  return (
    <>
      <Big small={t("dp_per_month")}>{money(l.rent_amount)}</Big>
      <div className="deal-rows">
        <LeasePeople l={l} contract={contract} />
        <Row>{periodText(l.start_date, l.end_date)}</Row>
      </div>
      {/* Сам документ: спершу читають, тоді підписують. */}
      <button type="button" className="deal-paper" onClick={onOpen}>
        <Icon name="doc" size={20} />
        <span>{t("ls_tab_contract")}</span>
        <Icon name="chevron" size={18} />
      </button>
      <Sides sides={sides} cells={cells} busy={busy} />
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

export function KeysPage({ l, cells }: { l: Lease; cells?: Cell[] }) {
  const deposit = l.deposit_amount ?? 0;
  return (
    <>
      <Big>{t("dp_move_in", { date: dayMonth(l.start_date) })}</Big>
      <div className="deal-rows">
        <Row label={t("dp_first_pay")}>{money(l.rent_amount)}</Row>
        {!!deposit && <Row label={t("lf_deposit")}>{money(deposit)}</Row>}
        {!!deposit && <Row label={t("dp_total")}>{money(l.rent_amount + deposit)}</Row>}
      </div>
      <Sides sides={[]} cells={cells} />
    </>
  );
}

// Шлях оренди (ADR 0043): Заявка → Умови → Договір → Ключі. Кожен етап — аркуш, пройдені
// відгортаються вбік, крапки внизу лише показують прогрес. Однаковий для орендаря й власника.
// Чий хід і кнопка цього етапу — під аркушами (`children`).

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

import type { ApplicationCard, ContractState, Lease } from "../api/client";
import { t, tn, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { dayMonth, money } from "../sections";
import { ScatterText } from "../ui";
import { termsLines } from "./Leases";

export type PathPage = { title: string; body?: ReactNode };

/** Далі, ніж на стільки, — це вже «перегорнути», а не випадковий рух. */
const SWIPE_PX = 50;

// Де людина була востаннє: етап змінився — видно, як аркуш відгортається.
const lastAt = new Map<string, number>();

export function DealPath({ id, pages, at, children }: { id: string; pages: PathPage[]; at: number; children?: ReactNode }) {
  const [view, setView] = useState(() => Math.min(lastAt.get(id) ?? at, at));
  const [shift, setShift] = useState<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    lastAt.set(id, at);
    setView(at);
  }, [id, at]);

  function move(e: PointerEvent<HTMLDivElement>) {
    if (!start.current) return;
    const x = e.clientX - start.current.x;
    if (shift === null) {
      const y = e.clientY - start.current.y;
      if (Math.abs(x) < 10 || Math.abs(x) < Math.abs(y)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    // Вперед за поточний етап і назад за перший гортати нікуди.
    setShift(x < 0 ? (view < at ? x : 0) : view > 0 ? x : 0);
  }
  function drop(turn: boolean) {
    start.current = null;
    if (turn && shift !== null && Math.abs(shift) > SWIPE_PX) setView(shift < 0 ? view + 1 : view - 1);
    setShift(null);
  }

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
        <div
          className="path-stack"
          onPointerDown={(e) => {
            if (e.isPrimary) start.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerMove={move}
          onPointerUp={() => drop(true)}
          onPointerCancel={() => drop(false)}
        >
          {pages.map((p, i) => (
            <article
              key={p.title}
              className={`path-sheet${place(i)}`}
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
                className={`${i <= at ? "done" : ""}${i === view ? " here" : ""}`}
                disabled={i > at}
                aria-label={t("path_step", { n: String(i + 1), of: String(pages.length), title: p.title })}
                aria-current={i === view ? "step" : undefined}
                onClick={() => setView(i)}
              />
            </li>
          ))}
        </ol>
      </section>
      {view !== at && (
        <button type="button" className="button secondary path-back" onClick={() => setView(at)}>
          {t("path_to_now")}
        </button>
      )}
      {/* Не прибираємо, а ховаємо: у договорі людина могла вже щось вписати. */}
      <div hidden={view !== at}>{children}</div>
    </>
  );
}

// ------------------------------------------------------------ вміст аркушів

type SideState = "empty" | "mine" | "agreed" | "proposed" | "signed" | "review" | "rejected";
type Role = "landlord" | "tenant";
export type Side = { role: Role; name: string; state: SideState; text: string };

/** Розчерк — умовний малюнок, не справжній підпис. */
const SCRIBBLE = {
  landlord: "M4 24c6-14 12-20 15-17s-7 18-3 19 9-13 13-13-2 11 2 11 6-10 10-10 0 9 4 9 8-8 13-9 14-1 30-5",
  tenant: "M6 12c8-8 18-8 17-1S9 25 12 27s14-16 19-16-5 13 0 13 7-12 11-12-1 10 4 10 8-7 12-7 12 3 29-3",
};

function Big({ children, small }: { children: ReactNode; small?: string }) {
  return (
    <span className="deal-price">
      {children} {small && <small>{small}</small>}
    </span>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <span className="deal-facts">
      {rows.map(([label, value]) => [<span key={label}>{label}</span>, <b key={`${label}=`}>{value}</b>])}
    </span>
  );
}

function Sides({ sides }: { sides: Side[] }) {
  if (sides.length === 0) return null;
  return (
    <span className="deal-sides">
      {sides.map((s) => (
        <span key={s.role} className={`deal-side ${s.state}`}>
          <span className="deal-role">{t(s.role === "landlord" ? "dp_landlord" : "dp_tenant")}</span>
          <span className="deal-mark" aria-hidden>
            {s.state === "agreed" && <Icon name="check" size={26} />}
            {s.state === "mine" && <Icon name="pen" size={22} />}
            {s.state === "proposed" && <Icon name="swap" size={22} />}
            {(s.state === "signed" || s.state === "review") && (
              <svg viewBox="0 0 96 32">
                <path d={SCRIBBLE[s.role]} />
              </svg>
            )}
          </span>
          <b>{s.name}</b>
          <span className="deal-state">{s.text}</span>
        </span>
      ))}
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

/** «05.01.27 – 04.12.27»: коротко, щоб строк уміщався в один рядок. */
function periodText(from: string, to: string): string {
  const short = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
  return `${short(from)} – ${short(to)}`.replace(/ /g, "\u00a0");
}

const other = (role: Role): Role => (role === "landlord" ? "tenant" : "landlord");
const both = (one: Side, two: Side): Side[] => (one.role === "landlord" ? [one, two] : [two, one]);

// ------------------------------------------------------------ Заявка

const personTitle = (name: string, age?: number | null) => [name, age != null ? tn("person_age", age) : null].filter(Boolean).join(", ");

/** Та сама заявка, ще не надіслана: ім'я й вік уже вписані, лишилось розповісти про себе. */
export function ApplicationDraft({
  name,
  age,
  landlord,
  text,
  onText,
}: {
  name: string;
  age: number | null;
  landlord: string;
  text: string;
  onText: (text: string) => void;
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
            aria-label={t("ap_new_placeholder")}
            placeholder=" "
            onChange={(e) => onText(e.target.value)}
          />
          <span className="deal-hint" aria-hidden>
            <ScatterText text={t("ap_new_placeholder")} />
          </span>
        </div>
        <Sides
          sides={[
            { role: "landlord", name: landlord, state: "empty", text: "" },
            { role: "tenant", name: t("dp_you"), state: "mine", text: t("dp_mine") },
          ]}
        />
      </article>
    </div>
  );
}

export function ApplicationPage({ card }: { card: ApplicationCard }) {
  const me: Role = card.my_role === "landlord" ? "landlord" : "tenant";
  const { display_name: name, age } = card.other;
  const price = money(card.listing.price_amount);
  const rows: [string, ReactNode][] = [[t("dp_sent"), dayMonth(card.created_at)]];
  if (card.status === "pending") rows.push([t("dp_answer_until"), dayMonth(card.expires_at)]);
  if (me === "landlord") rows.push([t("dp_listing_price"), price]);
  const nameOf = (role: Role) => (role === me ? t("dp_you") : name);
  const answered = card.contacts != null;
  const landlord: Side = {
    role: "landlord",
    name: nameOf("landlord"),
    state: answered ? "agreed" : me === "landlord" ? "mine" : "empty",
    text: t(answered ? "dp_agreed" : me === "landlord" ? "dp_mine" : "dp_waiting"),
  };
  const tenant: Side = { role: "tenant", name: nameOf("tenant"), state: "agreed", text: t("dp_side_sent") };
  return (
    <>
      {me === "landlord" ? <Big>{personTitle(name, age)}</Big> : <Big small={t("dp_per_month")}>{price}</Big>}
      <Facts rows={rows} />
      {card.message && <p className="deal-quote">«{card.message}»</p>}
      {/* Закриту заявку вже ніхто не погоджує. */}
      {(answered || card.status === "pending") && <Sides sides={[landlord, tenant]} />}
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
  notes = [],
  onEdit,
  onInviteCo,
}: {
  now: TermsLike;
  /** Запропоновані зміни: нове видно поруч зі старим. */
  next?: TermsLike | null;
  /** Куди платити, словами. */
  pay: string | null;
  sides: Side[];
  /** Рядки під умовами: співмешканці, неприйняті запрошення. */
  notes?: string[];
  /** Змінити чи запропонувати зміни — лише тому, хто зараз може. */
  onEdit?: () => void;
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
          [t("lf_period"), <Value key="p" now={period(now)} next={next ? period(next) : undefined} />],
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
      <Sides sides={sides} />
      {onEdit && <Action icon="edit" label={t("ls_edit")} onClick={onEdit} />}
    </>
  );
}

/** Хто погодив умови заявки. Чинні умови завжди власникові, тож його згода — вже є. */
export function dealSides(card: ApplicationCard): Side[] {
  const me: Role = card.my_role === "landlord" ? "landlord" : "tenant";
  const nameOf = (role: Role) => (role === me ? t("dp_you") : card.other.display_name);
  const asked = (role: Role): Side => ({ role, name: nameOf(role), state: role === me ? "mine" : "empty", text: t(role === me ? "dp_mine" : "dp_waiting") });
  const agreed = (role: Role): Side => ({ role, name: nameOf(role), state: "agreed", text: t("dp_agreed") });
  if (card.deal?.proposal) return both(asked("landlord"), { role: "tenant", name: nameOf("tenant"), state: "proposed", text: t("dp_proposed") });
  return both(agreed("landlord"), card.deal_turn === "agreed" ? agreed("tenant") : asked("tenant"));
}

function leaseNames(l: Lease): Record<Role, string> {
  const of = (role: Role) => {
    const wanted = role === "tenant" ? "responsible" : "landlord";
    return l.my_role === wanted ? t("dp_you") : (l.members.find((m) => m.role === wanted)?.display_name ?? "—");
  };
  return { landlord: of("landlord"), tenant: of("tenant") };
}

/** Хто погодив умови оренди, створеної без заявки (за запрошенням). */
export function leaseSides(l: Lease): Side[] {
  const names = leaseNames(l);
  // Далі етапу «Умови» погоджено обома.
  const done = l.status !== "awaiting_tenant" && l.status !== "draft";
  const side = (role: Role): Side => {
    const me = l.my_role === (role === "tenant" ? "responsible" : "landlord");
    if (!done && l.proposal && (l.proposal.by === "landlord") === (role === "landlord")) return { role, name: names[role], state: "proposed", text: t("dp_proposed") };
    if (done || (l.agreement[role] === "agreed" && !l.proposal)) return { role, name: names[role], state: "agreed", text: t("dp_agreed") };
    return { role, name: names[role], state: me ? "mine" : "empty", text: t(me ? "dp_mine" : "dp_waiting") };
  };
  return [side("landlord"), side(other("landlord"))];
}

// ------------------------------------------------------------ Договір

const SIGNATURE: Record<"none" | "accepted" | "review" | "rejected", SideState> = {
  none: "empty",
  accepted: "signed",
  review: "review",
  rejected: "rejected",
};

export function ContractPage({ l, contract, onOpen }: { l: Lease; contract: ContractState | null; onOpen: () => void }) {
  const names = leaseNames(l);
  const party = (role: Role) => contract?.parties.find((p) => p.role === role);
  const side = (role: Role): Side => {
    const sig = party(role)?.signature?.state ?? "none";
    const mine = sig === "none" && !!contract?.can_sign && !!party(role)?.is_me;
    return { role, name: names[role], state: mine ? "mine" : (SIGNATURE[sig as keyof typeof SIGNATURE] ?? "empty"), text: mine ? t("dp_mine") : t(`ct_sig_${sig}` as TextKey) };
  };
  // Договір, підписаний поза Домовиком, підтверджують цілком — місць для підписів немає.
  const sides = contract && contract.contract?.source !== "uploaded_external" ? [side("landlord"), side("tenant")] : [];
  const people = (["landlord", "tenant"] as const).flatMap((role): [string, ReactNode][] => {
    const name = party(role)?.legal_name;
    return name ? [[t(role === "landlord" ? "dp_landlord" : "dp_tenant"), name]] : [];
  });
  return (
    <>
      <Big small={t("dp_per_month")}>{money(l.rent_amount)}</Big>
      <Facts rows={[[t("lf_period"), periodText(l.start_date, l.end_date)], ...people]} />
      <Sides sides={sides} />
      <Action icon="doc" label={t("dp_open")} onClick={onOpen} />
    </>
  );
}

/** Чий хід з договором — одним рядком. */
export function contractState(s: ContractState | null): { text: string; tone?: "action" } {
  if (!s) return { text: t("dp_title") };
  const landlord = s.my_role === "landlord";
  const role = (tenant: TextKey, owner: TextKey) => t(landlord ? tenant : owner);
  const me = s.parties.find((p) => p.is_me);
  const c = s.contract;
  const live = c && ["sent", "partially_signed"].includes(c.status) && !s.stale;
  if (live && c.source === "uploaded_external")
    return s.awaiting_my_confirmation ? { text: t("ss_confirm_contract"), tone: "action" } : { text: role("ss_wait_tenant_confirm", "ap_wait_landlord") };
  if (live) {
    if (s.can_sign) return { text: t("ss_sign_contract"), tone: "action" };
    if (me?.signature?.state === "review") return { text: t("ss_sign_review") };
    return { text: role("ss_wait_tenant_sign", "ss_wait_landlord_sign") };
  }
  if (me && !me.legal_name) return { text: t("ss_my_name"), tone: "action" };
  if (s.needs_names) return { text: role("ss_wait_tenant_name", "ss_wait_landlord_name") };
  return s.can_generate ? { text: t("ss_make_contract"), tone: "action" } : { text: t("ap_wait_landlord") };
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

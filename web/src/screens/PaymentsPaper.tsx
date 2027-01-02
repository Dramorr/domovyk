// «Платежі» на аркуші (ADR 0060): місяць заголовком, оренда й «Комуналка» — одним списком, сплачені
// місяці згорнуті. Суми комуналки — орієнтовні, галочка лише там, де оплату підтверджено.

import { useCallback, useState, type ReactNode } from "react";

import { api, type Charge, type Lease, type Meter, type MetersOverview, type PaymentItem, type PaymentsOverview } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { dayMonth, money } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { formatDate, formatDateTime, Sheet, SheetHead } from "../ui";
import { Unfold } from "../unfold";
import { leaseHead } from "./DealPath";
import { Desk, Fold, Tick, type Planned } from "./LeasePaper";
import { leaseAddress } from "./Leases";
import { meterName, num, ReadingSheet } from "./Meters";
import { PaperHead, Sides, type Action, type Cell } from "./Paper";
import { monthLabel, payError, periodLabel, PaySheet, ReceiptSheet, UtilitySheet } from "./Payments";
import { dayOf } from "./ShowingDays";

const k = (key: string) => t(key as TextKey);
const firstDay = (iso: string) => `${iso.slice(0, 7)}-01`;
const monthTitle = (iso: string) => monthLabel(iso).replace(/^./, (c) => c.toUpperCase());
const about = (sum: number) => (sum ? `≈ ${money(Math.round(sum))}` : money(0));
const settled = (status: Charge["status"]) => status === "paid" || status === "waived";
const WAITS: PaymentItem["status"][] = ["pending_landlord", "auto_accepted"];

// ------------------------------------------------------------ місяці

/** Лічильник у місяці: скільки спожито й чи чекаємо показник. */
type Used = { m: Meter; consumed: number | null; estimate: number | null; first: string | null; wait: boolean };
type Bill = { month: string; charges: Charge[]; planned?: Planned; meters: Used[]; open: boolean };

function billsOf(l: Lease, o: PaymentsOverview, meters: MetersOverview | null): Bill[] {
  const live = l.status === "active" || l.status === "ending";
  const now = firstDay(dayOf(new Date()));
  const end = l.termination?.date ?? l.end_date;
  const bills = new Map<string, Bill>();
  const at = (month: string): Bill => {
    const bill = bills.get(month) ?? { month, charges: [], meters: [], open: live && month >= now };
    bills.set(month, bill);
    return bill;
  };
  for (const c of o.charges) {
    const bill = at(c.period_month);
    bill.charges.push(c);
    bill.open ||= !settled(c.status);
  }
  if (live && now >= firstDay(l.start_date)) {
    const planned = o.schedule?.find((x) => x.period_month === now);
    if (planned) at(now).planned = planned;
  }
  for (const m of meters?.meters ?? []) {
    const used = (month: string): Used => {
      const bill = at(month);
      const known = bill.meters.find((x) => x.m.id === m.id);
      if (known) return known;
      const fresh: Used = { m, consumed: null, estimate: null, first: null, wait: false };
      bill.meters.push(fresh);
      return fresh;
    };
    // Квартира пам'ятає й попередніх орендарів — тут лише ця оренда.
    for (const r of m.readings.filter((x) => x.reading_date >= l.start_date && (live || x.reading_date <= end))) {
      const line = used(r.month);
      if (r.consumed === null) line.first = r.value;
      else line.consumed = (line.consumed ?? 0) + Number(r.consumed);
      if (r.estimate !== null) line.estimate = (line.estimate ?? 0) + Number(r.estimate);
    }
    if (!live || !m.is_active || !meters?.can_submit) continue;
    // Вікно відкрите — чекаємо показник у рахунок того місяця, де воно закривається.
    if (m.due && m.window) {
      const line = used(firstDay(m.window.end));
      line.wait = m.i_submit || line.consumed === null;
      if (line.wait && m.i_submit) at(firstDay(m.window.end)).open = true;
    } else if (now >= firstDay(l.start_date)) {
      const line = used(now);
      line.wait = line.consumed === null && line.first === null;
    }
  }
  return [...bills.values()].sort((a, b) => b.month.localeCompare(a.month));
}

// ------------------------------------------------------------ рядки

function Line({ name, sub, bad, end, onClick, open, children }: { name: string; sub?: string | null; bad?: boolean; end?: ReactNode; onClick?: () => void; open?: boolean; children: ReactNode }) {
  const body = (
    <>
      <span>
        {name}
        {sub && <small className={bad ? "bad" : undefined}>{sub}</small>}
      </span>
      <i aria-hidden="true" />
      <b>{children}</b>
      {end}
    </>
  );
  return onClick ? (
    <button type="button" className="paper-line" aria-expanded={open} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="paper-line">{body}</div>
  );
}

const Mark = ({ status }: { status: Charge["status"] }) =>
  status === "paid" ? <Tick /> : <span className="paper-tick empty" role="img" aria-label={k(`pay_c_${status}`)} />;

/** Стан нарахування під назвою: строк, чого чекаємо або коли оплачено. */
function stateOf(c: Charge): { sub: string; bad?: boolean } {
  if (c.status === "paid") {
    const last = c.payments.filter((p) => p.status === "confirmed").sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    return { sub: last ? [formatDate(last.created_at), last.method === "cash" ? t("pay_method_cash") : null].filter(Boolean).join(", ") : t("pay_c_paid") };
  }
  const lead =
    c.status === "overdue"
      ? t("lp_overdue", { date: dayMonth(c.due_date) })
      : c.status === "reported"
        ? t(c.payments.some((p) => p.status === "pending_landlord") ? "pay_p_pending_landlord" : "pay_p_auto_accepted")
        : c.status === "disputed" || c.status === "waived"
          ? k(`pay_c_${c.status}`)
          : t("lp_due_rent", { date: dayMonth(c.due_date) });
  const left = !settled(c.status) && Number(c.paid) > 0 ? t("pp_left", { sum: money(c.remaining) }) : null;
  return { sub: [lead, left].filter(Boolean).join(", "), bad: c.status === "overdue" || c.status === "disputed" };
}

/** Оплати під рядком: чого чекаємо, що не збіглося, примітка й квитанція. */
function Paid({ c, skip, onReceipt }: { c: Charge; skip?: string; onReceipt: (p: PaymentItem) => void }) {
  return (
    <>
      {c.payments.map((p) => {
        const done = p.status === "confirmed";
        const told = !done || c.payments.length > 1;
        // Одна оплата, що чекає: стан уже каже сам рядок.
        const state = done ? formatDate(p.created_at) : c.payments.length > 1 || !WAITS.includes(p.status) ? k(`pay_p_${p.status}`) : null;
        const receipt = p.has_receipt && p.id !== skip;
        if (!told && !p.note && !receipt) return null;
        return (
          <div key={p.id} className="paper-pay">
            {told && <p>{[money(p.amount), k(`pay_method_${p.method}`), p.payer_name, state].filter(Boolean).join(" · ")}</p>}
            {p.note && <p>«{p.note}»</p>}
            {p.status === "auto_accepted" && <p>{t("pay_auto_note", { bank: p.receipt_bank ?? "", date: p.dispute_deadline ? formatDateTime(p.dispute_deadline) : "" })}</p>}
            {p.mismatches.length > 0 && !done && (
              <p>{p.mismatches.includes("unparsed") ? t("pay_mm_unparsed") : t("pay_mm_list", { list: p.mismatches.map((m) => k(`pay_mm_${m}`)).join(", ") })}</p>
            )}
            {p.dispute_reason && <p className="bad">{p.dispute_reason}</p>}
            {receipt && (
              <button type="button" className="link" onClick={() => onReceipt(p)}>
                {t("pay_receipt")}
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function MeterLine({ x, onAdd }: { x: Used; onAdd: () => void }) {
  const { m } = x;
  const name = meterName(m);
  const unit = k(`mt_unit_${m.kind}`);
  const w = m.window;
  const when = w ? t(w.open ? "lp_due_rent" : "pp_from", { date: dayMonth(w.open ? w.end : w.start) }) : null;
  const used = x.consumed === null ? null : `${num(x.consumed)} ${unit}`;
  return (
    <>
      {used !== null &&
        (x.estimate === null ? (
          <Line name={name}>{used}</Line>
        ) : (
          <Line name={name} sub={used}>
            {about(x.estimate)}
          </Line>
        ))}
      {used === null && x.first !== null && !x.wait && (
        <Line name={name} sub={t("pp_first")}>
          {num(x.first)} {unit}
        </Line>
      )}
      {x.wait &&
        (m.i_submit ? (
          <Line name={name} sub={when} onClick={onAdd}>
            <u>{t("pp_add")}</u>
          </Line>
        ) : (
          <Line name={name} sub={when}>
            <em>{t("pp_wait")}</em>
          </Line>
        ))}
    </>
  );
}

/** «Комуналка»: сума за місяць навпроти, лічильники — під нею. */
function Utilities({ bill, start, skip, onAdd, onReceipt, onCancel }: { bill: Bill; start: boolean; skip?: string; onAdd: (m: Meter) => void; onReceipt: (p: PaymentItem) => void; onCancel?: (c: Charge) => void }) {
  const [open, setOpen] = useState(start);
  // Власник нарахував сам — сума точна, і її оплату видно.
  const c = bill.charges.find((x) => x.kind === "utilities");
  if (!c && bill.meters.length === 0) return null;
  const cancel = c?.can_cancel && onCancel ? () => onCancel(c) : null;
  const inside = bill.meters.length > 0 || !!c?.note || !!cancel;
  return (
    <>
      <Line
        name={t("pp_utilities")}
        {...(c ? stateOf(c) : {})}
        open={inside ? open : undefined}
        onClick={inside ? () => setOpen(!open) : undefined}
        end={
          <>
            {c && <Mark status={c.status} />}
            {inside && <Icon name="chevron" size={16} />}
          </>
        }
      >
        {c ? money(c.amount) : about(bill.meters.reduce((sum, x) => sum + (x.estimate ?? 0), 0))}
      </Line>
      {inside && (
        <Unfold open={open}>
          <div className="paper-meters">
            {c?.note && <p className="paper-pay">{c.note}</p>}
            {bill.meters.map((x) => (
              <MeterLine key={x.m.id} x={x} onAdd={() => onAdd(x.m)} />
            ))}
            {cancel && (
              <button type="button" className="link danger" onClick={cancel}>
                {t("pay_util_cancel")}
              </button>
            )}
          </div>
        </Unfold>
      )}
      {c && <Paid c={c} skip={skip} onReceipt={onReceipt} />}
    </>
  );
}

/** «Не отримав»: причину побачить орендар. */
function RejectSheet({ busy, error, onSend, onClose }: { busy: boolean; error: string | null; onSend: (reason: string) => Promise<boolean>; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet label={t("pay_not_received")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("pay_not_received")} onClose={close} />
          <textarea className="input" rows={3} maxLength={500} placeholder={t("pay_reject_placeholder")} value={reason} onChange={(e) => setReason(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <div className="buttons">
            <button type="button" className="button secondary" disabled={busy} onClick={close}>
              {t("cancel")}
            </button>
            <button type="button" className="button" disabled={busy || reason.trim().length < 3} onClick={async () => void ((await onSend(reason)) && close())}>
              {t("pay_reject_send")}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------ аркуш

export function PaymentsPaper({ l, webApp, onMeters }: { l: Lease; webApp: WebApp; onMeters: () => void }) {
  const { data: o, error: failed, set: setO } = useLiveData<PaymentsOverview>(useCallback(() => api.payments(l.id), [l.id]), null, `payments:${l.id}`);
  const { data: meters, error: noMeters, reload: reloadMeters } = useLiveData<MetersOverview>(useCallback(() => api.leaseMeters(l.id), [l.id]), null, `meters:${l.id}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"charge" | "reject" | null>(null);
  const [paying, setPaying] = useState<Charge | null>(null);
  const [receipt, setReceipt] = useState<PaymentItem | null>(null);
  const [adding, setAdding] = useState<Meter | null>(null);

  if (!o || (!meters && !noMeters)) return failed ? <p className="error">{failed}</p> : <div className="skeleton" style={{ height: 320 }} />;

  async function run(action: () => Promise<PaymentsOverview>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setO(await action());
      return true;
    } catch (e) {
      setError(payError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const live = l.status === "active" || l.status === "ending";
  const landlord = o.my_role === "landlord";
  const next = o.next_charge;
  const bills = billsOf(l, o, meters);
  // Спершу ті, що чекають рішення власника, потім уже зараховані за квитанцією.
  const waiting = landlord ? WAITS.flatMap((status) => o.charges.flatMap((c) => c.payments.filter((p) => p.status === status).map((p) => ({ c, p })))) : [];
  const target = waiting[0];

  const receivable = landlord && live && !target && next && next.status !== "reported" && Number(next.remaining) > 0 ? next : null;
  const cells: Cell[] = [
    ...(target?.p.has_receipt ? [{ icon: "doc" as const, label: t("pay_receipt"), onClick: () => setReceipt(target.p) }] : []),
    ...(receivable
      ? [
          {
            icon: "check" as const,
            label: t("pay_received"),
            name: t("pay_mark_received"),
            onClick: async () => {
              const sum = { amount: money(receivable.remaining), period: periodLabel(receivable) };
              if (await confirm(webApp, t("pay_mark_received_confirm", sum))) await run(() => api.markReceived(receivable.id, String(Number(receivable.remaining))));
            },
          },
        ]
      : []),
    ...(landlord && live ? [{ icon: "plus" as const, label: t("pay_util_save"), name: t("pay_add_utilities"), onClick: () => setSheet("charge") }] : []),
    // У власника «Лічильники» — рядком на аркуші оренди.
    ...(!landlord && meters?.meters.length ? [{ icon: "meter" as const, label: t("mt_title"), onClick: onMeters }] : []),
  ];
  const acts: Action[] = target
    ? [
        { label: t("pay_received"), icon: "check", onClick: () => void run(() => api.decidePayment(target.p.id, true)) },
        { label: t("pay_not_received"), icon: "close", tone: "no", onClick: () => setSheet("reject") },
      ]
    : !landlord && live && next && next.status !== "reported"
      ? [{ label: t("pay_pay"), icon: "wallet", onClick: () => setPaying(next) }]
      : [];

  async function cancel(c: Charge) {
    if (await confirm(webApp, t("pay_util_cancel_confirm"))) await run(() => api.cancelCharge(c.id));
  }

  const body = (bill: Bill) => (
    <>
      {bill.planned && !bill.charges.some((c) => c.kind === "rent") && (
        <Line name={t("lp_kind")} sub={t("lp_due_rent", { date: dayMonth(bill.planned.due_date) })} end={<Mark status={bill.planned.status} />}>
          {money(bill.planned.amount)}
        </Line>
      )}
      {bill.charges
        .filter((c) => c.kind !== "utilities")
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
        .map((c) => (
          <div key={c.id}>
            <Line name={t(c.kind === "deposit" ? "pay_deposit" : c.kind === "other" ? "pp_other" : "lp_kind")} {...stateOf(c)} end={<Mark status={c.status} />}>
              {money(c.amount)}
            </Line>
            {c.note && <p className="paper-pay">{c.note}</p>}
            <Paid c={c} skip={target?.p.id} onReceipt={setReceipt} />
          </div>
        ))}
      <Utilities
        bill={bill}
        start={bill.open && (!landlord || bill.meters.some((x) => x.wait && x.m.due && x.m.i_submit))}
        skip={target?.p.id}
        onAdd={setAdding}
        onReceipt={setReceipt}
        onCancel={landlord ? (c) => void cancel(c) : undefined}
      />
    </>
  );
  const done = bills.filter((b) => !b.open);

  return (
    <>
      <Desk>
        <PaperHead {...leaseHead(l)} kind={t("pay_section")} />
        {bills
          .filter((b) => b.open)
          .map((b) => (
            <section key={b.month}>
              <h3 className="paper-month">{monthTitle(b.month)}</h3>
              {body(b)}
            </section>
          ))}
        {bills.length === 0 && <p className="deal-note">{t("pay_nothing_yet")}</p>}
        {done.length > 0 && (
          <div className="paper-folds">
            {done.map((b) => (
              <Fold key={b.month} label={monthTitle(b.month)} end={b.charges.length > 0 && <Tick />}>
                {body(b)}
              </Fold>
            ))}
          </div>
        )}
        {/* Оплат кілька — кажемо, про яку питаємо. */}
        {waiting.length > 1 && target && (
          <p className="deal-note">
            {periodLabel(target.c)}: {money(target.p.amount)}
          </p>
        )}
        {error && sheet !== "reject" && <p className="error">{error}</p>}
        <Sides sides={[]} cells={cells} acts={acts} busy={busy} />
      </Desk>

      {sheet === "charge" && <UtilitySheet leaseId={l.id} onClose={() => setSheet(null)} onDone={setO} />}
      {sheet === "reject" && target && (
        <RejectSheet busy={busy} error={error} onSend={(reason) => run(() => api.decidePayment(target.p.id, false, reason))} onClose={() => setSheet(null)} />
      )}
      {paying && <PaySheet charge={paying} address={leaseAddress(l)} webApp={webApp} onClose={() => setPaying(null)} onDone={setO} />}
      {receipt && <ReceiptSheet payment={receipt} onClose={() => setReceipt(null)} />}
      {adding && <ReadingSheet meter={adding} webApp={webApp} onClose={() => setAdding(null)} onSaved={() => void reloadMeters()} />}
    </>
  );
}

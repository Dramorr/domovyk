// Шторки оплати (M5, BOT_FLOWS §10), самі платежі — PaymentsPaper. Домовик гроші не проводить:
// показуємо, скільки й куди платити, а людина платить у своєму банку й позначає оплату.

import { useEffect, useState } from "react";

import { api, ApiFailure, type Charge, type PayInfo, type PaymentsOverview, type PaymentItem } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { confirm, openLink, type WebApp } from "../telegram";
import { money } from "../sections";
import { Field, errorText, Sheet } from "../ui";
import { PdfViewer } from "./PdfViewer";
import { MoneyInput } from "../money";

const k = (key: string) => t(key as TextKey);

export function monthLabel(iso: string): string {
  const label = new Date(iso).toLocaleDateString("uk-UA", { month: "long", year: "numeric", timeZone: "UTC" });
  return label.replace(/\s*р\.$/, "");
}

export function periodLabel(c: Pick<Charge, "kind" | "period_month">): string {
  if (c.kind === "deposit") return t("pay_deposit");
  if (c.kind === "utilities") return t("pay_utilities", { period: monthLabel(c.period_month) });
  return monthLabel(c.period_month);
}

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** FR-UTL-5: власник нараховує комуналку, яку орендар платить йому. */
export function UtilitySheet({
  leaseId,
  onClose,
  onDone,
}: {
  leaseId: string;
  onClose: () => void;
  onDone: (o: PaymentsOverview) => void;
}) {
  const now = new Date();
  const months = [-1, 0].map((d) => isoDay(new Date(now.getFullYear(), now.getMonth() + d, 1)));
  const [period, setPeriod] = useState(months[0] ?? "");
  const [amount, setAmount] = useState("");
  const [due, setDue] = useState(isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7)));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(close: () => void) {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await api.addUtilityCharge(leaseId, {
          period_month: period,
          amount: amount.replace(",", "."),
          due_date: due,
          note: note.trim() || null,
        }),
      );
      close();
    } catch (e) {
      setError(payError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("pay_util_title")} onClose={onClose}>
      {(close) => (
        <>
          <div className="sheet-head">
            <h2>{t("pay_util_title")}</h2>
            <button className="icon-button" aria-label={t("ab_close")} onClick={close}>
              <Icon name="close" size={20} />
            </button>
          </div>
          <section className="card">
            <p className="hint small">{t("pay_util_hint")}</p>
            <Field label={t("pay_util_month")} keep>
              <select className="input" value={period} onChange={(e) => setPeriod(e.target.value)}>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("pay_util_amount")}>
              <MoneyInput decimals value={amount} onChange={setAmount} />
            </Field>
            <Field label={t("pay_util_due")}>
              <input className="input" type="date" min={isoDay(now)} value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
            <Field label={t("pay_util_note")}>
              <input className="input" maxLength={300} placeholder={t("pay_util_note_ph")} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <button className="button" disabled={busy || !(Number(amount.replace(",", ".")) > 0) || !due} onClick={() => save(close)}>
              {t("pay_util_save")}
            </button>
          </section>
          {error && <p className="error">{error}</p>}
        </>
      )}
    </Sheet>
  );
}

export function payError(e: unknown): string {
  if (e instanceof ApiFailure && e.reason) return k(`pay_err_${e.reason}`);
  return errorText(e);
}

export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

function CopyRow({ label, value, shown }: { label: string; value: string; shown?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy-row">
      <span className="copy-label">{label}</span>
      <span className="copy-value">{shown ?? value}</span>
      <button
        className="copy-btn"
        onClick={async () => {
          if (await copy(value)) {
            setDone(true);
            window.setTimeout(() => setDone(false), 1500);
          }
        }}
      >
        {done ? t("pay_copied") : t("pay_copy")}
      </button>
    </div>
  );
}

/** PAY-REQ: що й куди платити + позначити оплату. */
export function PaySheet({
  charge,
  address,
  webApp,
  onClose,
  onDone,
}: {
  charge: Charge;
  address: string;
  webApp: WebApp;
  onClose: () => void;
  onDone: (o: PaymentsOverview) => void;
}) {
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [amount, setAmount] = useState(String(Number(charge.remaining)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.payInfo(charge.id).then(setInfo).catch((e: unknown) => setError(payError(e)));
  }, [charge.id]);

  const purpose = t("pay_purpose", { address, period: periodLabel(charge) });

  async function run(action: () => Promise<PaymentsOverview>) {
    setBusy(true);
    setError(null);
    try {
      onDone(await action());
      onClose();
    } catch (e) {
      setError(payError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return setError(t("pay_err_too_big"));
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      return setError(t("own_read_failed"));
    }
    const blob = new Blob([data], { type: file.type || "application/octet-stream" });
    await run(() => api.reportReceipt(charge.id, blob, file.name || "kvytantsiia", amount));
  }

  const cashOnly = info?.method === "cash";
  return (
    <Sheet label={t("pay_title")} onClose={onClose}>
      {(close) => (
        <>
        <div className="sheet-head">
          <h2>{t("pay_title_for", { period: periodLabel(charge) })}</h2>
          <button className="icon-button" aria-label={t("ab_close")} onClick={close}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {!info && !error && <div className="skeleton" style={{ height: 180 }} />}
        {info && (
          <section className="card">
            <CopyRow label={t("pay_amount")} value={String(Number(info.amount))} shown={money(info.amount)} />
            {info.recipient && <CopyRow label={t("pay_recipient")} value={info.recipient} />}
            {info.card && <CopyRow label={t("pay_card")} value={info.card} shown={info.card.replace(/(\d{4})(?=\d)/g, "$1 ")} />}
            {info.iban && <CopyRow label={t("pay_iban")} value={info.iban} />}
            {info.fop_iban && <CopyRow label={t("ls_fop_iban")} value={info.fop_iban} />}
            {!cashOnly && <CopyRow label={t("pay_purpose_label")} value={purpose} />}
            {info.jar_url && (
              <button className="button secondary" onClick={() => openLink(webApp, info.jar_url ?? "")}>
                {t("pay_open_jar")}
              </button>
            )}
            <p className="hint small">{cashOnly ? t("pay_cash_hint") : t("pay_bank_hint")}</p>
          </section>
        )}
        {info && (
          <section className="card">
            <Field label={t("pay_paid_amount")}>
              <MoneyInput decimals value={amount} onChange={setAmount} />
            </Field>
            {!cashOnly && (
              <label className={`button file-button${busy ? " disabled" : ""}`}>
                <Icon name="doc" size={20} />
                {t("pay_add_receipt")}
                <input type="file" accept="application/pdf,image/*" hidden onChange={onFile} />
              </label>
            )}
            <button
              className={cashOnly ? "button" : "button ghost"}
              disabled={busy || !(Number(amount) > 0)}
              onClick={async () => {
                if (!(await confirm(webApp, t("pay_cash_confirm", { amount: money(amount) })))) return;
                await run(() => api.reportCash(charge.id, amount));
              }}
            >
              {t("pay_cash")}
            </button>
          </section>
        )}
        {error && <p className="error">{error}</p>}
        </>
      )}
    </Sheet>
  );
}

/** Квитанція: PDF сторінками або фото, і «надіслати в чат». */
export function ReceiptSheet({ payment, onClose }: { payment: PaymentItem; onClose: () => void }) {
  const [file, setFile] = useState<{ data: ArrayBuffer; mime: string } | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let objectUrl: string | null = null;
    api
      .paymentReceipt(payment.id)
      .then((r) => {
        setFile(r);
        if (!r.mime.includes("pdf")) {
          objectUrl = URL.createObjectURL(new Blob([r.data], { type: r.mime }));
          setUrl(objectUrl);
        }
      })
      .catch((e: unknown) => setNote(errorText(e)));
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [payment.id]);
  return (
    <Sheet label={t("pay_receipt")} onClose={onClose}>
      {(close) => (
        <>
        <div className="sheet-head">
          <h2>{t("pay_receipt")}</h2>
          <button className="icon-button" aria-label={t("ab_close")} onClick={close}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {!file && !note && <div className="skeleton pdf-skeleton" />}
        {file && file.mime.includes("pdf") && <PdfViewer data={file.data} />}
        {url && <img className="receipt-img" src={url} alt={t("pay_receipt")} />}
        <button
          className="button secondary"
          onClick={async () => {
            try {
              await api.sendReceipt(payment.id);
              setNote(t("ct_sent_pdf"));
            } catch (e) {
              setNote(errorText(e));
            }
          }}
        >
          {t("ab_save_to_chat")}
        </button>
        {note && <p className="hint small">{note}</p>}
        </>
      )}
    </Sheet>
  );
}

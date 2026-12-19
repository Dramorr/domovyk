// Погодження договору (FR-LSE-10): стан кожної сторони (умови → підпис) і шторка
// «Актуальна версія» з поточними умовами, запропонованими змінами й PDF.

import { useEffect, useState } from "react";

import { api, type ContractState, type Lease } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import type { WebApp } from "../telegram";
import { errorText, formatDate, Sheet } from "../ui";
import { downloadContract } from "./Contract";
import { PdfViewer } from "./PdfViewer";

const k = (key: string) => t(key as TextKey);

export type Tone = "empty" | "ok" | "pending" | "warn";
type Side = { terms: Tone; sign: Tone; label: string };

function termsTone(state: Lease["agreement"]["tenant"]): Tone {
  if (state === "agreed") return "ok";
  if (state === "proposed" || state === "declined") return "warn";
  return "empty";
}

function signTone(sig: ContractState["parties"][number]["signature"] | undefined): Tone {
  if (!sig) return "empty";
  if (sig.state === "accepted") return "ok";
  if (sig.state === "rejected") return "warn";
  return "pending";
}

function sideOf(lease: Lease, contract: ContractState | null, role: "tenant" | "landlord"): Side {
  const agreement = role === "tenant" ? lease.agreement.tenant : lease.agreement.landlord;
  const party = contract?.parties.find((p) => p.role === role);
  const terms = termsTone(agreement);
  const sign = lease.status === "active" ? "ok" : signTone(party?.signature);
  let label: string;
  if (agreement === "proposed") label = t("ab_proposed");
  else if (agreement === "declined") label = t("ab_declined");
  else if (sign === "ok") label = t("ab_signed");
  else if (sign === "pending") label = t("ab_sign_review");
  else if (sign === "warn") label = t("ab_sign_rejected");
  else if (terms === "ok") label = t("ab_agreed");
  else label = t("ab_waiting");
  return { terms, sign, label };
}

/** Стан кожної сторони: погодження умов і підпис (для кроку «Погодження умов»). */
export function agreementSides(lease: Lease, contract: ContractState | null): { tenant: Side; landlord: Side } {
  return { tenant: sideOf(lease, contract, "tenant"), landlord: sideOf(lease, contract, "landlord") };
}

function money(n: number): string {
  return `${n.toLocaleString("uk-UA")} ₴`;
}

/** «Актуальна версія»: поточні умови, запропоновані зміни й файл договору. */
export function AgreementSheet({
  lease,
  contract,
  termsLines,
  webApp,
  onClose,
}: {
  lease: Lease;
  contract: ContractState | null;
  termsLines: (terms: Lease["terms"]) => string[];
  webApp: WebApp | null;
  onClose: () => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pdf, setPdf] = useState<{ data: ArrayBuffer; draft: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const p = lease.proposal;
  const c = contract?.contract;
  const erased = !!c?.files_deleted;
  const live = c && c.status !== "void" && !erased;
  useEffect(() => {
    if (erased) return;
    api
      .contractPreview(lease.id)
      .then(setPdf)
      .catch((e: unknown) => setError(errorText(e)));
  }, [lease.id, erased]);

  const diff: string[] = [];
  if (p) {
    if (p.rent_amount !== lease.rent_amount) diff.push(t("ab_diff_rent", { from: money(lease.rent_amount), to: money(p.rent_amount) }));
    if (p.rent_due_day !== lease.rent_due_day) diff.push(t("ab_diff_due", { from: String(lease.rent_due_day), to: String(p.rent_due_day) }));
    if ((p.deposit_amount ?? 0) !== (lease.deposit_amount ?? 0))
      diff.push(t("ab_diff_deposit", { from: money(lease.deposit_amount ?? 0), to: money(p.deposit_amount ?? 0) }));
    if (p.start_date !== lease.start_date || p.end_date !== lease.end_date)
      diff.push(
        t("ab_diff_period", {
          from: `${formatDate(lease.start_date)} – ${formatDate(lease.end_date)}`,
          to: `${formatDate(p.start_date)} – ${formatDate(p.end_date)}`,
        }),
      );
    const before = termsLines(lease.terms);
    const after = termsLines(p.terms);
    after.forEach((line, i) => {
      if (line !== before[i]) diff.push(t("ab_diff_term", { to: line }));
    });
  }

  return (
    <Sheet label={t("ab_sheet_title")} onClose={onClose}>
      {(close) => (
        <>
        <div className="sheet-head">
          <h2>{t("ab_sheet_title")}</h2>
          {pdf && (
            <span className={`chip-status ${pdf.draft ? "warn" : "ok"}`}>
              {pdf.draft ? t("ab_draft") : t("ab_for_signing", { n: String(c?.version ?? 1) })}
            </span>
          )}
          <button className="icon-button" aria-label={t("ab_close")} onClick={close}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {p && (
          <section className="card accent">
            <h3>{k(`ab_proposal_by_${p.by}`)}</h3>
            {diff.length ? (
              <ul className="plain">
                {diff.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            ) : (
              <p className="hint">{t("ab_no_diff")}</p>
            )}
            <p className="hint small">{t("ab_proposal_pdf_hint")}</p>
          </section>
        )}
        {erased && <p className="hint">{t("ct_files_deleted")}</p>}
        {error && <p className="error">{error}</p>}
        {!pdf && !error && !erased && <div className="skeleton pdf-skeleton" />}
        {pdf && <PdfViewer data={pdf.data} />}
        {live && c && (
          <button
            className="button secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setNote(null);
              try {
                setNote(await downloadContract(webApp, c.id, c.status === "signed" && c.source === "generated" ? "package" : "pdf"));
              } catch {
                setNote(t("ct_err_unavailable"));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Icon name="doc" size={20} />
            {c.status === "signed" && c.source === "generated" ? t("ct_download_package") : t("ct_download_pdf")}
          </button>
        )}
        {note && <p className="hint small">{note}</p>}
        </>
      )}
    </Sheet>
  );
}

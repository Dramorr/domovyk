// Оголошення власника (M6, BOT_FLOWS §6, FR-LST-1..5, ADR 0018, ADR 0027). Ціна й умови — з умов
// оренди квартири, опис, фото й зручності — з анкети; тут лише публікація.

import { useEffect, useState } from "react";

import { api, ApiFailure, type ListingState, type ListingStatus, type Property, type RentOffer } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { confirm, type WebApp } from "../telegram";
import { Chip, errorCode, errorText, formatAddress, formatDate, Screen } from "../ui";
import { IncomingApplications } from "./Applications";
import { OfferSummary } from "./Leases";
import { ShowingsBlock } from "./Showings";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

const FIELD_ERRORS: Record<string, TextKey> = {
  price_amount: "lst_err_price_amount",
  deposit_amount: "lst_err_deposit_amount",
  min_term_months: "lst_err_min_term_months",
  available_from: "lst_err_available_from",
};

const TONE: Record<ListingStatus, "neutral" | "ok" | "warn" | "info" | "bad"> = {
  draft: "neutral",
  active: "ok",
  paused: "warn",
  rented: "info",
  archived: "neutral",
  blocked: "bad",
};

const LIVE: ListingStatus[] = ["draft", "active", "paused"];

export function ListingChip({ status }: { status: ListingStatus }) {
  return <Chip tone={TONE[status]}>{k(`lst_status_${status}`)}</Chip>;
}

function listingError(e: unknown): string {
  switch (errorCode(e)) {
    case "declaration_required":
      return t("lst_err_declaration");
    case "ownership_not_verified":
      return t("lst_err_ownership");
    case "profile_incomplete":
      return t("lst_err_profile");
    case "unit_busy":
      return t("lst_err_busy");
    case "conflict":
      if (e instanceof ApiFailure && e.field === "rent_offer") return t("lst_err_terms");
      break;
  }
  const field = e instanceof ApiFailure && e.field ? FIELD_ERRORS[e.field] : undefined;
  return field ? t(field) : errorText(e);
}

export function ListingScreen({
  id,
  webApp,
  onBack,
  onOwnership,
  onProfile,
  onTerms,
  onApplication,
  embedded = false,
  onChanged,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onOwnership: () => void;
  onProfile: () => void;
  /** «Умови оренди» квартири — звідти ціна й умови оголошення (ADR 0027). */
  onTerms: () => void;
  onApplication: (id: string) => void;
  /** Вкладка «Оголошення» сторінки квартири (ADR 0023): без своєї шапки, заявок і показів. */
  embedded?: boolean;
  /** Стан оголошення змінився (опубліковано, пауза, знято) — сторінці квартири варто оновити етап. */
  onChanged?: () => void;
}) {
  const [prop, setProp] = useState<Property | null>(null);
  const [state, setState] = useState<ListingState | null>(null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(undefined);
  const [declared, setDeclared] = useState(false);
  // Оголошення здано чи знято: показуємо підсумок, а форма — лише після «Нове оголошення».
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);


  useEffect(() => {
    api.property(id).then(setProp).catch((e: unknown) => setError(errorText(e)));
    api.listing(id).then(setState).catch((e: unknown) => setError(errorText(e)));
    api.rentOffer(id).then(setOffer).catch(() => setOffer(null));
  }, [id]);

  async function run(action: () => Promise<ListingState>, done?: () => void) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setState(await action());
      setFresh(false);
      onChanged?.();
      done?.();
    } catch (e) {
      setError(listingError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!state || !prop || offer === undefined) {
    const wait = error ? <p className="error">{error}</p> : <p className="hint">{t("loading")}</p>;
    return embedded ? wait : <Screen onBack={onBack}>{wait}</Screen>;
  }

  const listing = state.listing;
  const r = state.readiness;
  const live = listing !== null && LIVE.includes(listing.status);
  const editing = live || fresh || listing === null;
  const status = live ? listing.status : null;
  const needDeclaration = !(live && listing.owner_declared);
  const canPublish = r.ready && (!needDeclaration || declared);

  const save = () => run(() => api.saveListing(id), () => setSaved(true));
  const publish = () =>
    run(async () => {
      if (status !== "paused") await api.saveListing(id);
      return api.publishListing(id, declared);
    });
  const close = async () => {
    const question = status === "draft" ? "lst_delete_confirm" : "lst_close_confirm";
    if (!(await confirm(webApp, k(question)))) return;
    await run(() => api.closeListing(id));
  };

  const content = (
    <>
      {!embedded && (
        <>
          <h1 className="left">{t("lst_title")}</h1>
          <p className="hint left">{formatAddress(prop)}</p>
        </>
      )}

      {listing && !live && !fresh && (
        <section className="card">
          <div className="stat">
            <h2 style={{ margin: 0, flex: 1 }}>{t("ls_rent_month", { rent: listing.price_amount.toLocaleString("uk-UA") })}</h2>
            <ListingChip status={listing.status} />
          </div>
          <p className="hint small">{k(`lst_closed_${listing.status}`, { date: formatDate(listing.closed_at) })}</p>
          {listing.block_reason && <p>{t("lst_blocked_reason", { reason: listing.block_reason })}</p>}
          {!r.unit_busy && listing.status !== "blocked" && (
            <button className="button" onClick={() => setFresh(true)}>
              <Icon name="plus" size={20} />
              {t("lst_new")}
            </button>
          )}
        </section>
      )}

      {status && (
        <section className="card">
          <div className="stat">
            <h2 style={{ margin: 0, flex: 1 }}>{t("lst_state")}</h2>
            <ListingChip status={status} />
          </div>
          <p className="hint small">{listing?.on_hold ? t("lst_hint_held") : k(`lst_hint_${status}`)}</p>
          {listing?.published_at && status !== "draft" && (
            <p className="hint small">{t("lst_published_at", { date: formatDate(listing.published_at) })}</p>
          )}
        </section>
      )}

      {listing && !embedded && <IncomingApplications propertyId={id} onOpen={onApplication} />}
      {listing && !embedded && <ShowingsBlock propertyId={id} webApp={webApp} />}

      {editing && status !== "active" && (
        <section className="card">
          <h2>{t("lst_ready_title")}</h2>
          <ul className="checklist">
            <Check ok={r.ownership_verified} text={t("lst_ready_ownership")} action={r.ownership_verified ? undefined : onOwnership} />
            <Check ok={!!offer} text={offer ? t("lst_ready_terms") : t("lst_ready_no_terms")} action={offer ? undefined : onTerms} />
            <Check
              ok={r.profile_ok}
              text={t("lst_ready_profile", { percent: String(r.completeness_percent), min: String(r.completeness_min) })}
              action={r.profile_ok ? undefined : onProfile}
            />
            <Check ok={r.photos > 0} soft text={r.photos > 0 ? t("lst_ready_photos", { n: String(r.photos) }) : t("lst_ready_no_photos")} action={r.photos > 0 ? undefined : onProfile} />
            {r.unit_busy && <Check ok={false} text={t("lst_ready_busy")} />}
          </ul>
        </section>
      )}

      {editing && (
        <section className="card">
          <div className="stat">
            <h2 style={{ margin: 0, flex: 1 }}>{t("lst_terms")}</h2>
            {offer && (
              <button type="button" className="icon-button" onClick={onTerms} aria-label={t("ro_edit")}>
                <Icon name="edit" size={20} />
              </button>
            )}
          </div>
          {offer ? (
            <OfferSummary offer={offer} />
          ) : (
            <button className="button secondary" onClick={onTerms}>
              <Icon name="plus" size={20} />
              {t("ro_set")}
            </button>
          )}
          <p className="hint small">{t("lst_terms_note")}</p>

          {needDeclaration && (
            <label className="check">
              <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
              {t("lst_declaration")}
            </label>
          )}

          {error && <p className="error">{error}</p>}
          {saved && <p className="hint small">{t("lst_saved")}</p>}

          <div className="buttons">
            {status !== "active" && (
              <button className="button" disabled={busy || !canPublish} onClick={publish}>
                <Icon name="send" size={20} />
                {status === "paused" ? t("lst_resume") : t("lst_publish")}
              </button>
            )}
            <button className={status === "active" ? "button" : "button secondary"} disabled={busy || !offer} onClick={save}>
              {status === "active" || status === "paused" ? t("lst_save_changes") : t("lst_save_draft")}
            </button>
            {status === "active" && (
              <button className="button secondary" disabled={busy} onClick={() => run(() => api.pauseListing(id))}>
                {t("lst_pause")}
              </button>
            )}
          </div>
          {status && (
            <button className="link danger" disabled={busy} onClick={close}>
              {status === "draft" ? t("lst_delete") : t("lst_close")}
            </button>
          )}
        </section>
      )}

      {!editing && error && <p className="error">{error}</p>}
    </>
  );
  return embedded ? content : <Screen onBack={onBack}>{content}</Screen>;
}

function Check({ ok, text, soft = false, action }: { ok: boolean; text: string; soft?: boolean; action?: () => void }) {
  const mark = ok ? "ok" : soft ? "soft" : "no";
  return (
    <li className={`checklist-row is-${mark}`}>
      <span className="checklist-mark">{ok ? "✓" : soft ? "•" : "✕"}</span>
      <span className="checklist-text">{text}</span>
      {action && (
        <button className="link" onClick={action}>
          {t("lst_ready_fix")}
        </button>
      )}
    </li>
  );
}

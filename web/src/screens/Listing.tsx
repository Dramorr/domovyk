// Оголошення власника (M6, BOT_FLOWS §6, FR-LST-1..5, ADR 0018, ADR 0027). Ціна й умови — з умов
// оренди квартири, опис, фото й зручності — з анкети; тут лише публікація.

import { useCallback, useEffect, useState } from "react";

import { api, ApiFailure, type ListingState, type ListingStatus, type Property, type RentOffer } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { confirm, type WebApp } from "../telegram";
import { errorCode, errorText, formatAddress, formatDate, Screen } from "../ui";
import { Rows, SectionRow, StateLine, type Tone } from "../sections";
import { rentText } from "./Leases";
import { OwnershipSheet } from "./Properties";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

const FIELD_ERRORS: Record<string, TextKey> = {
  price_amount: "lst_err_price_amount",
  deposit_amount: "lst_err_deposit_amount",
  min_term_months: "lst_err_min_term_months",
  available_from: "lst_err_available_from",
};

const TONE: Record<ListingStatus, Tone> = {
  draft: "quiet",
  active: "good",
  paused: "action",
  rented: "good",
  archived: "quiet",
  blocked: "bad",
};

const LIVE: ListingStatus[] = ["draft", "active", "paused"];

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
  onProfile,
  onTerms,
  fresh,
  onFresh,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onProfile: () => void;
  /** «Умови оренди» квартири — звідти ціна й умови оголошення (ADR 0027). */
  onTerms: () => void;
  /** Натиснули «Нове оголошення»: тримаємо в маршруті, щоб пережити похід в умови чи анкету. */
  fresh: boolean;
  onFresh: (on: boolean) => void;
}) {
  const [prop, setProp] = useState<Property | null>(null);
  const [state, setState] = useState<ListingState | null>(null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(undefined);
  const [declared, setDeclared] = useState(false);
  const [ownership, setOwnership] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.property(id).then(setProp).catch((e: unknown) => setError(errorText(e)));
    api.listing(id).then(setState).catch((e: unknown) => setError(errorText(e)));
    api.rentOffer(id).then(setOffer).catch(() => setOffer(null));
  }, [id]);
  useEffect(load, [load]);

  async function run(action: () => Promise<ListingState>) {
    setBusy(true);
    setError(null);
    try {
      setState(await action());
      onFresh(false);
    } catch (e) {
      setError(listingError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!state || !prop || offer === undefined) {
    const wait = error ? <p className="error">{error}</p> : <p className="hint">{t("loading")}</p>;
    return <Screen onBack={onBack}>{wait}</Screen>;
  }

  const r = state.readiness;
  // «Здано» — лише поки оренда триває. Вона скінчилась — квартира вільна, оголошення починаємо з чистого.
  const listing = state.listing?.status === "rented" && !r.unit_busy ? null : (state.listing ?? null);
  const live = listing !== null && LIVE.includes(listing.status);
  const editing = live || fresh || listing === null;
  const status = live ? listing.status : null;
  const needDeclaration = !(live && listing.owner_declared);
  const canPublish = r.ready && (!needDeclaration || declared);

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

  return (
    <Screen onBack={onBack} title={t("lst_title")} subtitle={formatAddress(prop)}>
      {listing && !live && !fresh && (
        <>
          <StateLine text={k(`lst_status_${listing.status}`)} tone={TONE[listing.status]}>
            {k(`lst_closed_${listing.status}`, { date: formatDate(listing.closed_at) })}
          </StateLine>
          {listing.block_reason && <p>{t("lst_blocked_reason", { reason: listing.block_reason })}</p>}
          <p className="hint">{t("lst_was_price", { rent: rentText(listing.price_amount) })}</p>
          {!r.unit_busy && listing.status !== "blocked" && (
            <div className="home-cta">
              <button className="button" onClick={() => onFresh(true)}>
                <Icon name="plus" size={20} />
                {t("lst_new")}
              </button>
            </div>
          )}
        </>
      )}

      {status && (
        <StateLine
          text={status === "active" && listing?.published_at ? t("lst_published_at", { date: formatDate(listing.published_at) }) : k(`lst_status_${status}`)}
          tone={TONE[status]}
        >
          {listing?.on_hold ? t("lst_hint_held") : k(`lst_hint_${status}`)}
        </StateLine>
      )}

      {/* З паузи повертають те, що вже було в пошуку: перелік потрібен, лише коли щось зламалось. */}
      {editing && status !== "active" && !(status === "paused" && r.ready) && (
        <section className="card">
          <h2>{t("lst_ready_title")}</h2>
          <ul className="checklist">
            <Check ok={r.ownership_verified} text={t("lst_ready_ownership")} action={r.ownership_verified ? undefined : () => setOwnership(true)} />
            {!offer && <Check ok={false} text={t("lst_ready_no_terms")} action={onTerms} />}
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
        <>
          {/* Ціна й умови живуть в «Умовах оренди», опис і фото — в анкеті: оголошення оновлюється саме,
              тож окремого «Зберегти» тут немає. */}
          <Rows>
            {offer && <SectionRow icon="wallet" label={rentText(offer.rent_amount)} onClick={onTerms} />}
            <SectionRow icon="list" label={t("pf_title")} onClick={onProfile} />
          </Rows>

          {needDeclaration && (
            <label className="check">
              <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
              {t("lst_declaration")}
            </label>
          )}

          {error && <p className="error">{error}</p>}

          {status === "active" ? (
            <button className="button secondary" disabled={busy} onClick={() => run(() => api.pauseListing(id))}>
              {t("lst_pause")}
            </button>
          ) : (
            <button className="button" disabled={busy || !canPublish} onClick={publish}>
              <Icon name="send" size={20} />
              {status === "paused" ? t("lst_resume") : t("lst_publish")}
            </button>
          )}
          {status && (
            <button className="link danger" disabled={busy} onClick={close}>
              {status === "draft" ? t("lst_delete") : t("lst_close")}
            </button>
          )}
        </>
      )}

      {ownership && <OwnershipSheet id={id} onChange={load} onClose={() => setOwnership(false)} />}
      {!editing && error && <p className="error">{error}</p>}
    </Screen>
  );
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

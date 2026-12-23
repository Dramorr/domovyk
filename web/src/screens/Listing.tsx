// Оголошення власника — шторка на квартирі (LST-EDIT, FR-LST-1..5, ADR 0018, ADR 0027). Ціна й умови —
// з умов оренди, опис, фото й зручності — з анкети; тут лише публікація. Стан каже рядок «Оголошення».

import { useState } from "react";

import { api, ApiFailure, type ListingState, type ListingStatus, type Property, type RentOffer } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { dayMonth, ownershipLine, Ring, Rows, SectionRow, StateLine } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { errorCode, errorText, formatDate, Sheet, SheetHead } from "../ui";

const FIELD_ERRORS: Record<string, TextKey> = {
  price_amount: "lst_err_price_amount",
  deposit_amount: "lst_err_deposit_amount",
  min_term_months: "lst_err_min_term_months",
  available_from: "lst_err_available_from",
};

/** Стани, з якими шторка щось робить; решта (чернетка, здане, зняте) — просто «ще не опубліковано». */
const SHOWN: ListingStatus[] = ["active", "paused", "blocked"];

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

export function ListingSheet({
  prop,
  state,
  offer,
  noPhotos,
  webApp,
  onChange,
  onOwnership,
  onTerms,
  onProfile,
  onPhotos,
  onClose,
}: {
  prop: Property;
  /** null — ще вантажиться. */
  state: ListingState | null;
  /** undefined — ще вантажиться, null — умов оренди немає. */
  offer: RentOffer | null | undefined;
  noPhotos: boolean;
  webApp: WebApp;
  onChange: (next: ListingState) => void;
  onOwnership: () => void;
  onTerms: () => void;
  onProfile: () => void;
  onPhotos: () => void;
  onClose: () => void;
}) {
  const [declared, setDeclared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listing = state?.listing ?? null;
  const status = listing && SHOWN.includes(listing.status) ? listing.status : null;

  // Вдалося — шторка закривається: новий стан каже рядок на квартирі.
  async function run(action: () => Promise<ListingState>, close: () => void) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
      close();
    } catch (e) {
      setError(listingError(e));
      setBusy(false);
    }
  }

  // Перед публікацією оголошення бере свіжі умови квартири; з паузи повертається те саме.
  const publish = async () => {
    if (status !== "paused") await api.saveListing(prop.id);
    return api.publishListing(prop.id, declared);
  };

  function body(close: () => void) {
    if (!state || offer === undefined) return <div className="skeleton" />;
    if (status === "blocked")
      return (
        <StateLine text={t("lst_status_blocked")} tone="bad">
          {listing?.block_reason
            ? t("lst_blocked_reason", { reason: listing.block_reason })
            : t("lst_closed_blocked", { date: formatDate(listing?.closed_at) })}
        </StateLine>
      );

    const r = state.readiness;
    const go = (to: () => void) => () => {
      close();
      to();
    };
    const noTerms = status === null && !offer;
    const ready = r.ownership_verified && r.profile_ok && !r.unit_busy && !noTerms;
    const needDeclaration = status === null && !(listing?.status === "draft" && listing.owner_declared);

    return (
      <>
        {status === "active" && <StateLine text={t("lst_published_at", { date: dayMonth(listing?.published_at ?? listing?.created_at ?? "") })} tone="good" />}
        {status === "paused" && <StateLine text={t("lst_status_paused")} />}

        {status !== "active" && !ready && (
          <>
            <Rows>
              {!r.ownership_verified && (
                <SectionRow icon="shield" label={t("prp_card_ownership")} line={ownershipLine(prop.ownership_status)} onClick={go(onOwnership)} />
              )}
              {!r.profile_ok && (
                <SectionRow
                  icon={<Ring percent={r.completeness_percent} />}
                  label={t("pf_title")}
                  line={{ text: t("row_lst_profile", { min: String(r.completeness_min) }), tone: "action" }}
                  onClick={go(onProfile)}
                />
              )}
              {noTerms && <SectionRow icon="wallet" label={t("ro_title")} line={{ text: t("row_ro_none"), tone: "action" }} onClick={go(onTerms)} />}
            </Rows>
            {r.unit_busy && <p>{t("lst_ready_busy")}</p>}
          </>
        )}

        {status === null && ready && (
          <>
            {noPhotos && (
              <Rows>
                <SectionRow icon="photo" label={t("hero_photo_add")} onClick={go(onPhotos)} />
              </Rows>
            )}
            {needDeclaration && (
              <label className="check">
                <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
                {t("lst_declaration")}
              </label>
            )}
          </>
        )}

        {error && <p className="error">{error}</p>}

        {/* Дві дії — в один рядок: прибрати ліворуч, головна праворуч. */}
        <div className="buttons">
          {status !== null && (
            <button
              className="button danger"
              disabled={busy}
              onClick={() =>
                void confirm(webApp, t("lst_close_confirm")).then((ok) => (ok ? run(() => api.closeListing(prop.id), close) : undefined))
              }
            >
              {t("lst_close")}
            </button>
          )}
          {status === "active" ? (
            <button className="button secondary" disabled={busy} onClick={() => void run(() => api.pauseListing(prop.id), close)}>
              {t("lst_pause")}
            </button>
          ) : (
            ready && (
              <button className="button" disabled={busy || (needDeclaration && !declared)} onClick={() => void run(publish, close)}>
                {status === null && <Icon name="send" size={20} />}
                {status === "paused" ? t("lst_resume") : t("lst_publish")}
              </button>
            )
          )}
        </div>
      </>
    );
  }

  return (
    <Sheet label={t("lst_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("lst_title")} onClose={close} />
          {body(close)}
        </>
      )}
    </Sheet>
  );
}

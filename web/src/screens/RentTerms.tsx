// «Умови оренди» квартири (RO-EDIT, ADR 0027, ADR 0039): уперше — три кроки, далі — сторінка рядками,
// де зміна зберігається одразу. Тут же оголошення: публікація, пауза, зняття (FR-LST-1..3).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { api, ApiFailure, type ListingState, type ListingStatus, type Photo, type Property, type RentOffer } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { OptionIcon } from "../optionIcons";
import { dayMonth, ownershipLine, Ring, Rows, SectionRow, StateLine } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { errorCode, errorText, formatAddress, formatDate, Screen, Sheet, SheetHead, toast } from "../ui";
import { LeaseForm } from "./Leases";
import { PhotoSheet } from "./Photos";
import { OwnershipSheet } from "./Properties";
import { type Form, isoDate, leaseError, offerBody, offerForm, OfferTermFields, offerTermText, PriceFields, priceText, RuleRow, usePay, useRules } from "./TermsForm";

const FIELD_ERRORS: Record<string, TextKey> = {
  price_amount: "lst_err_price_amount",
  deposit_amount: "lst_err_deposit_amount",
  min_term_months: "lst_err_min_term_months",
  available_from: "lst_err_available_from",
};

/** Стани, про які є що сказати; решта (чернетка, здане, зняте) — просто «ще не опубліковано». */
const SHOWN: ListingStatus[] = ["active", "paused", "blocked"];

function listingError(e: unknown): string {
  switch (errorCode(e)) {
    case "ownership_not_verified":
      return t("lst_err_ownership");
    case "profile_incomplete":
      return t("lst_err_profile");
    case "unit_busy":
      return t("lst_err_busy");
  }
  const field = e instanceof ApiFailure && e.field ? FIELD_ERRORS[e.field] : undefined;
  return field ? t(field) : errorText(e);
}

export function RentTerms({ id, webApp, onBack, onProfile }: { id: string; webApp: WebApp; onBack: () => void; onProfile: () => void }) {
  const [prop, setProp] = useState<Property | null>(null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(undefined);
  const [state, setState] = useState<ListingState | null>(null);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const fail = (e: unknown) => setError(errorText(e));
    api.property(id).then(setProp).catch(fail);
    api.listing(id).then(setState).catch(fail);
  }, [id]);
  useEffect(() => {
    load();
    api.rentOffer(id).then(setOffer).catch((e: unknown) => setError(errorText(e)));
    api.photos(id).then(setPhotos).catch(() => undefined);
  }, [id, load]);

  if (!prop || !state || offer === undefined)
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" />}</Screen>;

  const r = state.readiness;
  const ready = r.ownership_verified && r.profile_ok && !r.unit_busy && state.listing?.status !== "blocked";

  // Оголошення бере свіжі умови квартири перед кожною новою публікацією.
  const publish = async () => {
    await api.saveListing(id);
    return api.publishListing(id);
  };

  if (!offer)
    return (
      <LeaseForm
        property={prop}
        offerMode
        canPublish={ready}
        onBack={onBack}
        onOfferSaved={async (saved, andPublish) => {
          // Умови вже збережено: не вийшло опублікувати — сторінка все одно відкриється й покаже чому.
          if (andPublish) await publish().catch((e: unknown) => toast(listingError(e)));
          const [p, s] = await Promise.all([api.property(id), api.listing(id)]);
          setProp(p);
          setState(s);
          setOffer(saved);
        }}
      />
    );

  return (
    <TermsPage
      prop={prop}
      offer={offer}
      state={state}
      ready={ready}
      photos={photos}
      webApp={webApp}
      onState={setState}
      onPhotos={setPhotos}
      onReload={load}
      onPublish={publish}
      onBack={onBack}
      onProfile={onProfile}
    />
  );
}

type Part = "term" | "price" | "pay";

function TermsPage({
  prop,
  offer,
  state,
  ready,
  photos,
  webApp,
  onState,
  onPhotos,
  onReload,
  onPublish,
  onBack,
  onProfile,
}: {
  prop: Property;
  offer: RentOffer;
  state: ListingState;
  ready: boolean;
  photos: Photo[] | null;
  webApp: WebApp;
  onState: (s: ListingState) => void;
  onPhotos: (p: Photo[]) => void;
  onReload: () => void;
  onPublish: () => Promise<ListingState>;
  onBack: () => void;
  onProfile: () => void;
}) {
  const id = prop.id;
  const today = useMemo(() => isoDate(new Date()), []);
  const [stored, setStored] = useState(offer);
  const [f, setF] = useState<Form>(() => offerForm(offer, prop, today));
  const [part, setPart] = useState<Part | null>(null);
  const [sheet, setSheet] = useState<"ownership" | "photos" | null>(null);
  const [busy, setBusy] = useState(false);

  // Зміни йдуть на сервер по черзі; не збереглось — повертаємо те, що там лежить.
  const good = useRef(f);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const run = useRef(0);
  const draft = useRef<Form | null>(null);
  function save(next: Form) {
    draft.current = null;
    setF(next);
    const mine = ++run.current;
    queue.current = queue.current.then(async () => {
      try {
        const saved = await api.saveRentOffer(id, offerBody(next, today));
        // Введені реквізити далі не тримаємо: сервер повернув їхні маски.
        good.current = { ...offerForm(saved, prop, today), rules: next.rules };
        setStored(saved);
        if (mine === run.current && !draft.current) setF(good.current);
      } catch (e) {
        toast(leaseError(e));
        if (mine === run.current) setF(good.current);
      }
    });
  }

  const pay = usePay(f, stored.pay, () => undefined);
  const rules = useRules(f, {
    all: true,
    onChange: (patch, settled) => {
      const next = { ...f, ...patch };
      if (settled) return save(next);
      draft.current = next;
      setF(next);
    },
    onClose: () => draft.current && save(draft.current),
  });

  // Далі екрани читають умови з сервера — спершу дочекатись збереження.
  function leave(go: () => void) {
    if (draft.current) save(draft.current);
    void queue.current.then(go);
  }

  async function act(action: () => Promise<ListingState>) {
    setBusy(true);
    try {
      await queue.current;
      onState(await action());
    } catch (e) {
      toast(listingError(e));
    } finally {
      setBusy(false);
    }
  }

  const r = state.readiness;
  const listing = state.listing;
  const status = listing && SHOWN.includes(listing.status) ? listing.status : null;
  const waiting = status === null || status === "paused";
  const rows: { part: Part; icon: ReactNode; name: string; text: string }[] = [
    { part: "term", icon: <Icon name="clock" size={22} />, name: t("ro_sec_term"), text: offerTermText(f, today) },
    { part: "price", icon: <Icon name="wallet" size={22} />, name: t("ro_sec_price"), text: priceText(f).join(" · ") },
    { part: "pay", icon: <OptionIcon field="pay" option="card" />, name: t("ls_step_pay_title"), text: pay.text },
  ];

  return (
    <Screen onBack={() => leave(onBack)} title={t("ro_title")} subtitle={formatAddress(prop)}>
      {status === "active" ? (
        <StateLine text={t("lst_published_at", { date: dayMonth(listing?.published_at ?? listing?.created_at ?? "") })} tone="good" />
      ) : status === "blocked" ? (
        <StateLine text={t("lst_status_blocked")} tone="bad">
          {listing?.block_reason
            ? t("lst_blocked_reason", { reason: listing.block_reason })
            : t("lst_closed_blocked", { date: formatDate(listing?.closed_at) })}
        </StateLine>
      ) : (
        <StateLine text={t(status === "paused" ? "lst_status_paused" : "row_lst_none")}>{r.unit_busy ? t("lst_ready_busy") : undefined}</StateLine>
      )}

      {waiting && (!r.ownership_verified || !r.profile_ok || (status === null && photos?.length === 0)) && (
        <Rows>
          {!r.ownership_verified && (
            <SectionRow icon="shield" label={t("prp_card_ownership")} line={ownershipLine(prop.ownership_status)} onClick={() => setSheet("ownership")} />
          )}
          {!r.profile_ok && (
            <SectionRow
              icon={<Ring percent={r.completeness_percent} />}
              label={t("pf_title")}
              line={{ text: t("row_lst_profile", { min: String(r.completeness_min) }), tone: "action" }}
              onClick={() => leave(onProfile)}
            />
          )}
          {status === null && photos?.length === 0 && <SectionRow icon="photo" label={t("hero_photo_add")} onClick={() => setSheet("photos")} />}
        </Rows>
      )}

      <div className="rule-list">
        <section>
          <ul>
            {rows.map((x) => (
              <li key={x.part}>
                <RuleRow icon={x.icon} name={x.name} text={x.text} onClick={() => setPart(x.part)} />
              </li>
            ))}
          </ul>
        </section>
      </div>
      {rules.list}

      {(status === "active" || status === "paused" || (status === null && ready)) && (
        <div className={waiting && ready ? "sticky-actions buttons" : "buttons"}>
          {status !== null && (
            <button
              className="button danger"
              disabled={busy}
              onClick={() => void confirm(webApp, t("lst_close_confirm")).then((ok) => (ok ? act(() => api.closeListing(id)) : undefined))}
            >
              {t("lst_close")}
            </button>
          )}
          {status === "active" ? (
            <button className="button secondary" disabled={busy} onClick={() => void act(() => api.pauseListing(id))}>
              {t("lst_pause")}
            </button>
          ) : (
            ready && (
              <button className="button" disabled={busy} onClick={() => void act(status === "paused" ? () => api.publishListing(id) : onPublish)}>
                {status === null && <Icon name="send" size={20} />}
                {t(status === "paused" ? "lst_resume" : "lst_publish")}
              </button>
            )
          )}
        </div>
      )}

      {part && <PartSheet part={part} form={f} stored={stored} today={today} onSave={save} onClose={() => setPart(null)} />}
      {rules.sheet}
      {sheet === "ownership" && <OwnershipSheet id={id} onChange={onReload} onClose={() => setSheet(null)} />}
      {sheet === "photos" && photos && <PhotoSheet propertyId={id} photos={photos} onChange={onPhotos} webApp={webApp} onClose={() => setSheet(null)} />}
    </Screen>
  );
}

/** Поля одного рядка. Закрили без «Готово» — нічого не змінилось. */
function PartSheet({
  part,
  form,
  stored,
  today,
  onSave,
  onClose,
}: {
  part: Part;
  form: Form;
  stored: RentOffer;
  today: string;
  onSave: (f: Form) => void;
  onClose: () => void;
}) {
  const [f, setF] = useState(form);
  const set = (patch: Partial<Form>) => setF((s) => ({ ...s, ...patch }));
  const pay = usePay(f, stored.pay, set);
  const title = t(part === "term" ? "ro_sec_term" : part === "price" ? "ro_sec_price" : "ls_step_pay_title");
  const ok = part === "pay" ? pay.ok : part === "price" ? Number(f.rent) > 0 : true;
  return (
    <>
      <Sheet label={title} onClose={onClose} className="pq-sheet">
        {(close) => (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!ok) return;
              onSave(f);
              close();
            }}
          >
            <SheetHead title={title} onClose={close} />
            {part === "term" && <OfferTermFields f={f} set={set} today={today} />}
            {part === "price" && <PriceFields f={f} set={set} />}
            {part === "pay" && pay.rows}
            <button type="submit" className="button" disabled={!ok}>
              {t("pf_done")}
            </button>
          </form>
        )}
      </Sheet>
      {/* Поруч, а не всередині: дотики в шторці реквізитів не мають закривати цю. */}
      {pay.sheet}
    </>
  );
}

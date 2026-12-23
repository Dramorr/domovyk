// Об'єкт власника (PRP-CARD, ADR 0036): фото, адреса, ціна, смуга зі строком і рядки-розділи.
// Нижніх вкладок немає: кожен розділ — рядок зі станом, «Назад» повертає сюди. Рідкісне — у «⋯».

import { useCallback, useEffect, useState } from "react";

import {
  api,
  type Invite,
  type Lease,
  type LeaseSummary,
  type Listing,
  type ListingState,
  type Photo,
  type Property,
  type PropertyOverview,
  type RentOffer,
  type TenantCard,
} from "../api/client";
import { t, tn, type TextKey } from "../i18n";
import { Icon, type IconName } from "../icons";
import {
  dayMonth,
  isFresh,
  type Line,
  markSeen,
  metersLine,
  ownershipLine,
  paymentsLine,
  Rows,
  Ring, SectionRow,
  Strip,
} from "../sections";
import { confirm, type WebApp } from "../telegram";
import { areaText, Avatar, errorCode, errorText, formatAddress, formatDate, formatDateTime, formatPhone, roomsText, Screen, Sheet, SheetHead, toast } from "../ui";
import { IncomingApplications } from "./Applications";
import { LeaseBody, type LeaseNav } from "./LeaseCard";
import { inviteLink, isOpenLease, LeaseRows, rentText, shareLink } from "./Leases";
import { ListingSheet } from "./Listing";
import { PhotoSheet, PhotoSlider } from "./Photos";
import { OwnershipSheet } from "./Properties";
import { ShowingsBlock } from "./Showings";

type Nav = {
  onProfile: () => void;
  /** «Умови оренди» квартири (ADR 0027). */
  onTerms: () => void;
  /** Заявки й покази. */
  onApplications: () => void;
  onMeters: () => void;
  onHistory: () => void;
};

/** Чого бракує, щоб опублікувати, — по одному, у порядку дій власника. null — можна публікувати. */
function publishBlocker(prop: Property, hasTerms: boolean): string | null {
  if (prop.ownership_status === "unverified" || prop.ownership_status === "rejected") return t("row_inv_ownership");
  const c = prop.completeness;
  if (c && !c.publishable) return t("row_lst_profile", { min: String(c.publish_min) });
  if (!hasTerms) return t("row_inv_terms");
  return prop.ownership_status === "pending" ? t("row_lst_wait_own") : null;
}

function listingLine(listing: Listing | null, blocker: string | null): Line {
  if (listing?.on_hold) return { text: t("row_lst_held") };
  switch (listing?.status) {
    case "active":
      return { text: t("row_lst_active", { date: dayMonth(listing.published_at ?? listing.created_at) }) };
    case "paused":
      return { text: t("home_st_paused") };
    case "blocked":
      return { text: t("home_st_blocked"), tone: "bad" };
    default:
      return blocker ? { text: blocker } : { text: t("row_lst_none"), tone: "action" };
  }
}

function applicationsLine(ov: PropertyOverview): Line | null {
  if (ov.next_showing_at) return { text: t("row_app_showing", { when: formatDateTime(ov.next_showing_at) }) };
  return ov.open_applications ? { text: tn("apps_open", ov.open_applications) } : null;
}

export function PropertyCard({
  id,
  webApp,
  nav,
  leaseNav,
  onBack,
  onDeleted,
}: {
  id: string;
  webApp: WebApp;
  nav: Nav;
  leaseNav: LeaseNav;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const [prop, setProp] = useState<Property | null>(null);
  const [ov, setOv] = useState<PropertyOverview | null>(null);
  const [lease, setLease] = useState<Lease | null>(null);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [listingState, setListingState] = useState<ListingState | null>(null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(undefined);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [person, setPerson] = useState(false);
  const [ownership, setOwnership] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    const fail = (e: unknown) => setError(errorText(e));
    api.property(id).then(setProp).catch(fail);
    api
      .propertyOverview(id)
      .then(async (o) => {
        // Оренду — разом з етапом: інакше на мить видно рядки іншого етапу.
        setLease(o.lease_id ? await api.lease(o.lease_id) : null);
        setOv(o);
      })
      .catch(fail);
    api.listing(id).then(setListingState).catch(fail);
    api.rentOffer(id).then(setOffer).catch(fail);
  }, [id]);

  useEffect(() => {
    reload();
    api.photos(id).then(setPhotos).catch(() => setPhotos([]));
  }, [id, reload]);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      reload();
    } catch (e) {
      const code = errorCode(e);
      setError(code === "has_open_lease" ? t("prp_delete_has_lease") : code === "has_live_listing" ? t("prp_delete_has_listing") : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!prop || !ov) {
    return (
      <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" style={{ height: 268 }} />}</Screen>
    );
  }

  const openOwnership = () => setOwnership(true);
  const { stage, life } = ov;
  const verified = prop.ownership_status === "verified";
  const live = stage === "rented" || stage === "ending";
  const signing = stage === "signing";
  const free = !ov.lease_id;
  const missing = prop.completeness ? prop.completeness.total - prop.completeness.answered : 0;
  const filled = prop.completeness?.percent ?? 100;
  const tenant = lease?.members.find((m) => m.role === "responsible");
  const listing = listingState?.listing ?? null;
  const listed = listing && ["active", "paused"].includes(listing.status) ? listing : null;

  // «Запросити»: орендаря знайдено поза Домовиком — посилання на квартиру з її умовами (ADR 0027).
  // Чого бракує — каже рядок, тап веде туди, де це виправити.
  // Чогось бракує — тап веде одразу туди.
  const inviteNeeds = !verified ? openOwnership : !offer ? nav.onTerms : null;
  const share = () =>
    act(async () => {
      const inv = await api.newPropertyInvite(id);
      await shareLink(webApp, inviteLink(inv.token));
    });

  async function remove() {
    if (!(await confirm(webApp, t(prop?.ownership_status === "pending" ? "prp_delete_confirm_pending" : "prp_delete_confirm")))) return;
    setBusy(true);
    try {
      await api.deleteProperty(id);
      onDeleted();
    } catch (e) {
      const code = errorCode(e);
      toast(code === "has_open_lease" ? t("prp_delete_has_lease") : code === "has_live_listing" ? t("prp_delete_has_listing") : errorText(e));
      setBusy(false);
    }
  }

  type Item = { icon: IconName; label: string; danger?: boolean; go: () => void };
  const items: Item[] = [
    ...(stage === "renting" ? [{ icon: "userPlus" as const, label: t("row_invite"), go: inviteNeeds ?? (() => void share()) }] : []),
    ...(free && offer?.invite_expires_at
      ? [
          {
            icon: "link" as const,
            label: t("prp_menu_revoke", { date: formatDate(offer.invite_expires_at) }),
            go: () => void act(() => api.revokePropertyInvite(id)),
          },
        ]
      : []),
    ...(ov.has_history ? [{ icon: "key" as const, label: t("prp_history_title"), go: nav.onHistory }] : []),
    ...(free ? [{ icon: "trash" as const, label: t("prp_delete"), danger: true, go: () => void remove() }] : []),
  ];

  // Кружок: розділ щойно з'явився (почалась оренда) або змінився, відколи його відкривали.
  const opens = (section: string, version: string, go: () => void) => ({
    mark: !!life && isFresh(`${ov.lease_id}:${section}`, version),
    onClick: () => {
      markSeen(`${ov.lease_id}:${section}`, version);
      go();
    },
  });
  const metersRow = opens("meters", "1", nav.onMeters);
  const leaseId = ov.lease_id ?? "";

  const rows = (
    <Rows>
      {!free && tenant && (
        <SectionRow icon="chat" label={t("ls_tab_chat")} mark={ov.chat_unread} onClick={() => leaseNav.onChat(leaseId)} />
      )}
      {live && (
        <>
          {/* Кружок висить, доки не підтвердиш оплату. */}
          <SectionRow
            icon="wallet"
            label={t("pay_section")}
            line={paymentsLine(life, "landlord")}
            mark={!!life?.to_confirm || ov.now.code === "rent_overdue"}
            onClick={() => leaseNav.onSection(leaseId, "payments")}
          />
          <SectionRow icon="meter" label={t("mt_open")} line={metersLine(life)} {...metersRow} mark={metersRow.mark || !!life?.meters_due} />
        </>
      )}
      {/* Поки оформлюємо, умови й договір — на аркуші вище. */}
      {live && (
        <SectionRow
          icon="doc"
          label={t("ls_tab_contract")}
          {...opens("contract", life?.contract_signed_at ?? "1", () => leaseNav.onSection(leaseId, "contract"))}
        />
      )}
      {!live && (listed || ov.open_applications > 0) && (
        <SectionRow icon="users" label={t("prp_tab_applications")} line={applicationsLine(ov)} mark={signing ? ov.new_applications : 0} onClick={nav.onApplications} />
      )}
      {free && (
        <>
          <SectionRow icon="tag" label={t("lst_title")} line={listingLine(listing, publishBlocker(prop, !!offer))} onClick={() => setPublishing(true)} />
          <SectionRow icon="wallet" label={t("ro_title")} line={offer ? null : { text: t("row_ro_none"), tone: "action" }} onClick={nav.onTerms} />
        </>
      )}
      <SectionRow
        icon={<Ring percent={filled} />}
        label={t("pf_title")}
        line={missing > 0 ? { text: t("pf_completeness", { percent: String(filled) }), tone: free && !prop.completeness?.publishable ? "action" : "quiet" } : null}
        onClick={nav.onProfile}
      />
      {/* Підтверджено — розділу немає, лишається галочка біля адреси. */}
      {!verified && <SectionRow icon="shield" label={t("prp_card_ownership")} line={ownershipLine(prop.ownership_status)} onClick={openOwnership} />}
      {stage === "preparing" && (
        <SectionRow
          icon="userPlus"
          label={t("row_invite")}
          onClick={inviteNeeds ?? (() => !busy && void share())}
        />
      )}
    </Rows>
  );

  const facts = [
    roomsText(prop.rooms),
    prop.area ? areaText(prop.area) : null,
    prop.floor !== null && prop.floor !== undefined ? t("prp_floor_n", { n: String(prop.floor) }) : null,
  ].filter(Boolean);
  const until = ov.ends_on ? formatDate(ov.ends_on) : "";
  const hasPhotos = !!photos?.length;

  return (
    <Screen
      onBack={onBack}
      hero={{
        onMenu: items.length ? () => setMenu(true) : undefined,
        body: (
          <>
            {hasPhotos ? <PhotoSlider photos={photos} source={{ kind: "property", id }} /> : <span className="hero-empty" aria-hidden="true" />}
            {photos && (
              <button type="button" className={`hero-photos${hasPhotos ? "" : " is-empty"}`} onClick={() => setPhotoSheet(true)}>
                <Icon name="photo" size={18} />
                {hasPhotos ? t("hero_photos", { n: String(photos.length) }) : t("hero_photo_add")}
              </button>
            )}
          </>
        ),
      }}
    >
      <h1 className="page-title">
        {formatAddress(prop)}
        {verified && (
          <>
            {"\u00a0"}
            <button type="button" className="own-badge" aria-label={t("own_badge")} onClick={openOwnership}>
              <Icon name="check" size={14} />
            </button>
          </>
        )}
      </h1>
      <p className="page-lead">
        {live ? t(stage === "ending" ? "home_st_ending" : "prp_rented_until", { date: until }) : facts.join(", ")}
      </p>
      {tenant && (
        <p className="page-lead">
          {t("prp_tenant")}{" "}
          <button type="button" className="name-link" onClick={() => setPerson(true)}>
            {tenant.display_name}
          </button>
        </p>
      )}
      {/* Оформлюємо — ціна на аркуші договору. */}
      {!(signing && tenant) && <p className="page-price">{ov.price_amount ? rentText(ov.price_amount) : t("home_no_terms")}</p>}
      {error && <p className="error">{error}</p>}

      {stage === "renting" && ov.new_applications > 0 && (
        <Strip
          title={tn("apps_new", ov.new_applications)}
          sub={ov.answer_until ? t("strip_answer", { date: dayMonth(ov.answer_until) }) : ""}
          button={{ label: t("strip_open"), onClick: nav.onApplications }}
        />
      )}
      {signing && lease ? (
        <LeaseBody
          key={lease.id}
          l={lease}
          onChange={reload}
          section="main"
          webApp={webApp}
          onGone={reload}
          onEdit={leaseNav.onEdit}
          onInvite={(i: Invite) => leaseNav.onInvite(lease.id, i)}
          onPropose={leaseNav.onPropose}
        >
          {rows}
        </LeaseBody>
      ) : (
        rows
      )}

      {photoSheet && photos && <PhotoSheet propertyId={id} photos={photos} onChange={setPhotos} webApp={webApp} onClose={() => setPhotoSheet(false)} />}
      {publishing && (
        <ListingSheet
          prop={prop}
          state={listingState}
          offer={offer}
          noPhotos={photos?.length === 0}
          webApp={webApp}
          onChange={(next) => {
            setListingState(next);
            reload();
          }}
          onOwnership={openOwnership}
          onTerms={nav.onTerms}
          onProfile={nav.onProfile}
          onPhotos={() => setPhotoSheet(true)}
          onClose={() => setPublishing(false)}
        />
      )}
      {ownership && <OwnershipSheet id={id} onChange={reload} onClose={() => setOwnership(false)} />}
      {person && <TenantSheet leaseId={leaseId} onClose={() => setPerson(false)} />}
      {menu && (
        <Sheet label={t("prp_more")} onClose={() => setMenu(false)}>
          {(close) => (
            <>
              <SheetHead title={formatAddress(prop)} onClose={close} />
              <div className="menu-list">
                {items.map((x) => (
                  <button
                    key={x.label}
                    type="button"
                    className={`menu-row${x.danger ? " danger" : ""}`}
                    disabled={busy}
                    onClick={() => {
                      close();
                      x.go();
                    }}
                  >
                    <Icon name={x.icon} size={20} />
                    <span className="menu-label">{x.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </Sheet>
      )}
    </Screen>
  );
}

/** Хто орендує: коротко, без окремої сторінки. Номер сервер віддає лише в чинній оренді. */
function TenantSheet({ leaseId, onClose }: { leaseId: string; onClose: () => void }) {
  const [who, setWho] = useState<TenantCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.leaseTenant(leaseId).then(setWho).catch((e: unknown) => setError(errorText(e)));
  }, [leaseId]);
  return (
    <Sheet label={t("person_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("person_title")} onClose={close} />
          {who ? (
            <>
              <div className="tenant-who">
                <Avatar userId={who.user_id} version={who.avatar_version} name={who.display_name} size={64} />
                <div>
                  <p className="person-name">{who.display_name}</p>
                  {who.age != null && <p>{tn("person_age", who.age)}</p>}
                  <p>{t("person_since", { date: formatDate(who.member_since) })}</p>
                </div>
              </div>
              {who.phone && (
                <a className="button" href={`tel:${who.phone}`}>
                  <Icon name="phone" size={20} />
                  {t("person_call", { phone: formatPhone(who.phone) })}
                </a>
              )}
            </>
          ) : error ? (
            <p className="error">{error}</p>
          ) : (
            <div className="skeleton" />
          )}
        </>
      )}
    </Sheet>
  );
}

/** Розділ об'єкта окремим екраном: «Заявки й покази» або «Минулі оренди». */
export function PropertySectionScreen({
  id,
  section,
  webApp,
  onBack,
  onApplication,
  onOpenLease,
}: {
  id: string;
  section: "applications" | "history";
  webApp: WebApp;
  onBack: () => void;
  onApplication: (id: string) => void;
  onOpenLease: (id: string) => void;
}) {
  const [prop, setProp] = useState<Property | null>(null);
  const [past, setPast] = useState<LeaseSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.property(id).then(setProp).catch((e: unknown) => setError(errorText(e)));
    if (section === "history")
      api
        .leases()
        .then((all) => setPast(all.filter((l) => l.property_id === id && l.my_role === "landlord" && !isOpenLease(l.status))))
        .catch((e: unknown) => setError(errorText(e)));
  }, [id, section]);
  const title: TextKey = section === "applications" ? "prp_tab_applications" : "prp_history_title";
  return (
    <Screen onBack={onBack} title={t(title)} subtitle={prop ? formatAddress(prop) : undefined}>
      {error && <p className="error">{error}</p>}
      {section === "applications" ? (
        <>
          <IncomingApplications propertyId={id} onOpen={onApplication} />
          <ShowingsBlock propertyId={id} webApp={webApp} />
        </>
      ) : past ? (
        <LeaseRows items={past} webApp={webApp} showAddress={false} onOpen={onOpenLease} onHidden={(x) => setPast((xs) => xs?.filter((l) => l.id !== x) ?? null)} />
      ) : (
        !error && <div className="skeleton" />
      )}
    </Screen>
  );
}

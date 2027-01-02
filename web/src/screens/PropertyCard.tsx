// Об'єкт власника (PRP-CARD, ADR 0036): фото, адреса, ціна й рядки-розділи.
// Нижніх вкладок немає: кожен розділ — рядок зі станом, «Назад» повертає сюди. Рідкісне — у «⋯».

import { useCallback, useEffect, useRef, useState } from "react";

import {
  api,
  type Invite,
  type Lease,
  type LeaseOverview,
  type LeaseSummary,
  type Listing,
  type ListingState,
  type Photo,
  type Property,
  type PropertyOverview,
  type RentOffer,
} from "../api/client";
import { whoLeft } from "../dealCache";
import { t, tn } from "../i18n";
import { Icon, type IconName } from "../icons";
import {
  dayMonth,
  isFresh,
  type Line,
  markSeen,
  ownershipLine,
  paymentsLine,
  Rows,
  Ring, SectionRow,
  StateLine,
} from "../sections";
import { useLive } from "../live";
import { recall, remember } from "../memory";
import { confirm, type WebApp } from "../telegram";
import { areaText, Avatar, EmptyState, errorCode, errorText, formatAddress, formatDate, roomsText, Screen, Sheet, SheetHead, toast } from "../ui";
import { IncomingApplications } from "./Applications";
import { GuideRow } from "./Guide";
import { IncomeRow } from "./Income";
import { LeaseBody, type LeaseNav, onPath } from "./LeaseCard";
import { payTask, till } from "./LeasePaper";
import { inviteLink, isOpenLease, LeaseRows, rentText, shareLink } from "./Leases";
import { PhotoSheet, PhotoSlider, usePhotosAdded } from "./Photos";
import { OwnershipSheet } from "./Properties";
import { listingError } from "./RentTerms";
import { dayOf } from "./ShowingDays";
import { ShowingsRow } from "./Showings";
import { TenantLeft } from "./TenantLeft";
import { TenantSheet } from "./TenantSheet";
import { UpcomingDates } from "./Upcoming";

type Nav = {
  onProfile: () => void;
  /** «Умови оренди» квартири й оголошення (ADR 0027, 0039). */
  onTerms: () => void;
  onApplications: () => void;
  onHistory: () => void;
};

/** Стан оголошення й одна дія поруч (ADR 0041). Чого бракує для публікації, кажуть рядки нижче. */
function ListingStatus({ listing, canPublish, busy, onPause, onPublish }: { listing: Listing | null; canPublish: boolean; busy: boolean; onPause: () => void; onPublish: () => void }) {
  if (listing?.status === "blocked")
    return (
      <StateLine text={t("home_st_blocked")} tone="bad">
        {listing.block_reason
          ? t("lst_blocked_reason", { reason: listing.block_reason })
          : t("lst_closed_blocked", { date: formatDate(listing.closed_at) })}
      </StateLine>
    );
  const active = listing?.status === "active";
  const paused = listing?.status === "paused";
  return (
    <div className="lst-state">
      <StateLine text={t(active ? "lst_st_active" : paused ? "lst_st_paused" : "lst_st_none")} tone={active ? "good" : "quiet"} />
      {active ? (
        <button type="button" className="button secondary" disabled={busy} onClick={onPause}>
          {t("lst_pause")}
        </button>
      ) : (
        canPublish && (
          <button type="button" className="button" disabled={busy} onClick={onPublish}>
            {t(paused ? "lst_resume" : "lst_publish")}
          </button>
        )
      )}
    </div>
  );
}

/** Є нові заявки — рядок каже строк відповіді; скільки їх, написано праворуч. */
function applicationsLine(ov: PropertyOverview): Line | null {
  if (ov.new_applications > 0 && ov.answer_until) return { text: t("row_app_answer", { date: dayMonth(ov.answer_until) }) };
  if (ov.deals_waiting) return { text: t("home_st_deals"), tone: "action" };
  return ov.open_applications ? { text: tn("apps_open", ov.open_applications) } : null;
}

/** «8 листопада, 14 фото»: рік — лише коли не цей. Не заповнювали — без підпису. */
function moveInLine(x: PropertyOverview["move_in"]): Line | null {
  if (!x) return null;
  if (x.status !== "confirmed") return { text: t(x.status === "sent" ? "up_movein_sent" : "up_movein_draft") };
  const year = dayOf(x.at).slice(0, 4);
  const date = year === dayOf(new Date()).slice(0, 4) ? dayMonth(x.at) : `${dayMonth(x.at)} ${year}`;
  return { text: [date, x.photos ? t("hero_photos", { n: String(x.photos) }) : null].filter(Boolean).join(", ") };
}

/** «До серпня 2026»: коли скінчилась остання з минулих оренд. */
function pastLine(on: string | null | undefined): Line | null {
  return on ? { text: t("up_past_till", { date: `${dayMonth(on).split(" ")[1]} ${on.slice(0, 4)}` }) } : null;
}

type Known = { prop: Property; ov: PropertyOverview; lease: Lease | null; photos: Photo[] | null; market: ListingState | null; offer: RentOffer | null | undefined };

/** Зі списку квартир уже відомо, що це за квартира і який стан: сторінка відкривається одразу з цим. */
function fromList(id: string): Known | null {
  const prop = recall<Property[]>("properties")?.find((p) => p.id === id);
  const ov = recall<Record<string, PropertyOverview>>("property-states")?.[id];
  const lease = ov?.lease_id ? recall<Lease>(`lease:${ov.lease_id}`) : null;
  return prop && ov && (!ov.lease_id || lease) ? { prop, ov, lease, photos: null, market: null, offer: undefined } : null;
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
  // Повернулись із розділу — сторінка одразу та сама (memory.ts), свіже підтягнеться саме.
  const [known] = useState(() => recall<Known>(`property:${id}`) ?? fromList(id));
  const [prop, setProp] = useState<Property | null>(known?.prop ?? null);
  const [ov, setOv] = useState<PropertyOverview | null>(known?.ov ?? null);
  const [lease, setLease] = useState<Lease | null>(known?.lease ?? null);
  const [photos, setPhotos] = useState<Photo[] | null>(known?.photos ?? null);
  const [market, setMarket] = useState<ListingState | null>(known?.market ?? null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(known?.offer);
  useEffect(() => {
    if (prop && ov) remember(`property:${id}`, { prop, ov, lease, photos, market, offer } satisfies Known);
    if (!lease) return;
    // Аркуш оренди відкриється одразу з цим.
    remember(`lease:${lease.id}`, lease);
    if (ov) remember(`lease-overview:${lease.id}`, { lease_id: lease.id, stage: ov.stage, now: ov.now, life: ov.life } satisfies LeaseOverview);
  }, [id, prop, ov, lease, photos, market, offer]);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [menu, setMenu] = useState(false);
  const [person, setPerson] = useState(false);
  /** Орендар закрив заявку, з якої оформлювали оренду. */
  const [left, setLeft] = useState<string | null>(null);
  const [ownership, setOwnership] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useRef(0);
  const reload = useCallback(
    (quiet = false) => {
      const mine = ++run.current;
      // Відповідь попереднього запиту, що спізнилась, старіша за побачене — її відкидаємо.
      const fresh =
        <T,>(set: (x: T) => void) =>
        (x: T) => {
          if (mine === run.current) set(x);
        };
      const fail = (e: unknown) => {
        if (!quiet) setError(errorText(e));
      };
      api.property(id).then(fresh(setProp)).catch(fail);
      api
        .propertyOverview(id)
        // Оренду — разом з етапом: інакше на мить видно рядки іншого етапу.
        .then(async (o) => ({ o, l: o.lease_id ? await api.lease(o.lease_id) : null }))
        .then(
          fresh(({ o, l }) => {
            setLease(l);
            setOv(o);
            if (!l) whoLeft(id).then(setLeft).catch(() => undefined);
          }),
        )
        .catch(fail);
      api.listing(id).then(fresh(setMarket)).catch(fail);
      api.rentOffer(id).then(fresh(setOffer)).catch(fail);
    },
    [id],
  );
  useLive(() => reload(true));

  // Фото могли ще надсилатись, коли сторінку відкрили: новіший список не дає старій відповіді його затерти.
  const photosRun = useRef(0);
  const showPhotos = useCallback((next: Photo[]) => {
    photosRun.current += 1;
    setPhotos(next);
  }, []);
  usePhotosAdded(id, showPhotos);

  useEffect(() => {
    reload();
    const mine = ++photosRun.current;
    api
      .photos(id)
      .then((x) => mine === photosRun.current && setPhotos(x))
      .catch(() => mine === photosRun.current && setPhotos((now) => now ?? []));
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
  // Оформлюємо або чекаємо заїзду — на сторінці шлях оренди.
  const path = !!lease && (stage === "signing" || (live && onPath(lease)));
  // Живуть: угорі — орендар і найближчі дати, під ними — сама квартира (ADR 0062).
  const settled = live && !path;
  const free = !ov.lease_id;
  const missing = prop.completeness ? prop.completeness.total - prop.completeness.answered : 0;
  const filled = prop.completeness?.percent ?? 100;
  const tenant = lease?.members.find((m) => m.role === "responsible");
  const listing = market?.listing ?? null;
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
      remember("properties", recall<Property[]>("properties")?.filter((p) => p.id !== id));
      onDeleted();
    } catch (e) {
      const code = errorCode(e);
      toast(code === "has_open_lease" ? t("prp_delete_has_lease") : code === "has_live_listing" ? t("prp_delete_has_listing") : errorText(e));
      setBusy(false);
    }
  }

  /** Пауза, публікація, зняття: стан на сторінці міняється одразу. */
  const setStatus = (action: () => Promise<ListingState>) => {
    setBusy(true);
    action()
      .then((s) => {
        setMarket(s);
        reload();
      })
      .catch((e: unknown) => toast(listingError(e)))
      .finally(() => setBusy(false));
  };
  async function publish() {
    if (listing?.status === "paused") return api.publishListing(id);
    // Оголошення бере свіжі умови квартири перед кожною новою публікацією.
    await api.saveListing(id);
    return api.publishListing(id);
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
    ...(free && listed
      ? [
          {
            icon: "close" as const,
            label: t("lst_close"),
            danger: true,
            go: () => void confirm(webApp, t("lst_close_confirm")).then((ok) => ok && setStatus(() => api.closeListing(id))),
          },
        ]
      : []),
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
  const leaseId = ov.lease_id ?? "";

  const income = <IncomeRow propertyId={id} sure={settled || !!ov.last_ended_on} />;
  const guide = <GuideRow propertyId={id} shared={settled} webApp={webApp} />;
  const moveIn = <SectionRow icon="photo" label={t("mi_title")} line={moveInLine(ov.move_in)} onClick={() => leaseNav.onSection(leaseId, "move-in")} />;
  // Застосунок і сервер оновлюються не водночас: старий сервер цього поля ще не дає.
  const upcoming = (ov.upcoming ?? []).slice(0, 2);

  const rows = (
    <Rows>
      {settled && (
        <>
          {income}
          {guide}
          {moveIn}
        </>
      )}
      {/* Договір підписано, заїзд попереду: розділи — рядками під шляхом. */}
      {live && path && (
        <>
          {/* Кружок висить, доки не підтвердиш оплату. */}
          <SectionRow
            icon="wallet"
            label={t("pay_section")}
            line={paymentsLine(life, "landlord")}
            mark={!!life?.to_confirm || ov.now.code === "rent_overdue"}
            onClick={() => leaseNav.onSection(leaseId, "payments")}
          />
          <SectionRow icon="meter" label={t("mt_title")} mark={life?.meters === 0} onClick={() => leaseNav.onMeters(leaseId)} />
          <SectionRow
            icon="doc"
            label={t("ls_tab_contract")}
            {...opens("contract", life?.contract_signed_at ?? "1", () => leaseNav.onSection(leaseId, "contract"))}
          />
          {moveIn}
        </>
      )}
      {!live && (listed || ov.open_applications > 0) && (
        <SectionRow icon="users" label={t("prp_tab_applications")} line={applicationsLine(ov)} call={ov.new_applications > 0 ? tn("apps_new", ov.new_applications) : null} onClick={nav.onApplications} />
      )}
      {!live && listed && (
        <ShowingsRow
          propertyId={id}
          webApp={webApp}
          next={ov.next_showing_at}
          proposals={ov.showing_proposals}
          onApplication={leaseNav.onApplication}
          onChange={() => reload(true)}
        />
      )}
      {free && (
        <SectionRow
          icon="wallet"
          label={t("ro_title")}
          line={offer === null ? { text: t("row_ro_none"), tone: "action" } : null}
          onClick={nav.onTerms}
        />
      )}
      <SectionRow
        icon={<Ring percent={filled} />}
        label={t("pf_title")}
        line={
          free && prop.completeness && !prop.completeness.publishable
            ? { text: t("row_lst_profile", { min: String(prop.completeness.publish_min) }), tone: "action" }
            : missing > 0
              ? { text: t("pf_completeness", { percent: String(filled) }) }
              : null
        }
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
      {!settled && (
        <>
          {income}
          {guide}
        </>
      )}
      {ov.has_history && <SectionRow icon="history" label={t("prp_history_title")} line={pastLine(ov.last_ended_on)} onClick={nav.onHistory} />}
    </Rows>
  );

  const facts = [
    roomsText(prop.rooms),
    prop.area ? areaText(prop.area) : null,
    prop.floor !== null && prop.floor !== undefined ? t("prp_floor_n", { n: String(prop.floor) }) : null,
  ].filter(Boolean);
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
      <h1 className="page-title address">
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
      {/* Здано — строк, орендар і гроші на аркуші оренди. */}
      {!(live && path) && <p className="page-lead">{facts.join(", ")}</p>}
      {!live && !(path && tenant) && <p className="page-price">{ov.price_amount ? rentText(ov.price_amount) : t("home_no_terms")}</p>}
      {free && market && !listing?.on_hold && (
        <ListingStatus
          listing={listing}
          canPublish={market.readiness.ready}
          busy={busy}
          onPause={() => setStatus(() => api.pauseListing(id))}
          onPublish={() => setStatus(publish)}
        />
      )}
      {error && <p className="error">{error}</p>}

      {path && lease ? (
        <LeaseBody
          key={lease.id}
          l={lease}
          onChange={() => reload()}
          section="main"
          webApp={webApp}
          onGone={() => reload()}
          onEdit={leaseNav.onEdit}
          onInvite={(i: Invite) => leaseNav.onInvite(lease.id, i)}
          onChat={() => leaseNav.onChat(lease.id)}
          onListing={leaseNav.onListing}
          onPerson={() => setPerson(true)}
          onApplication={leaseNav.onApplication}
        >
          {rows}
        </LeaseBody>
      ) : (
        <>
          {settled && lease && (
            <>
              {/* Оренда — окремою сторінкою, звідси лише вхід (ADR 0061). Борг і оплата на підтвердженні важливіші за строк. */}
              <Rows>
                <SectionRow
                  icon={tenant ? <Avatar userId={tenant.user_id} version={tenant.avatar_version} name={tenant.display_name} size={44} /> : "key"}
                  label={tenant?.display_name ?? t("lp_kind")}
                  line={
                    life?.to_confirm || life?.next_charge?.status === "overdue"
                      ? paymentsLine(life, "landlord")
                      : { text: lease.status === "ending" ? till(lease) : t("up_rents", { till: till(lease) }) }
                  }
                  mark={lease.unread || payTask(life, true) || life?.meters === 0}
                  onClick={() => leaseNav.onLease(lease.id)}
                />
              </Rows>
              {upcoming.length > 0 && (
                <>
                  <h2 className="section-title">{t("up_title")}</h2>
                  <UpcomingDates items={upcoming} endsOn={ov.ends_on} />
                </>
              )}
              <h2 className="section-title">{t(prop.kind === "house" ? "prp_kind_house_plain" : "prp_kind_apartment_plain")}</h2>
            </>
          )}
          {rows}
        </>
      )}

      {photoSheet && photos && <PhotoSheet propertyId={id} photos={photos} onChange={showPhotos} webApp={webApp} onClose={() => setPhotoSheet(false)} />}
      {ownership && <OwnershipSheet id={id} onChange={() => reload()} onClose={() => setOwnership(false)} />}
      {person && <TenantSheet leaseId={leaseId} onClose={() => setPerson(false)} />}
      {left && <TenantLeft name={left} onProperty={() => setLeft(null)} onClose={() => setLeft(null)} />}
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

/** Розділ об'єкта окремим екраном: «Заявки» або «Минулі оренди». */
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
  const [prop, setProp] = useState<Property | null>(() => recall<Known>(`property:${id}`)?.prop ?? null);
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
  const subtitle = prop ? formatAddress(prop) : undefined;
  if (section === "applications") return <IncomingApplications propertyId={id} subtitle={subtitle} onBack={onBack} onOpen={onApplication} />;
  return (
    <Screen onBack={onBack} title={t("prp_history_title")} subtitle={subtitle}>
      {error && <p className="error">{error}</p>}
      {past?.length === 0 && <EmptyState pose="sleep">{t("ls_past_empty")}</EmptyState>}
      {past ? (
        <LeaseRows items={past} webApp={webApp} showAddress={false} onOpen={onOpenLease} onHidden={(x) => setPast((xs) => xs?.filter((l) => l.id !== x) ?? null)} />
      ) : (
        !error && <div className="skeleton" />
      )}
    </Screen>
  );
}

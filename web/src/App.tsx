import { useCallback, useEffect, useMemo, useState } from "react";

import { api, setInitData, type Attention, type Invite, type Lease, type Me, type Property, type RentOffer, type User } from "./api/client";
import { BOT_USERNAME, botLink } from "./config";
import { t } from "./i18n";
import { Chat } from "./screens/Chat";
import { PropertyList } from "./screens/LandlordHome";
import { LeaseCard, type LeaseNav, LeaseSectionScreen } from "./screens/LeaseCard";
import { InviteAccept, InviteShare, LeaseForm, LeaseNotifications, offerToKeep } from "./screens/Leases";
import { Explore, type ExploreNav } from "./screens/Explore";
import { PastLeases, TenantHome } from "./screens/TenantHome";
import { ModerationCase, ModerationQueue, SignatureReview } from "./screens/Moderation";
import { ConsentAndName, ModeChoice, PhoneStep } from "./screens/Onboarding";
import { ListingScreen } from "./screens/Listing";
import { FavoritesScreen, FilterScreen, ListingView, SavedSearches } from "./screens/Search";
import { Settings } from "./screens/Settings";
import { ApplicationScreen, MyApplications } from "./screens/Applications";
import { MetersScreen } from "./screens/Meters";
import { NotificationsScreen } from "./screens/Notifications";
import { Profile } from "./screens/Profile";
import { PropertyProfile } from "./screens/PropertyProfile";
import { NewProperty } from "./screens/Properties";
import { PropertyCard, PropertySectionScreen } from "./screens/PropertyCard";
import { getWebApp, openLink, openTelegramLink, startParam } from "./telegram";
import { errorText, Mascot, type Mode, NavContext, Screen, type Tab, Toaster } from "./ui";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string; retry: boolean }
  | { kind: "ready"; me: Me }
  | { kind: "deleted" };

type Route =
  | { name: "home" }
  | { name: "search" }
  | { name: "filter" }
  | { name: "saved" }
  | { name: "past-leases" }
  | { name: "profile" }
  | { name: "settings" }
  | { name: "new-property" }
  | { name: "property"; id: string }
  | { name: "profile-form"; id: string }
  | { name: "moderation" }
  | { name: "mod-case"; vid: string }
  | { name: "mod-sig"; sid: string }
  | { name: "lease"; id: string }
  | { name: "lease-section"; id: string; section: "payments" | "contract" }
  | { name: "property-section"; id: string; section: "applications" | "history" }
  | { name: "rent-offer"; id: string }
  | { name: "lease-edit"; id: string }
  | { name: "lease-propose"; id: string }
  | { name: "invite-share"; leaseId: string; invite: Invite }
  | { name: "invite"; token: string }
  | { name: "chat"; id: string }
  | { name: "lease-notify"; id: string }
  | { name: "notifications" }
  | { name: "meters"; leaseId?: string; propertyId?: string }
  | { name: "listing"; id: string }
  | { name: "listing-view"; id: string }
  | { name: "favorites" }
  | { name: "applications" }
  | { name: "application"; id: string }
  | { name: "app-chat"; id: string }
  | { name: "lease-from-app"; appId: string; propertyId: string; rent: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Екран із deep link (кнопки в сповіщеннях бота): prop_, lease_, chat_, meters_, pmeters_, inv_, mod. */
function routeFromStart(param: string | null, isStaff: boolean): Route[] {
  if (!param) return [];
  if (param === "mod" && isStaff) return [{ name: "moderation" }];
  if (param.startsWith("inv_")) return [{ name: "home" }, { name: "invite", token: param.slice(4) }];
  if (param === "searches") return [{ name: "search" }, { name: "saved" }];
  const app = param.startsWith("app_") ? param.slice(4) : "";
  if (UUID_RE.test(app)) return [{ name: "home" }, { name: "application", id: app }];
  const listing = param.startsWith("lst_") ? param.slice(4) : "";
  if (UUID_RE.test(listing)) return [{ name: "search" }, { name: "listing-view", id: listing }];
  const meters = param.startsWith("meters_") ? param.slice(7) : "";
  if (UUID_RE.test(meters)) {
    return [{ name: "home" }, { name: "lease", id: meters }, { name: "meters", leaseId: meters }];
  }
  const propMeters = param.startsWith("pmeters_") ? param.slice(8) : "";
  if (UUID_RE.test(propMeters)) {
    return [{ name: "home" }, { name: "property", id: propMeters }, { name: "meters", propertyId: propMeters }];
  }
  const leaseId = param.startsWith("lease_") ? param.slice(6) : param.startsWith("chat_") ? param.slice(5) : "";
  if (UUID_RE.test(leaseId)) {
    const base: Route[] = [{ name: "home" }, { name: "lease", id: leaseId }];
    return param.startsWith("chat_") ? [...base, { name: "chat", id: leaseId }] : base;
  }
  const id = param.startsWith("prop_") ? param.slice(5) : "";
  if (UUID_RE.test(id)) return [{ name: "home" }, { name: "property", id }];
  return [];
}

function modeForRoute(routes: Route[]): Mode | null {
  const root = routes[0]?.name;
  if (routes.some((r) => r.name === "invite") || root === "search") return "tenant";
  if (routes.some((r) => r.name === "property") || root === "moderation") return "landlord";
  return null;
}

export function App() {
  const webApp = getWebApp();
  const [state, setState] = useState<State>({ kind: "loading" });
  // Стек екранів усередині вкладки: «Назад» повертає на попередній.
  const [stack, setStack] = useState<Route[]>([{ name: "home" }]);
  const [modCount, setModCount] = useState<number | null>(null);
  // Непрочитані сповіщення (дзвіночок у шапці): оновлюємо на кожному переході.
  const [unread, setUnread] = useState(0);
  // Що чекає дії в кожному режимі: крапка біля перемикача, коли щось є в іншому.
  const [attention, setAttention] = useState<Attention | null>(null);

  // Чи є в орендаря жива оренда; null — ще не знаємо.
  const [renting, setRenting] = useState<boolean | null>(null);

  const route = stack[stack.length - 1];
  const push = (r: Route) => setStack((s) => [...s, r]);
  const back = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  const replace = (r: Route) => setStack((s) => [...s.slice(0, -1), r]);

  const load = useCallback(() => {
    if (!webApp) return;
    setInitData(webApp.initData);
    setState({ kind: "loading" });
    api
      .me()
      .then(async (me) => {
        const staff = me.user?.role === "moderator" || me.user?.role === "admin";
        const deep = routeFromStart(startParam(webApp), staff);
        // Посилання зі сповіщення саме перемикає режим (ADR 0006).
        const needed = modeForRoute(deep);
        if (needed && me.user?.mode && me.user.mode !== needed) {
          me = { ...me, user: await api.setMode(needed).catch(() => me.user) };
        }
        setState({ kind: "ready", me });
        if (deep.length) setStack(deep);
      })
      .catch((e: unknown) => setState({ kind: "error", message: errorText(e), retry: true }));
  }, [webApp]);

  useEffect(load, [load]);

  const user = state.kind === "ready" ? state.me.user : null;
  const isStaff = user?.role === "moderator" || user?.role === "admin";
  const ready = !!user && user.status !== "deleted" && user.status !== "banned" && user.has_phone;
  const atHome = route.name === "home";

  useEffect(() => {
    if (!ready || !atHome) return;
    if (isStaff)
      api
        .moderationSummary()
        .then((s) => setModCount(s.ownership_pending + (s.signatures_pending ?? 0)))
        .catch(() => setModCount(null));
  }, [ready, isStaff, atHome]);

  useEffect(() => {
    if (!ready) return;
    api
      .notificationsUnread()
      .then((r) => setUnread(r.unread))
      .catch(() => undefined);
    api
      .attention()
      .then(setAttention)
      .catch(() => undefined);
  }, [ready, stack]);

  // Перехід зі сповіщення в стрічці: той самий deep link, що й у кнопці бота.
  const openStart = useCallback(
    (start: string) => {
      const routes = routeFromStart(start, isStaff);
      if (!routes.length) return;
      const needed = modeForRoute(routes);
      if (needed && user?.mode && user.mode !== needed) {
        api
          .setMode(needed)
          .then((u) => setState((s) => (s.kind === "ready" ? { kind: "ready", me: { ...s.me, user: u } } : s)))
          .catch(() => undefined);
      }
      setStack(routes);
    },
    [isStaff, user?.mode],
  );

  // Розділи меню відкриваються поверх головної: [головна, розділ, …].
  const activeTab: Tab | null = (() => {
    if (stack.length === 1 && stack[0]?.name === "home") return "home";
    const section = stack[1]?.name ?? stack[0]?.name;
    if (section === "search" || section === "moderation" || section === "profile" || section === "settings") return section;
    return null;
  })();

  // До вибору режиму — тема орендаря (основний бренд); синя — лише в режимі власника.
  const mode: Mode = user?.mode ?? "tenant";
  // Свій акцентний колір для кожного режиму (styles.css, :root[data-mode]).
  useEffect(() => {
    document.documentElement.dataset.mode = mode;
  }, [mode]);
  const switchMode = useCallback(() => {
    const next: Mode = mode === "tenant" ? "landlord" : "tenant";
    api
      .setMode(next)
      .then((u) => {
        setState((s) => (s.kind === "ready" ? { kind: "ready", me: { ...s.me, user: u } } : s));
        setStack([{ name: "home" }]);
      })
      .catch(() => undefined);
  }, [mode]);

  const nav = useMemo(
    () => ({
      active: activeTab,
      mode,
      isStaff,
      modCount,
      // Без оренди головна і є пошуком — другий пункт меню вів би туди ж.
      searchInMenu: renting !== false,
      unread,
      openNotifications: () => setStack((s) => [...s, { name: "notifications" }]),
      otherWaiting: attention ? (mode === "tenant" ? attention.landlord : attention.tenant) : 0,
      userName: user?.display_name ?? "",
      // Будь-який розділ — поверх головної: «Назад» завжди веде туди.
      go: (tab: Tab) => setStack(tab === "home" ? [{ name: "home" }] : [{ name: "home" }, { name: tab }]),
      switchMode,
      openLink: (url: string) => openLink(webApp, url),
      openTelegram: (url: string) => openTelegramLink(webApp, url),
      links: {
        terms: state.kind === "ready" ? state.me.consent.terms_url : "",
        privacy: state.kind === "ready" ? state.me.consent.privacy_url : "",
        about: new URL(`${import.meta.env.BASE_URL}../`, window.location.href).href,
        bot: botLink(),
      },
    }),
    [activeTab, mode, isStaff, modCount, renting, unread, attention, switchMode, user?.display_name, webApp, state],
  );

  if (!webApp) {
    return (
      <Screen center>
        <Mascot />
        <p>{t("open_in_telegram")}</p>
        {BOT_USERNAME && (
          <div className="home-cta">
            <a className="button" href={`https://t.me/${BOT_USERNAME}`}>
              {t("open_bot")}
            </a>
          </div>
        )}
      </Screen>
    );
  }

  if (state.kind === "loading") {
    return (
      <Screen>
        <div className="skeleton" style={{ height: 160 }} />
        <div className="skeleton" />
        <div className="skeleton" />
      </Screen>
    );
  }
  if (state.kind === "error") {
    return (
      <Screen center>
        <Mascot pose="lantern" />
        <p>{state.message}</p>
        {state.retry && (
          <div className="home-cta">
            <button className="button" onClick={load}>
              {t("retry")}
            </button>
          </div>
        )}
      </Screen>
    );
  }
  if (state.kind === "deleted") {
    return (
      <Screen center>
        <Mascot pose="lantern" />
        <p>{t("prof_deleted")}</p>
      </Screen>
    );
  }

  const { me } = state;
  const setUser = (u: User) => setState({ kind: "ready", me: { ...me, user: u } });

  if (!user || user.status === "deleted") {
    return <ConsentAndName me={me} webApp={webApp} onRegistered={setUser} />;
  }
  if (user.status === "banned") {
    // Стани акаунта, що перехоплюють усе (BOT_FLOWS §0.5): спокійно, без маскота й жартів.
    return (
      <Screen center>
        <h1>{t("banned_title")}</h1>
        <p>{t("banned_text")}</p>
      </Screen>
    );
  }
  if (!user.has_phone) {
    return <PhoneStep webApp={webApp} onDone={setUser} />;
  }
  if (!user.mode) {
    return <ModeChoice onDone={setUser} />;
  }

  // Куди ведуть рядки оренди — однаково з об'єкта, з головної орендаря й зі сторінки оренди.
  const leaseNav: LeaseNav = {
    onChat: (id) => push({ name: "chat", id }),
    onMeters: (leaseId) => push({ name: "meters", leaseId }),
    onSection: (id, section) => push({ name: "lease-section", id, section }),
    onEdit: (lease) => push({ name: "lease-edit", id: lease.id }),
    onInvite: (leaseId, invite) => push({ name: "invite-share", leaseId, invite }),
    onPropose: (lease) => push({ name: "lease-propose", id: lease.id }),
  };

  const exploreNav: ExploreNav = {
    onListing: (id) => push({ name: "listing-view", id }),
    onApplication: (id) => push({ name: "application", id }),
    onApplications: () => push({ name: "applications" }),
    onFavorites: () => push({ name: "favorites" }),
    onSaved: () => push({ name: "saved" }),
    onFilter: () => push({ name: "filter" }),
    onPast: () => push({ name: "past-leases" }),
  };

  let screen: JSX.Element;
  switch (route.name) {
    case "profile":
      screen = (
        <Profile
          user={user}
          webApp={webApp}
          onBack={stack.length > 1 ? back : undefined}
          onUserChange={setUser}
          onDeleted={() => setState({ kind: "deleted" })}
        />
      );
      break;
    case "settings":
      screen = (
        <Settings
          user={user}
          onUserChange={setUser}
          onBack={stack.length > 1 ? back : undefined}
          onLeaseNotify={(id) => push({ name: "lease-notify", id })}
        />
      );
      break;
    case "search":
      screen = (
        <Explore webApp={webApp} nav={{ ...exploreNav, onPast: undefined }} onBack={stack.length > 1 ? back : undefined} />
      );
      break;
    case "filter":
      screen = <FilterScreen onDone={back} />;
      break;
    case "saved":
      screen = <SavedSearches onBack={back} onPick={back} />;
      break;
    case "past-leases":
      screen = <PastLeases webApp={webApp} onBack={back} onOpen={(id) => push({ name: "lease", id })} />;
      break;
    case "listing-view":
      screen = (
        <ListingView
          key={route.id}
          id={route.id}
          webApp={webApp}
          onBack={back}
          onApplication={(id) => push({ name: "application", id })}
        />
      );
      break;
    case "applications":
      screen = <MyApplications onBack={back} onOpen={(id) => push({ name: "application", id })} />;
      break;
    case "application":
      screen = (
        <ApplicationScreen
          key={route.id}
          id={route.id}
          webApp={webApp}
          onBack={back}
          onChat={() => push({ name: "app-chat", id: route.id })}
          onListing={(id) => push({ name: "listing-view", id })}
          onOpenLease={(id) => push({ name: "lease", id })}
          onShowings={(id) => push({ name: "property-section", id, section: "applications" })}
          onCreateLease={(card) =>
            push({ name: "lease-from-app", appId: card.id, propertyId: card.listing.property_id, rent: card.listing.price_amount })
          }
        />
      );
      break;
    case "app-chat":
      screen = <Chat key={`app:${route.id}`} source={{ kind: "application", id: route.id }} onBack={back} />;
      break;
    case "lease-from-app":
      screen = (
        <LeaseFormLoader
          propertyId={route.propertyId}
          applicationId={route.appId}
          initialRent={route.rent}
          onBack={back}
          onSaved={(lease) => replace({ name: "property", id: lease.property_id })}
        />
      );
      break;
    case "favorites":
      screen = <FavoritesScreen onBack={back} onOpen={(id) => push({ name: "listing-view", id })} />;
      break;
    case "new-property":
      screen = <NewProperty onBack={back} onCreated={(p) => replace({ name: "property", id: p.id })} />;
      break;
    case "property":
      screen = (
        <PropertyCard
          key={route.id}
          id={route.id}
          webApp={webApp}
          onBack={back}
          nav={{
            onProfile: () => push({ name: "profile-form", id: route.id }),
            onListing: () => push({ name: "listing", id: route.id }),
            onTerms: () => push({ name: "rent-offer", id: route.id }),
            onApplications: () => push({ name: "property-section", id: route.id, section: "applications" }),
            onMeters: () => push({ name: "meters", propertyId: route.id }),
            onHistory: () => push({ name: "property-section", id: route.id, section: "history" }),
          }}
          leaseNav={leaseNav}
          onDeleted={back}
        />
      );
      break;
    case "property-section":
      screen = (
        <PropertySectionScreen
          key={`${route.id}:${route.section}`}
          id={route.id}
          section={route.section}
          webApp={webApp}
          onBack={back}
          onApplication={(id) => push({ name: "application", id })}
          onOpenLease={(id) => push({ name: "lease", id })}
        />
      );
      break;
    case "lease-section":
      screen = (
        <LeaseSectionScreen key={`${route.id}:${route.section}`} id={route.id} section={route.section} webApp={webApp} nav={leaseNav} onBack={back} />
      );
      break;
    case "listing":
      screen = (
        <ListingScreen
          key={route.id}
          id={route.id}
          webApp={webApp}
          onBack={back}
          onProfile={() => push({ name: "profile-form", id: route.id })}
          onTerms={() => push({ name: "rent-offer", id: route.id })}
        />
      );
      break;
    case "meters":
      screen = (
        <MetersScreen
          key={route.leaseId ?? route.propertyId}
          leaseId={route.leaseId}
          propertyId={route.propertyId}
          webApp={webApp}
          onBack={back}
        />
      );
      break;
    case "profile-form":
      screen = <PropertyProfile key={route.id} id={route.id} onBack={back} />;
      break;
    case "moderation":
      screen = (
        <ModerationQueue
          onBack={stack.length > 1 ? back : undefined}
          onOpen={(vid) => push({ name: "mod-case", vid })}
          onOpenSignature={(sid) => push({ name: "mod-sig", sid })}
        />
      );
      break;
    case "mod-sig":
      screen = <SignatureReview key={route.sid} sid={route.sid} onBack={back} />;
      break;
    case "mod-case":
      screen = <ModerationCase key={route.vid} vid={route.vid} onBack={back} />;
      break;
    case "lease":
      screen = (
        <LeaseCard
          key={route.id}
          id={route.id}
          webApp={webApp}
          onBack={back}
          nav={leaseNav}
          onLandlord={(propertyId) =>
            // Власник живої оренди бачить її на сторінці квартири (ADR 0023).
            setStack((s) => {
              const rest = s.slice(0, -1);
              const prev = rest[rest.length - 1];
              return prev?.name === "property" && prev.id === propertyId ? rest : [...rest, { name: "property", id: propertyId }];
            })
          }
        />
      );
      break;
    case "lease-edit":
      screen = (
        <LeaseFormLoader
          leaseId={route.id}
          onBack={back}
          onSaved={(lease) => {
            back();
            void offerToKeep(webApp, lease);
          }}
        />
      );
      break;
    case "rent-offer":
      screen = <RentOfferLoader propertyId={route.id} onBack={back} onSaved={back} />;
      break;
    case "lease-propose":
      screen = <LeaseFormLoader leaseId={route.id} propose onBack={back} onSaved={back} />;
      break;
    case "invite-share":
      screen = <InviteShare invite={route.invite} webApp={webApp} onDone={back} />;
      break;
    case "invite":
      screen = (
        <InviteAccept
          token={route.token}
          onBack={back}
          onJoined={(lease) => setStack([{ name: "home" }, { name: "lease", id: lease.id }])}
        />
      );
      break;
    case "chat":
      screen = <Chat key={route.id} source={{ kind: "lease", id: route.id }} onBack={back} />;
      break;
    case "notifications":
      screen = <NotificationsScreen onBack={back} onOpen={openStart} onRead={() => setUnread(0)} />;
      break;
    case "lease-notify":
      screen = <LeaseNotifications id={route.id} onBack={back} />;
      break;
    case "home":
      // Головна = робочий екран режиму: власність (власник) або моя оренда (орендар).
      screen =
        mode === "landlord" ? (
          <PropertyList
            onOpen={(id) => push({ name: "property", id })}
            onNew={() => push({ name: "new-property" })}
          />
        ) : (
          <TenantHome
            webApp={webApp}
            nav={leaseNav}
            onOpen={(id) => push({ name: "lease", id })}
            explore={exploreNav}
            onRenting={setRenting}
          />
        );
      break;
  }

  return (
    <NavContext.Provider value={nav}>
      {screen}
      <Toaster />
    </NavContext.Provider>
  );
}

/** Форма оренди потребує об'єкт (нова) або саму оренду (зміна умов) — довантажуємо їх. */
function LeaseFormLoader({
  propertyId,
  leaseId,
  onBack,
  onCreated,
  onSaved,
  onOpenLease,
  propose = false,
  applicationId,
  initialRent,
}: {
  propertyId?: string;
  leaseId?: string;
  onBack: () => void;
  onCreated?: (lease: Lease, invite: Invite) => void;
  onSaved?: (lease: Lease) => void;
  onOpenLease?: (id: string) => void;
  propose?: boolean;
  applicationId?: string;
  initialRent?: number;
}) {
  const [property, setProperty] = useState<Property | null>(null);
  const [lease, setLease] = useState<Lease | null>(null);
  // Нова оренда — заготовка з умов квартири (ADR 0027); undefined — ще вантажимо.
  const [offer, setOffer] = useState<RentOffer | null | undefined>(propertyId && !leaseId ? undefined : null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (propertyId) api.property(propertyId).then(setProperty).catch((e: unknown) => setError(errorText(e)));
    if (propertyId && !leaseId) api.rentOffer(propertyId).then(setOffer).catch(() => setOffer(null));
    if (leaseId) api.lease(leaseId).then(setLease).catch((e: unknown) => setError(errorText(e)));
  }, [propertyId, leaseId]);
  if ((propertyId && !property) || (leaseId && !lease) || offer === undefined) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" />}</Screen>;
  }
  return (
    <LeaseForm
      property={property ?? undefined}
      lease={lease ?? undefined}
      propose={propose}
      onBack={onBack}
      onCreated={onCreated}
      onSaved={onSaved}
      onOpenLease={onOpenLease}
      applicationId={applicationId}
      initialRent={initialRent}
      offer={offer}
    />
  );
}

/** «Умови оренди» квартири (ADR 0027): та сама форма, що й умови оренди, без дати початку. */
function RentOfferLoader({ propertyId, onBack, onSaved }: { propertyId: string; onBack: () => void; onSaved: () => void }) {
  const [property, setProperty] = useState<Property | null>(null);
  const [offer, setOffer] = useState<RentOffer | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.property(propertyId).then(setProperty).catch((e: unknown) => setError(errorText(e)));
    api.rentOffer(propertyId).then(setOffer).catch((e: unknown) => setError(errorText(e)));
  }, [propertyId]);
  if (!property || offer === undefined) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" />}</Screen>;
  }
  return <LeaseForm property={property} offer={offer} offerMode onBack={onBack} onOfferSaved={onSaved} />;
}

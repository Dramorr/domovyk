import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { api, ApiFailure, type Attention, type AuthState, endSession, type Invite, type Lease, type ListingSummary, type Me, restoreSession, type User } from "./api/client";
import { forgetDeals } from "./dealCache";
import { t } from "./i18n";
import { Chat } from "./screens/Chat";
import { PropertyList } from "./screens/LandlordHome";
import { LeaseCard, type LeaseNav, LeaseSectionScreen } from "./screens/LeaseCard";
import { LeaseSigned } from "./screens/LeaseSigned";
import { InviteAccept, InviteShare, LeaseForm, LeaseNotifications, offerToKeep } from "./screens/Leases";
import { FeedbackSheet } from "./screens/Feedback";
import { Explore, showForMe, type ExploreNav } from "./screens/Explore";
import { PastLeases, TenantHome } from "./screens/TenantHome";
import { ModerationCase, ModerationQueue, SignatureReview } from "./screens/Moderation";
import { NameGate } from "./screens/Auth";
import { Guest, ModeChoice, PhoneStep } from "./screens/Onboarding";
import { ListingView } from "./screens/Search";
import { Settings } from "./screens/Settings";
import { ApplicationScreen, MyApplications, PastApplications } from "./screens/Applications";
import { MetersScreen } from "./screens/Meters";
import { NotificationsScreen } from "./screens/Notifications";
import { Profile } from "./screens/Profile";
import { PropertyProfile } from "./screens/PropertyProfile";
import { NewProperty } from "./screens/Properties";
import { RentTerms } from "./screens/RentTerms";
import { PropertyCard, PropertySectionScreen } from "./screens/PropertyCard";
import { LiveContext, usePulse } from "./live";
import { forgetAll } from "./memory";
import { BROWSER_APP, getWebApp, openLink, startParam } from "./telegram";
import { scrollBack, travel } from "./travel";
import { errorText, Mascot, MeContext, type Mode, NavContext, Screen, type Tab, Toaster } from "./ui";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string; retry: boolean }
  | { kind: "ready"; me: Me }
  /** Ще не увійшли; `auth` — що знаємо про людину з її Telegram, null — звичайний браузер. */
  | { kind: "guest"; auth: AuthState | null }
  | { kind: "deleted" };

type Route =
  | { name: "home" }
  | { name: "search" }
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
  | { name: "invite-share"; leaseId: string; invite: Invite }
  | { name: "invite"; token: string }
  | { name: "chat"; id: string }
  | { name: "lease-notify"; id: string }
  | { name: "notifications" }
  | { name: "meters"; leaseId?: string; propertyId?: string }
  | { name: "listing-view"; id: string }
  | { name: "map"; item: ListingSummary }
  | { name: "applications" }
  | { name: "past-applications" }
  | { name: "application"; id: string }
  | { name: "app-chat"; id: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Екран із deep link (кнопки в сповіщеннях бота): prop_, lease_, chat_, meters_, pmeters_, inv_, mod. */
function routeFromStart(param: string | null, isStaff: boolean): Route[] {
  if (!param) return [];
  if (param === "mod" && isStaff) return [{ name: "moderation" }];
  if (param.startsWith("inv_")) return [{ name: "home" }, { name: "invite", token: param.slice(4) }];
  if (param === "searches") {
    showForMe();
    return [{ name: "search" }];
  }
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

/** Стек екранів: рух між ними й прокрутка, яку «Назад» повертає на місце. */
function useStack() {
  const [stack, show] = useState<Route[]>([{ name: "home" }]);
  // Перехід малює стек трохи згодом (travel.ts), а наступний крок відштовхується від цього.
  const now = useRef(stack);
  const left = useRef<number[]>([]);
  const land = useRef<number | null>(null);
  const setStack = useCallback((next: Route[] | ((s: Route[]) => Route[])) => {
    const from = now.current;
    const to = typeof next === "function" ? next(from) : next;
    if (to === from) return;
    now.current = to;
    const grew = to.length - from.length;
    left.current[from.length - 1] = window.scrollY;
    // Та сама сторінка, з якої йшли, — на те саме місце; нова — згори.
    const same = grew < 0 && from[to.length - 1] === to[to.length - 1];
    const y = same ? (left.current[to.length - 1] ?? 0) : 0;
    left.current.length = Math.min(left.current.length, to.length);
    const update = () => {
      land.current = y;
      show(to);
    };
    // Уже на головній і просимо головну: сторінка та сама, переходу немає.
    if (!grew && from.length === 1 && from[0]?.name === to[0]?.name) update();
    else travel(grew > 0 ? "forward" : grew < 0 ? "back" : "fade", update);
  }, []);
  useLayoutEffect(() => {
    if (land.current === null) return;
    scrollBack(land.current);
    land.current = null;
  }, [stack]);
  return { stack, setStack };
}

export function App() {
  const webApp = getWebApp() ?? BROWSER_APP;
  const [state, setState] = useState<State>({ kind: "loading" });
  // Стек екранів усередині вкладки: «Назад» повертає на попередній.
  const { stack, setStack } = useStack();
  const [modCount, setModCount] = useState<number | null>(null);
  // Непрочитані сповіщення (дзвіночок у шапці): оновлюємо на кожному переході.
  const [unread, setUnread] = useState(0);
  // Що чекає дії в кожному режимі: крапка біля перемикача, коли щось є в іншому.
  const [attention, setAttention] = useState<Attention | null>(null);

  // «Написати нам» відкрито — поверх будь-якого екрана.
  const [writing, setWriting] = useState(false);

  // Чи є в орендаря жива оренда; null — ще не знаємо.
  const [renting, setRenting] = useState<boolean | null>(null);
  // Завершені оренди без живої: на головній карта, тож до них веде меню.
  const [pastLeases, setPastLeases] = useState(false);
  const onLeases = useCallback((live: boolean, past: boolean) => {
    setRenting(live);
    setPastLeases(!live && past);
  }, []);

  const route = stack[stack.length - 1];
  const push = (r: Route) => setStack((s) => [...s, r]);
  const back = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  const replace = (r: Route) => setStack((s) => [...s.slice(0, -1), r]);

  /** Без сесії: у Telegram питаємо, чи є акаунт, у браузері — одразу вхід. */
  const askLogin = useCallback(() => {
    forgetDeals();
    forgetAll();
    setStack([{ name: "home" }]);
    if (!webApp.initData) return setState({ kind: "guest", auth: null });
    setState({ kind: "loading" });
    api
      .authState()
      .then((auth) => setState({ kind: "guest", auth }))
      .catch((e: unknown) => setState({ kind: "error", message: errorText(e), retry: true }));
  }, [webApp, setStack]);

  const load = useCallback(() => {
    if (!restoreSession(webApp.initData, webApp.initDataUnsafe.user?.id, askLogin)) return askLogin();
    setState({ kind: "loading" });
    api
      .me()
      .then(async (me) => {
        const staff = me.user.role === "moderator" || me.user.role === "admin";
        const deep = routeFromStart(startParam(webApp), staff);
        // Посилання зі сповіщення саме перемикає режим (ADR 0006).
        const needed = modeForRoute(deep);
        if (needed && me.user.mode && me.user.mode !== needed) {
          me = { ...me, user: await api.setMode(needed).catch(() => me.user) };
        }
        setState({ kind: "ready", me });
        if (deep.length) setStack(deep);
      })
      .catch((e: unknown) => {
        // Сесія скінчилась — askLogin уже показав вхід.
        if (e instanceof ApiFailure && e.kind === "unauthorized") return;
        setState({ kind: "error", message: errorText(e), retry: true });
      });
  }, [webApp, askLogin, setStack]);

  useEffect(load, [load]);

  const user = state.kind === "ready" ? state.me.user : null;
  const person = useMemo(() => user && { user_id: user.id, display_name: user.display_name, avatar_version: user.avatar_version }, [user]);
  const isStaff = user?.role === "moderator" || user?.role === "admin";
  const ready = !!user && user.status !== "deleted" && user.status !== "banned" && user.has_phone && user.has_name;
  const atHome = route.name === "home";

  const tick = usePulse(ready);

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
  }, [ready, stack, tick]);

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
    [isStaff, user?.mode, setStack],
  );

  // Розділи меню відкриваються поверх головної: [головна, розділ, …].
  const activeTab: Tab | null = (() => {
    if (stack.length === 1 && stack[0]?.name === "home") return "home";
    const section = stack[1]?.name ?? stack[0]?.name;
    if (section === "search" || section === "applications" || section === "past-leases" || section === "moderation" || section === "profile" || section === "settings") return section;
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
  }, [mode, setStack]);

  const nav = useMemo(
    () => ({
      active: activeTab,
      mode,
      isStaff,
      modCount,
      // Без оренди головна і є пошуком — другий пункт меню вів би туди ж.
      searchInMenu: renting !== false,
      pastInMenu: pastLeases,
      unread,
      openNotifications: () => setStack((s) => [...s, { name: "notifications" }]),
      otherWaiting: attention ? (mode === "tenant" ? attention.landlord : attention.tenant) : 0,
      userName: user?.display_name ?? "",
      // Будь-який розділ — поверх головної: «Назад» завжди веде туди.
      go: (tab: Tab) => setStack(tab === "home" ? [{ name: "home" }] : [{ name: "home" }, { name: tab }]),
      switchMode,
      openLink: (url: string) => openLink(webApp, url),
      writeUs: () => setWriting(true),
      links: {
        terms: state.kind === "ready" ? state.me.consent.terms_url : "",
        privacy: state.kind === "ready" ? state.me.consent.privacy_url : "",
        about: new URL(`${import.meta.env.BASE_URL}../`, window.location.href).href,
      },
    }),
    [activeTab, mode, isStaff, modCount, renting, pastLeases, unread, attention, switchMode, user?.display_name, webApp, state, setStack],
  );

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

  const banned = (
    // Стани акаунта, що перехоплюють усе (BOT_FLOWS §0.5): спокійно, без маскота й жартів.
    <Screen center>
      <h1>{t("banned_title")}</h1>
      <p>{t("banned_text")}</p>
    </Screen>
  );
  if (state.kind === "guest") {
    if (state.auth?.banned) return banned;
    return <Guest auth={state.auth} webApp={webApp} onEntered={load} onAuth={(auth) => setState({ kind: "guest", auth })} />;
  }

  const { me } = state;
  const setUser = (u: User) => setState({ kind: "ready", me: { ...me, user: u } });

  if (!user) return null;
  if (user.status === "banned") return banned;
  if (!user.has_phone) {
    return <PhoneStep webApp={webApp} onDone={setUser} />;
  }
  if (!user.has_name) {
    return <NameGate onDone={setUser} />;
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
    onListing: (id) => push({ name: "listing-view", id }),
    onApplication: (id) => push({ name: "application", id }),
  };

  const exploreNav: ExploreNav = {
    onListing: (id) => push({ name: "listing-view", id }),
    onMap: (item) => push({ name: "map", item }),
    onApplications: () => push({ name: "applications" }),
  };

  /** До сторінки об'єкта: вона вже є в стосі — повертаємось до неї, а не відкриваємо другу. */
  const toProperty = (id: string) =>
    setStack((s) => {
      const at = s.map((r) => r.name === "property" && r.id === id).lastIndexOf(true);
      return at >= 0 ? s.slice(0, at + 1) : [...s.slice(0, -1), { name: "property", id }];
    });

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
          ownTelegram={!!webApp.initData && webApp.initDataUnsafe.user?.id === user.telegram_uid}
          onLogout={() => {
            // Сервер міг і не почути: на цьому пристрої все одно виходимо.
            void api.logout().catch(() => undefined).finally(() => {
              endSession();
              askLogin();
            });
          }}
        />
      );
      break;
    case "search":
      screen = (
        <Explore webApp={webApp} nav={exploreNav} onBack={stack.length > 1 ? back : undefined} />
      );
      break;
    case "map":
      screen = <Explore key={route.item.id} webApp={webApp} nav={exploreNav} focus={route.item} onBack={back} />;
      break;
    case "past-leases":
      screen = <PastLeases webApp={webApp} onBack={back} onOpen={(id) => push({ name: "lease", id })} />;
      break;
    case "listing-view":
      screen = (
        <ListingView
          key={route.id}
          id={route.id}
          me={user}
          webApp={webApp}
          onBack={back}
          onApplication={(id) => push({ name: "application", id })}
          onMap={exploreNav.onMap}
        />
      );
      break;
    case "applications":
      screen = <MyApplications onBack={back} onOpen={(id) => push({ name: "application", id })} onHistory={() => push({ name: "past-applications" })} />;
      break;
    case "past-applications":
      screen = <PastApplications onBack={back} onOpen={(id) => push({ name: "application", id })} />;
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
          onApplication={(id) => push({ name: "application", id })}
          onRentOffer={(id) => push({ name: "rent-offer", id })}
          leaseNav={leaseNav}
          onProperty={toProperty}
          onLease={(id) => replace({ name: "lease", id })}
        />
      );
      break;
    case "app-chat":
      screen = <Chat key={`app:${route.id}`} source={{ kind: "application", id: route.id }} onBack={back} />;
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
          // Власник живої оренди бачить її на сторінці квартири (ADR 0023).
          onLandlord={toProperty}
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
            if (lease) void offerToKeep(webApp, lease);
          }}
        />
      );
      break;
    case "rent-offer":
      screen = (
        <RentTerms key={route.id} id={route.id} onBack={back} />
      );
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
            onLeases={onLeases}
          />
        );
      break;
  }

  return (
    <NavContext.Provider value={nav}>
      <MeContext.Provider value={person}>
        <LiveContext.Provider value={tick}>
          {screen}
          <LeaseSigned userId={user.id} mode={mode} />
        </LiveContext.Provider>
      </MeContext.Provider>
      {writing && <FeedbackSheet onClose={() => setWriting(false)} />}
      <Toaster />
    </NavContext.Provider>
  );
}

/** Форма умов оренди: спершу довантажуємо те, що міняємо. */
function LeaseFormLoader({ leaseId, onBack, onSaved }: { leaseId: string; onBack: () => void; onSaved: (lease?: Lease) => void }) {
  const [lease, setLease] = useState<Lease | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .lease(leaseId)
      .then(setLease)
      .catch((e: unknown) => setError(errorText(e)));
  }, [leaseId]);
  if (!lease) {
    return <Screen onBack={onBack}>{error ? <p className="error">{error}</p> : <div className="skeleton" />}</Screen>;
  }
  return <LeaseForm lease={lease} onBack={onBack} onSaved={onSaved} />;
}

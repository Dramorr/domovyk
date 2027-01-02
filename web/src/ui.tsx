import { Fragment, cloneElement, createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { api, ApiFailure } from "./api/client";
import { t, tn, type TextKey } from "./i18n";
import { Icon, type IconName } from "./icons";
import { MascotArt, type Pose } from "./mascot";
import { getWebApp, nativeBackButton } from "./telegram";
import { useSettle } from "./settle";
import { Townscape } from "./townscape";
import { travelling } from "./travel";

export const BRAND = `${import.meta.env.BASE_URL}../brand/`;

export type { Pose } from "./mascot";

/** Логотип у файлах (голова на плитці). Сам маскот — живий компонент `MascotArt` (mascot.tsx). */
type Art = "logo-mark" | "app-icon";

/** Логотип у кольорах режиму: у власника він синій, як і весь інтерфейс. */
export function useArt(): (name: Art) => string {
  const nav = useContext(NavContext);
  const landlord = nav?.mode === "landlord";
  return (name) => `${BRAND}${name}${landlord ? "-landlord" : ""}.svg`;
}

// ------------------------------------------------------------- навігація

export type Tab = "home" | "search" | "applications" | "past-leases" | "moderation" | "profile" | "settings";
export type Mode = "tenant" | "landlord";

type Nav = {
  active: Tab | null;
  mode: Mode;
  isStaff: boolean;
  modCount: number | null;
  /** «Пошук» у меню орендаря: лише коли головна — не він. */
  searchInMenu: boolean;
  /** «Інші оренди» у меню: є завершені, а живої немає (з живою вони під нею на головній). */
  pastInMenu: boolean;
  /** Непрочитані сповіщення — число на дзвіночку в шапці. */
  unread: number;
  openNotifications: () => void;
  /** Скільки речей чекає дії в іншому режимі — крапка біля перемикача й на меню. */
  otherWaiting: number;
  userName: string;
  go: (tab: Tab) => void;
  switchMode: () => void;
  /** «Написати нам»: шторка з відгуком. */
  writeUs: () => void;
  /** Зовнішнє посилання (правила, сайт). */
  openLink: (url: string) => void;
  links: { terms: string; privacy: string; about: string };
};

/** Меню й шапка зареєстрованого користувача (App дає контекст). */
export const NavContext = createContext<Nav | null>(null);

/** Людина, як її видно на аркуші; у договорі — під повним ім'ям. */
export type Person = { user_id: string; display_name: string; avatar_version?: string | null; legal_name?: string | null };
/** Я сам: на аркушах стоять обидві сторони. */
export const MeContext = createContext<Person | null>(null);

type MenuItem = { key: string; icon: IconName; label: string; count?: number | null; onClick: () => void; active?: boolean };

/** Меню знизу (ADR 0015, 0053): я й шестерня, режим, розділи цього режиму, посилання. */
function MenuSheet({ nav, onClose }: { nav: Nav; onClose: () => void }) {
  const me = useContext(MeContext);
  const [about, setAbout] = useState(false);
  // Тап по режиму пересуває повзунок; тоді ховається шторка, і лише потім — сам перехід.
  const [mode, setMode] = useState(nav.mode);
  const tenant = nav.mode === "tenant";
  // Спершу шторка плавно ховається, потім перехід — новий екран не обриває анімацію.
  const closeRef = useRef<() => void>(onClose);
  const pick = (fn: () => void) => () => {
    closeRef.current();
    window.setTimeout(fn, SHEET_OUT_MS);
  };
  const section = (tab: Tab, icon: IconName, label: string, count?: number | null): MenuItem => ({
    key: tab,
    icon,
    label,
    count,
    onClick: pick(() => nav.go(tab)),
    active: nav.active === tab,
  });
  const main: MenuItem[] = [
    tenant ? section("home", "home", t("nav_home")) : section("home", "building", t("prp_list_title")),
    ...(tenant && nav.searchInMenu ? [section("search", "search", t("nav_search"))] : []),
    ...(tenant ? [section("applications", "send", t("ap_my_title"))] : []),
    ...(tenant && nav.pastInMenu ? [section("past-leases", "key", t("ls_other_title"))] : []),
    ...(nav.isStaff ? [section("moderation", "shield", t("nav_moderation"), nav.modCount)] : []),
  ];
  const aboutLinks: MenuItem[] = [
    { key: "site", icon: "info", label: t("menu_site"), onClick: pick(() => nav.openLink(nav.links.about)) },
    ...(nav.links.terms ? [{ key: "terms", icon: "doc" as const, label: t("menu_terms"), onClick: pick(() => nav.openLink(nav.links.terms)) }] : []),
    ...(nav.links.privacy
      ? [{ key: "privacy", icon: "shield" as const, label: t("menu_privacy"), onClick: pick(() => nav.openLink(nav.links.privacy)) }]
      : []),
  ];
  const row = (x: MenuItem) => (
    <button key={x.key} className={`menu-row${x.active ? " active" : ""}`} aria-current={x.active ? "page" : undefined} onClick={x.onClick}>
      <Icon name={x.icon} size={20} />
      <span className="menu-label">{x.label}</span>
      {!!x.count && <span className="count">{x.count}</span>}
    </button>
  );
  const half = (value: Mode, icon: IconName, label: string) => (
    <button
      aria-pressed={mode === value}
      onClick={() => {
        if (mode === value || mode !== nav.mode) return;
        setMode(value);
        window.setTimeout(pick(nav.switchMode), SEG_MS);
      }}
    >
      <Icon name={icon} size={18} />
      {label}
      {nav.mode !== value && nav.otherWaiting > 0 && <span className="mode-dot" role="img" aria-label={t("mode_other_waiting")} />}
    </button>
  );
  return (
    <Sheet label={about ? t("menu_about") : t("menu_title")} onClose={onClose} className="menu-sheet">
      {(close) => {
        closeRef.current = close;
        if (about)
          return (
            <>
              <div className="sheet-head menu-about">
                <button className="icon-button" onClick={() => setAbout(false)} aria-label={t("back")}>
                  <Icon name="back" />
                </button>
                <h2>{t("menu_about")}</h2>
              </div>
              <div className="menu-list">{aboutLinks.map(row)}</div>
            </>
          );
        return (
          <>
            {/* Хрестика немає — шторку ховає тап по тлу чи свайп. */}
            <div className="sheet-head menu-head">
              <button className="menu-profile" onClick={pick(() => nav.go("profile"))}>
                {me && <Avatar userId={me.user_id} version={me.avatar_version} name={me.display_name} size={44} />}
                <span>
                  <b>{nav.userName}</b>
                  <small>{t("menu_profile")}</small>
                </span>
              </button>
              <button className="icon-button" onClick={pick(() => nav.go("settings"))} aria-label={t("set_title")}>
                <Icon name="settings" size={24} />
              </button>
            </div>
            <div className={`mode-seg ${mode}`} role="group" aria-label={t("mode_label")}>
              {half("tenant", "search", t("mode_tenant_short"))}
              {half("landlord", "building", t("mode_landlord_short"))}
            </div>
            <nav className="menu-list" aria-label={t("nav_label")}>
              {main.map(row)}
            </nav>
            <div className="menu-foot">
              <button onClick={pick(nav.writeUs)}>
                <Icon name="chat" size={20} />
                {t("menu_write_us")}
              </button>
              <button onClick={() => setAbout(true)}>
                <Icon name="info" size={20} />
                {t("menu_about")}
              </button>
            </div>
          </>
        );
      }}
    </Sheet>
  );
}

// ------------------------------------------------------------- шторка

const SHEET_OUT_MS = 220;
/** Скільки їде повзунок режиму (styles.css, .mode-seg). */
const SEG_MS = 220;
const SWIPE_CLOSE_PX = 90;
/** Швидкий рух закриває й коротшим: стільки пікселів і така швидкість (px/мс). */
const FLICK_MIN_PX = 24;
const FLICK_SPEED = 0.3;
/** Менше — це ще тап, а не рух. */
const PULL_START_PX = 6;

type Pull = { x: number; y: number; /** Де палець торкнувся: від нього рахуємо швидкість. */ from: number; at: number; dy: number; on: boolean };

/** Чи нема куди гортати вгору від місця дотику до самої шторки. PDF має власні жести. */
function atTop(from: HTMLElement, sheet: Element): boolean {
  if (from.closest(".pdf-viewer")) return false;
  for (let el: Element | null = from; el && el !== sheet.parentElement; el = el.parentElement) {
    if (el.scrollTop > 0) return false;
  }
  return true;
}

/**
 * Нижня шторка: виїжджає й ховається плавно, закривається тапом по тлу,
 * хрестиком (`close` у children) або свайпом униз з будь-якого місця.
 */
export function Sheet({
  label,
  onClose,
  className,
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [closing, setClosing] = useState(false);
  const [drag, setDrag] = useState(0);
  const backdrop = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useSettle(body, true, true);
  const touch = useRef<Pull | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = useCallback(() => {
    setClosing(true);
    timer.current = window.setTimeout(onClose, SHEET_OUT_MS);
  }, [onClose]);

  // Свайп униз — з будь-якого місця шторки, якщо вміст уже на початку; інакше палець гортає вміст.
  function onTouchStart(e: React.TouchEvent) {
    const target = e.target as HTMLElement;
    touch.current = null;
    // Дотики шторки, відкритої з цієї, теж спливають сюди (портал React).
    if (!e.currentTarget.contains(target) || e.touches.length > 1) return;
    const grip = !!target.closest(".sheet-handle, .sheet-head");
    if (!grip && !atTop(target, e.currentTarget)) return;
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, from: e.touches[0].clientY, at: e.timeStamp, dy: 0, on: false };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const pull = touch.current;
    touch.current = null;
    if (!pull?.on) return;
    const flick = pull.dy > FLICK_MIN_PX && (pull.y + pull.dy - pull.from) / Math.max(1, e.timeStamp - pull.at) > FLICK_SPEED;
    if (e.type !== "touchcancel" && (pull.dy > SWIPE_CLOSE_PX || flick)) close();
    else setDrag(0);
  }

  // React слухає touchmove пасивно, а нам треба зупинити прокрутку — і вмісту, і сторінки під шторкою.
  useEffect(() => {
    const node = backdrop.current;
    if (!node) return;
    function onMove(e: TouchEvent) {
      if (e.target === node) return void (e.cancelable && e.preventDefault());
      const pull = touch.current;
      if (!pull) return;
      if (e.touches.length > 1) {
        touch.current = null;
        return setDrag(0);
      }
      const dx = e.touches[0].clientX - pull.x;
      const dy = e.touches[0].clientY - pull.y;
      if (!pull.on) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < PULL_START_PX) return;
        // Угору чи вбік — це прокрутка; `cancelable: false` — браузер її вже почав.
        if (dy <= Math.abs(dx) || !e.cancelable) return void (touch.current = null);
        pull.on = true;
        pull.y += dy; // їдемо від пальця, без стрибка
      }
      if (e.cancelable) e.preventDefault();
      pull.dy = Math.max(0, e.touches[0].clientY - pull.y);
      setDrag(pull.dy);
    }
    node.addEventListener("touchmove", onMove, { passive: false });
    return () => node.removeEventListener("touchmove", onMove);
  }, []);

  return createPortal(
    <div ref={backdrop} className={`sheet-backdrop${closing ? " closing" : ""}`} onClick={close}>
      <div
        ref={body}
        className={`sheet${className ? ` ${className}` : ""}${drag ? " dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        style={drag ? { transform: `translateY(${drag}px)` } : undefined}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <div className="sheet-handle" />
        {children(close)}
      </div>
    </div>,
    document.body,
  );
}


// ------------------------------------------------------------- оболонка

/** Хто слухає «Назад»: екран, а поверх нього — те, що відкрили останнім. Спрацьовує лише верхній. */
const backs: { current: (() => void) | undefined }[] = [];
const goBack = () => backs[backs.length - 1]?.current?.();

/** «Назад» — рідною кнопкою Telegram; true, якщо вона є (тоді своєї в шапці не треба). */
function useNativeBack(onBack?: () => void): boolean {
  const button = nativeBackButton(getWebApp());
  const latest = useRef(onBack);
  latest.current = onBack;
  const wanted = !!onBack;
  useEffect(() => {
    if (!button || !wanted) return;
    backs.push(latest);
    if (backs.length === 1) {
      button.onClick(goBack);
      button.show();
    }
    return () => {
      backs.splice(backs.indexOf(latest), 1);
      if (backs.length > 0) return;
      button.offClick(goBack);
      button.hide();
    };
  }, [button, wanted]);
  return !!button;
}

/** Шапка однакова всюди: логотип, «Домовик», дзвіночок, мій аватар — він відкриває меню. Назва сторінки і її дії — на самій сторінці. */
export function Header({ onBack }: { onBack?: () => void }) {
  const nav = useContext(NavContext);
  const me = useContext(MeContext);
  const [menu, setMenu] = useState(false);
  const art = useArt();
  const native = useNativeBack(onBack);
  const logo = <img className="appbar-logo" src={art("app-icon")} alt="" width={34} height={34} />;
  return (
    <header className="appbar">
      {/* Запасна «Назад» — лише там, де Telegram не дає своєї (старий клієнт, браузер). */}
      {onBack && !native && (
        <button className="icon-button" onClick={onBack} aria-label={t("back")}>
          <Icon name="back" />
        </button>
      )}
      {/* Логотип — на головну (як на сайтах). */}
      {nav ? (
        <button className="logo-button" onClick={() => nav.go("home")} aria-label={t("nav_home")}>
          {logo}
        </button>
      ) : (
        logo
      )}
      <span className="brand">Домовик</span>
      {/* Дзвіночок — на кожній сторінці: стрічка всіх сповіщень, звідти — на потрібну сторінку. */}
      {nav && (
        <span className="appbar-actions">
          <button className="icon-button bell-button" onClick={nav.openNotifications} aria-label={t("ntf_feed_title")}>
            <Icon name="bell" size={24} />
            {nav.unread > 0 && <span className="dot">{nav.unread > 99 ? "99+" : nav.unread}</span>}
          </button>
        </span>
      )}
      {nav ? (
        <button className="icon-button menu-button" onClick={() => setMenu(true)} aria-label={t("menu_title")} aria-haspopup="dialog">
          {me ? <Avatar userId={me.user_id} version={me.avatar_version} name={me.display_name} size={36} /> : <Icon name="menu" size={28} />}
          {!!nav.modCount && nav.isStaff ? (
            <span className="dot">{nav.modCount}</span>
          ) : (
            nav.otherWaiting > 0 && <span className="mode-dot" role="img" aria-label={t("mode_other_waiting")} />
          )}
        </button>
      ) : (
        <span className="badge">{t("beta")}</span>
      )}
      {nav && menu && <MenuSheet nav={nav} onClose={() => setMenu(false)} />}
    </header>
  );
}

export function Screen({
  children,
  onBack,
  title,
  subtitle,
  actions,
  hero,
  center = false,
  fill = false,
}: {
  children: ReactNode;
  onBack?: () => void;
  /** Назва сторінки — першим рядком вмісту, не в шапці. */
  title?: string;
  /** Рядок під назвою (адреса, яку редагуємо). */
  subtitle?: string;
  /** Іконка-дія сторінки: праворуч у рядку назви. */
  actions?: ReactNode;
  /** Фото на всю ширину замість шапки: «Назад» і «⋯» плавають поверх нього. */
  hero?: { body: ReactNode; onMenu?: () => void };
  /** Короткі екрани-повідомлення (завантаження, помилка, бан) — по центру. */
  center?: boolean;
  /** Вміст на весь екран під шапкою, без полів і прокрутки (карта). */
  fill?: boolean;
}) {
  const main = useRef<HTMLElement>(null);
  // Карта на весь екран рухає свої шторки сама.
  useSettle(main, !fill);
  // Сторінку вже везе перехід (travel.ts) — вдруге вона не проступає.
  const [still] = useState(travelling);
  return (
    <div className={`app${fill ? " fill" : ""}${hero ? " with-hero" : ""}`}>
      {hero ? <Hero onBack={onBack} {...hero} /> : <Header onBack={onBack} />}
      <main ref={main} className={`screen${center ? " center" : ""}${still ? " still" : ""}`}>
        {title && (
          <div className="page-head">
            <div>
              <h1 className="page-title">{title}</h1>
              {subtitle && <p className="page-lead">{subtitle}</p>}
            </div>
            {actions}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

function Hero({ onBack, body, onMenu }: { onBack?: () => void; body: ReactNode; onMenu?: () => void }) {
  const native = useNativeBack(onBack);
  return (
    <header className="hero">
      {body}
      {onBack && !native && (
        <button type="button" className="hero-btn back" onClick={onBack} aria-label={t("back")}>
          <Icon name="back" />
        </button>
      )}
      {onMenu && (
        <button type="button" className="hero-btn more" onClick={onMenu} aria-label={t("prp_more")} aria-haspopup="dialog">
          <Icon name="more" />
        </button>
      )}
    </header>
  );
}

// ------------------------------------------------------------- поле форми

/** Куди розлітається літера підпису: завжди однаково для того самого місця, але без видимого ладу. */
function scatter(i: number): CSSProperties {
  const x = ((i * 37) % 23) - 11;
  const y = -8 - ((i * 53) % 17);
  const turn = ((i * 71) % 61) - 30;
  return { "--x": `${x}px`, "--y": `${y}px`, "--turn": `${turn}deg`, "--wait": `${(i * 29) % 110}ms` } as CSSProperties;
}

/** Довга підказка, літери якої розсіюються так само, як назва поля. Слова не рвуться між рядками. */
export function ScatterText({ text }: { text: string }) {
  let i = 0;
  return (
    <>
      {text.split(" ").map((word, w) => (
        <Fragment key={w}>
          {w > 0 && " "}
          <span className="fly-word">
            {[...word].map((ch, n) => (
              <span key={n} className="fly" style={scatter(i++)}>
                {ch}
              </span>
            ))}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** Поле з назвою всередині: у фокусі літери розсіюються, а назва лишається дрібно вгорі.
 *  Приклад (placeholder) видно лише у фокусі; `keep` — коли порожнє поле теж щось каже
 *  (збережена маска картки): тоді назва вгорі завжди. */
export function Field({
  label,
  keep = false,
  hint,
  children,
}: {
  label: string;
  keep?: boolean;
  hint?: string;
  children: ReactElement<{ placeholder?: string }>;
}) {
  return (
    <label className={`fl${keep ? " keep" : ""}`}>
      {/* Непорожній placeholder: за ним CSS (:placeholder-shown) знає, що поле порожнє. */}
      {cloneElement(children, { placeholder: children.props.placeholder || " " })}
      <span className="fl-top">{label}</span>
      <span className="fl-name" aria-hidden="true">
        {[...label].map((ch, i) => (
          <span key={i} style={scatter(i)}>
            {ch}
          </span>
        ))}
      </span>
      {hint && <span className="hint small">{hint}</span>}
    </label>
  );
}

// ------------------------------------------------------------- аватар

// Файли аватарів у пам'яті сторінки: ключ — користувач + версія (нове фото — нова версія).
const avatarUrls = new Map<string, Promise<string>>();
// Уже завантажені: аватар у шапці кожного нового екрана з'являється одразу фото, без літери.
const avatarReady = new Map<string, string>();

function avatarUrl(userId: string, version: string): Promise<string> {
  const key = `${userId}:${version}`;
  let url = avatarUrls.get(key);
  if (!url) {
    url = api.avatarFile(userId, version).then(({ data }) => {
      const ready = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
      avatarReady.set(key, ready);
      return ready;
    });
    url.catch(() => avatarUrls.delete(key));
    avatarUrls.set(key, url);
  }
  return url;
}

/** Кружок-аватар: фото користувача або перша літера імені на кольорі режиму. */
export function Avatar({
  userId,
  version,
  name,
  size = 60,
}: {
  userId: string;
  version?: string | null;
  name: string;
  size?: number;
}) {
  const ready = (version && avatarReady.get(`${userId}:${version}`)) || null;
  const [url, setUrl] = useState<string | null>(ready);
  useEffect(() => {
    let alive = true;
    setUrl(ready);
    if (version && !ready) {
      avatarUrl(userId, version)
        .then((u) => alive && setUrl(u))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ready виходить із userId й version
  }, [userId, version]);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.43) }} aria-hidden="true">
      {url ? <img src={url} alt="" draggable={false} /> : name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

// ------------------------------------------------------------- маскот

/** Великий маскот. Поза — під ситуацію: пошук, договір, спокій, сон, радість, підказка.
 *  У критичних станах (бан, прострочення) маскота не показуємо зовсім (CLAUDE.md, голос). */
export function Mascot({ pose = "wave", size = "lg" }: { pose?: Pose; size?: "lg" | "md" | "sm" }) {
  return (
    <span className={`mascot ${size}`}>
      <MascotArt pose={pose} />
    </span>
  );
}

/** Порожня сторінка: маскот у позі й короткий текст посередині; `inline` — порожній лише розділ сторінки. */
export function EmptyState({ pose, inline = false, children }: { pose: Pose; inline?: boolean; children: ReactNode }) {
  return (
    <div className={`empty-state${inline ? "" : " page"}`}>
      <Mascot pose={pose} size={inline ? "sm" : "md"} />
      <div className="empty-text">{children}</div>
    </div>
  );
}

// ------------------------------------------------------------- тост

/** Коротке підтвердження з галочкою поверх екрана, без окремої сторінки «готово».
 *  Живе поза стеком екранів: можна показати й одразу повернутися назад. */
type ToastMsg = { id: number; text: string; failed: boolean };
let toastListener: ((m: ToastMsg) => void) | null = null;
let toastSeq = 0;
const TOAST_MS = 3000;
/** Скільки зникає (styles.css, .toast.leaving). */
const TOAST_OUT_MS = 200;

/** `failed` — не вийшло: знак оклику замість галочки. */
export function toast(text: string, failed = false): void {
  toastListener?.({ id: ++toastSeq, text, failed });
}

export function Toaster() {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    toastListener = (next) => {
      setLeaving(false);
      setMsg(next);
    };
    return () => {
      toastListener = null;
    };
  }, []);
  useEffect(() => {
    if (!msg) return;
    const timer = window.setTimeout(() => (leaving ? setMsg(null) : setLeaving(true)), leaving ? TOAST_OUT_MS : TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [msg, leaving]);
  if (!msg) return null;
  return createPortal(
    <div key={msg.id} className={`toast${leaving ? " leaving" : ""}`} role="status" aria-live="polite" onClick={() => setLeaving(true)}>
      <span className={`toast-check${msg.failed ? " failed" : ""}`}>
        <Icon name={msg.failed ? "alert" : "check"} size={20} />
      </span>
      <span>{msg.text}</span>
    </div>,
    document.body,
  );
}

/** Шлях з Домовиком на порожній головній: усі етапи оренди, поточний — підсвічений.
 *  Показує, що застосунок потрібен і після пошуку (ADR 0023: одне коло життя). */
export function PathSteps({
  steps,
  current,
}: {
  steps: readonly { icon: IconName; title: TextKey; sub: TextKey }[];
  current: number;
}) {
  return (
    <section className="path">
      <h2 className="section-title">{t("path_title")}</h2>
      <ol className="path-steps">
        {steps.map((s, i) => (
          <li key={s.title} className={i < current ? "done" : i === current ? "now" : undefined} aria-current={i === current ? "step" : undefined}>
            <span className="path-dot">
              <Icon name={i < current ? "check" : s.icon} size={18} />
            </span>
            <span className="path-text">
              <b>
                {t(s.title)}
                {i === current && <span className="path-now">{t("path_now")}</span>}
              </b>
              <span>{t(s.sub)}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ------------------------------------------------------------- дрібні компоненти

/** Розділювач сторінки перед «небезпечними» діями. У темі «Містечко» — силует міста
 *  з однією червоною хаткою (townscape.tsx); у «plain» — тонка лінія (styles.css, оформлення). */
function Divider() {
  return (
    <div className="deco-divider" aria-hidden="true">
      <Townscape />
    </div>
  );
}

/** Небезпечна дія сторінки під містечком: завжди внизу екрана, навіть коли сторінка коротка. */
export function ScreenEnd({ children }: { children: ReactNode }) {
  return (
    <div className="screen-end">
      <Divider />
      {children}
    </div>
  );
}

/** Містечко внизу головної: просто наш краєвид. */
export function HomeTown() {
  return (
    <div className="home-town" aria-hidden="true">
      <Townscape />
    </div>
  );
}

// ------------------------------------------------------------- тексти й формати

/** Текст для помилки API: спершу за доменним кодом, інакше — за типом. */
export function errorText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.kind === "domain") return t("error_domain");
    return t(`error_${e.kind}` as TextKey);
  }
  return t("error_network");
}

/** Адреса об'єкта для показу власнику (повна: вона його). */
// Тип вулиці скорочуємо й ставимо попереду; саме «вул.» не пишемо — так адреса вміщається в рядок:
// «Болгарська вулиця» → «Болгарська», «Свободи проспект» → «просп. Свободи».
// У боті й договорі тип лишається (domain/properties.display_street).
const STREET_TYPES: [string, string][] = [
  ["вулиця", ""],
  ["вул", ""],
  ["проспект", "просп."],
  ["просп", "просп."],
  ["провулок", "пров."],
  ["пров", "пров."],
  ["бульвар", "бульв."],
  ["бульв", "бульв."],
  ["площа", "пл."],
  ["пл", "пл."],
  ["набережна", "наб."],
  ["узвіз", "узвіз"],
  ["майдан", "майдан"],
];

export function shortStreet(street: string): string {
  const value = street.replace(/\s+/g, " ").trim();
  for (const [word, short] of STREET_TYPES) {
    // Слово типу окремим словом (з крапкою чи без), будь-де в назві.
    const re = new RegExp(`(^|[\\s,])${word}\\.?(?=[\\s,]|$)`, "i");
    if (!re.test(value)) continue;
    const name = value.replace(re, "$1").replace(/\s+/g, " ").replace(/^[\s,.]+|[\s,.]+$/g, "");
    return name ? `${short} ${name}`.trim() : value;
  }
  return value;
}

export function formatAddress(p: { street: string; house_number: string; apartment?: string | null }): string {
  const street = shortStreet(p.street);
  return p.apartment
    ? t("address_apt", { street, house: p.house_number, apartment: p.apartment })
    : t("address_house", { street, house: p.house_number });
}

/** +380670000001 → +380 67 000 00 01 */
export function formatPhone(raw: string): string {
  const m = /^\+380(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(raw);
  return m ? `+380 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : raw;
}

/** «54 м²»: API віддає «54.0». */
export function areaText(area: string | number): string {
  return t("sqm", { area: Number(area).toLocaleString("uk-UA") });
}

export function roomsText(rooms: number): string {
  return rooms === 0 ? t("rooms_studio") : tn("rooms", rooms);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv" });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Код доменної помилки, якщо це вона. */
export function errorCode(e: unknown): string | undefined {
  return e instanceof ApiFailure && e.kind === "domain" ? e.code : undefined;
}

export function errorReason(e: unknown): string | undefined {
  return e instanceof ApiFailure ? e.reason : undefined;
}

/** Заголовок шторки з хрестиком. */
export function SheetHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="sheet-head">
      <h2>{title}</h2>
      <button className="icon-button" aria-label={t("ab_close")} onClick={onClose}>
        <Icon name="close" size={20} />
      </button>
    </div>
  );
}

export function errorField(e: unknown): string | undefined {
  return e instanceof ApiFailure ? e.field : undefined;
}

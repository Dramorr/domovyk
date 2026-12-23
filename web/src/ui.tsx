import { cloneElement, createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { api, ApiFailure } from "./api/client";
import { t, type TextKey } from "./i18n";
import { Icon, type IconName } from "./icons";
import { MascotArt, type Pose } from "./mascot";
import { getWebApp, nativeBackButton } from "./telegram";
import { Townscape } from "./townscape";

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

export type Tab = "home" | "search" | "moderation" | "profile" | "settings";
export type Mode = "tenant" | "landlord";

type Nav = {
  active: Tab | null;
  mode: Mode;
  isStaff: boolean;
  modCount: number | null;
  /** «Пошук» у меню орендаря: лише коли головна — не він. */
  searchInMenu: boolean;
  /** Непрочитані сповіщення — число на дзвіночку в шапці. */
  unread: number;
  openNotifications: () => void;
  /** Скільки речей чекає дії в іншому режимі — крапка біля перемикача й на меню. */
  otherWaiting: number;
  userName: string;
  go: (tab: Tab) => void;
  switchMode: () => void;
  /** Зовнішнє посилання (правила, сайт) і посилання в Telegram (бот). */
  openLink: (url: string) => void;
  openTelegram: (url: string) => void;
  links: { terms: string; privacy: string; about: string; bot: string };
};

/** Меню й шапка зареєстрованого користувача (App дає контекст). */
export const NavContext = createContext<Nav | null>(null);

type MenuItem = { key: string; icon: IconName; label: string; count?: number | null; onClick: () => void; active?: boolean };

/** Меню знизу (ADR 0015): режим, розділи, корисні посилання. Нижньої панелі немає. */
function MenuSheet({ nav, onClose }: { nav: Nav; onClose: () => void }) {
  const tenant = nav.mode === "tenant";
  // Спершу шторка плавно ховається, потім перехід — новий екран не обриває анімацію.
  const closeRef = useRef<() => void>(onClose);
  const pick = (fn: () => void) => () => {
    closeRef.current();
    window.setTimeout(fn, SHEET_OUT_MS);
  };
  const main: MenuItem[] = [
    { key: "home", icon: "home", label: t("nav_home"), onClick: pick(() => nav.go("home")), active: nav.active === "home" },
    ...(tenant && nav.searchInMenu
      ? [{ key: "search", icon: "search" as const, label: t("nav_search"), onClick: pick(() => nav.go("search")), active: nav.active === "search" }]
      : []),
    ...(nav.isStaff
      ? [
          {
            key: "moderation",
            icon: "shield" as const,
            label: t("nav_moderation"),
            count: nav.modCount,
            onClick: pick(() => nav.go("moderation")),
            active: nav.active === "moderation",
          },
        ]
      : []),
    { key: "profile", icon: "user", label: t("menu_profile"), onClick: pick(() => nav.go("profile")), active: nav.active === "profile" },
    { key: "settings", icon: "settings", label: t("set_title"), onClick: pick(() => nav.go("settings")), active: nav.active === "settings" },
  ];
  const more: MenuItem[] = [
    ...(nav.links.bot ? [{ key: "bot", icon: "send" as const, label: t("menu_write_us"), onClick: pick(() => nav.openTelegram(nav.links.bot)) }] : []),
    { key: "about", icon: "info", label: t("menu_about"), onClick: pick(() => nav.openLink(nav.links.about)) },
    ...(nav.links.terms ? [{ key: "terms", icon: "doc" as const, label: t("menu_terms"), onClick: pick(() => nav.openLink(nav.links.terms)) }] : []),
    ...(nav.links.privacy
      ? [{ key: "privacy", icon: "shield" as const, label: t("menu_privacy"), onClick: pick(() => nav.openLink(nav.links.privacy)) }]
      : []),
  ];
  const row = (x: MenuItem) => (
    <button key={x.key} className={`menu-row${x.active ? " active" : ""}`} onClick={x.onClick}>
      <Icon name={x.icon} size={20} />
      <span className="menu-label">{x.label}</span>
      {!!x.count && <span className="count">{x.count}</span>}
    </button>
  );
  return (
    <Sheet label={t("menu_title")} onClose={onClose} className="menu-sheet">
      {(close) => {
        closeRef.current = close;
        return (
          <>
        {/* Ім'я й перемикач режиму в один рядок; хрестика немає — шторку ховає тап по тлу чи свайп. */}
        <div className="sheet-head menu-head">
          <h2>{nav.userName}</h2>
          <button
            className={`mode-chip ${nav.mode}`}
            onClick={pick(nav.switchMode)}
            aria-label={tenant ? t("mode_switch_to_landlord") : t("mode_switch_to_tenant")}
          >
            <Icon name={tenant ? "search" : "building"} size={16} />
            {tenant ? t("mode_tenant_short") : t("mode_landlord_short")}
            <Icon name="swap" size={14} />
            {nav.otherWaiting > 0 && <span className="mode-dot" aria-label={t("mode_other_waiting")} />}
          </button>
        </div>
        <nav className="menu-list" aria-label={t("nav_label")}>
          {main.map(row)}
        </nav>
        <div className="menu-list secondary">{more.map(row)}</div>
          </>
        );
      }}
    </Sheet>
  );
}

// ------------------------------------------------------------- шторка

const SHEET_OUT_MS = 220;
const SWIPE_CLOSE_PX = 90;

/**
 * Нижня шторка: виїжджає й ховається плавно, закривається тапом по тлу,
 * хрестиком (`close` у children) або свайпом униз за верхню частину.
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
  const start = useRef<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = useCallback(() => {
    setClosing(true);
    timer.current = window.setTimeout(onClose, SHEET_OUT_MS);
  }, [onClose]);

  // Свайп униз — лише з верхньої частини (ручка й заголовок), щоб не заважати прокрутці вмісту.
  function onTouchStart(e: React.TouchEvent) {
    const target = e.target as HTMLElement;
    if (!target.closest(".sheet-handle, .sheet-head") || target.closest("button")) return;
    start.current = e.touches[0]?.clientY ?? null;
  }
  function onTouchMove(e: React.TouchEvent) {
    if (start.current === null) return;
    setDrag(Math.max(0, (e.touches[0]?.clientY ?? start.current) - start.current));
  }
  function onTouchEnd() {
    if (start.current === null) return;
    start.current = null;
    if (drag > SWIPE_CLOSE_PX) close();
    else setDrag(0);
  }

  return createPortal(
    <div className={`sheet-backdrop${closing ? " closing" : ""}`} onClick={close}>
      <div
        className={`sheet${className ? ` ${className}` : ""}${drag ? " dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        style={drag ? { transform: `translateY(${drag}px)` } : undefined}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <div className="sheet-handle" />
        {children(close)}
      </div>
    </div>,
    document.body,
  );
}


// ------------------------------------------------------------- оболонка

/** «Назад» — рідною кнопкою Telegram; true, якщо вона є (тоді своєї в шапці не треба). */
function useNativeBack(onBack?: () => void): boolean {
  const button = nativeBackButton(getWebApp());
  const latest = useRef(onBack);
  latest.current = onBack;
  const wanted = !!onBack;
  useEffect(() => {
    if (!button || !wanted) return;
    const handler = () => latest.current?.();
    button.onClick(handler);
    button.show();
    return () => {
      button.offClick(handler);
      button.hide();
    };
  }, [button, wanted]);
  return !!button;
}

export function Header({
  onBack,
  title,
  subtitle,
  actions,
}: {
  onBack?: () => void;
  title?: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  const nav = useContext(NavContext);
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
      {title && subtitle ? (
        <span className="appbar-titles">
          <span className="appbar-title">{title}</span>
          <span className="appbar-sub">{subtitle}</span>
        </span>
      ) : title ? (
        <span className="appbar-title">{title}</span>
      ) : (
        <span className="brand">Домовик</span>
      )}
      {/* Дії сторінки (дзвіночок сповіщень тощо) — праворуч, перед меню. */}
      {(actions || nav) && (
        <span className="appbar-actions">
          {actions}
          {/* Дзвіночок — на кожній сторінці: стрічка всіх сповіщень, звідти — на потрібну сторінку. */}
          {nav && (
            <button className="icon-button bell-button" onClick={nav.openNotifications} aria-label={t("ntf_feed_title")}>
              <Icon name="bell" size={24} />
              {nav.unread > 0 && <span className="dot">{nav.unread > 99 ? "99+" : nav.unread}</span>}
            </button>
          )}
        </span>
      )}
      {nav ? (
        <button className="icon-button menu-button" onClick={() => setMenu(true)} aria-label={t("menu_title")} aria-haspopup="dialog">
          <Icon name="menu" size={28} />
          {!!nav.modCount && nav.isStaff ? (
            <span className="dot">{nav.modCount}</span>
          ) : (
            nav.otherWaiting > 0 && <span className="mode-dot" aria-label={t("mode_other_waiting")} />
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
  /** Заголовок у верхній панелі (на внутрішніх екранах). */
  title?: string;
  /** Другий рядок під заголовком (адреса, яку редагуємо). */
  subtitle?: string;
  /** Іконки-дії сторінки в шапці. */
  actions?: ReactNode;
  /** Фото на всю ширину замість шапки: «Назад» і «⋯» плавають поверх нього. */
  hero?: { body: ReactNode; onMenu?: () => void };
  /** Короткі екрани-повідомлення (завантаження, помилка, бан) — по центру. */
  center?: boolean;
  /** Вміст на весь екран під шапкою, без полів і прокрутки (карта). */
  fill?: boolean;
}) {
  return (
    <div className={`app${fill ? " fill" : ""}${hero ? " with-hero" : ""}`}>
      {hero ? <Hero onBack={onBack} {...hero} /> : <Header onBack={onBack} title={title} subtitle={subtitle} actions={actions} />}
      <main className={`screen${center ? " center" : ""}`}>{children}</main>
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

function avatarUrl(userId: string, version: string): Promise<string> {
  const key = `${userId}:${version}`;
  let url = avatarUrls.get(key);
  if (!url) {
    url = api.avatarFile(userId, version).then(({ data }) => URL.createObjectURL(new Blob([data], { type: "image/jpeg" })));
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
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (version) {
      avatarUrl(userId, version)
        .then((u) => alive && setUrl(u))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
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

/** Порожній стан: маскот у позі й короткий текст під ним, по центру. */
export function EmptyState({ pose, children }: { pose: Pose; children: ReactNode }) {
  return (
    <div className="empty-state">
      <Mascot pose={pose} size="sm" />
      <div className="empty-text">{children}</div>
    </div>
  );
}

// ------------------------------------------------------------- тост

/** Коротке підтвердження з галочкою поверх екрана, без окремої сторінки «готово».
 *  Живе поза стеком екранів: можна показати й одразу повернутися назад. */
type ToastMsg = { id: number; text: string };
let toastListener: ((m: ToastMsg) => void) | null = null;
let toastSeq = 0;

export function toast(text: string): void {
  toastListener?.({ id: ++toastSeq, text });
}

export function Toaster() {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  useEffect(() => {
    toastListener = setMsg;
    return () => {
      toastListener = null;
    };
  }, []);
  useEffect(() => {
    if (!msg) return;
    const timer = window.setTimeout(() => setMsg(null), 3200);
    return () => window.clearTimeout(timer);
  }, [msg]);
  if (!msg) return null;
  return createPortal(
    <div key={msg.id} className="toast" role="status" aria-live="polite" onClick={() => setMsg(null)}>
      <span className="toast-check">
        <Icon name="check" size={20} />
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

/** Розгорнутий чи згорнутий блок — пам'ятаємо в межах сесії, щоб «Назад» не скидав вибір. */
function readFold(id: string): boolean | null {
  try {
    const v = sessionStorage.getItem(`fold:${id}`);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
}

function writeFold(id: string, open: boolean): void {
  try {
    sessionStorage.setItem(`fold:${id}`, open ? "1" : "0");
  } catch {
    // Немає сховища — просто не пам'ятаємо.
  }
}

/**
 * Блок-акордеон: заголовок, вміст — по кліку. Підсумку в заголовку немає: при
 * перемиканні він стрибав. Те, що треба бачити згорнутим, — у `aside` (лічильник).
 * Довідкове ховаємо, а те, що чекає дії людини, лишаємо звичайною карткою.
 */
/** Розділювач сторінки перед «небезпечними» діями. У темі «Містечко» — силует міста
 *  з однією червоною хаткою (townscape.tsx); у «plain» — тонка лінія (styles.css, оформлення). */
export function Divider() {
  return (
    <div className="deco-divider" aria-hidden="true">
      <Townscape />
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

export function Fold({
  id,
  title,
  aside,
  icon,
  defaultOpen = false,
  open: forced,
  onToggle,
  className,
  children,
}: {
  id: string;
  title: ReactNode;
  aside?: ReactNode;
  icon?: IconName;
  defaultOpen?: boolean;
  /** Керований режим: відкритість задає батько (напр. відкрити розділ із помилкою). */
  open?: boolean;
  onToggle?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [own, setOwn] = useState(() => readFold(id) ?? defaultOpen);
  const open = forced ?? own;
  const toggle = () => {
    writeFold(id, !open);
    setOwn(!open);
    onToggle?.(!open);
  };
  return (
    <section className={`card fold${open ? " open" : ""}${className ? ` ${className}` : ""}`}>
      <button type="button" className="fold-head" aria-expanded={open} onClick={toggle}>
        {icon && (
          <span className="fold-icon" aria-hidden>
            <Icon name={icon} size={20} />
          </span>
        )}
        <span className="fold-title">{title}</span>
        {aside && <span className="fold-aside">{aside}</span>}
        <span className="fold-chevron" aria-hidden>
          <Icon name="chevron" size={20} />
        </span>
      </button>
      <div className="fold-body" {...(open ? {} : { inert: "" })}>
        <div className="fold-inner">{children}</div>
      </div>
    </section>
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
// Тип вулиці скорочуємо й ставимо попереду, як прийнято в адресах:
// «Болгарська вулиця» → «вул. Болгарська». Те саме робить бекенд (domain/properties.display_street).
const STREET_TYPES: [string, string][] = [
  ["вулиця", "вул."],
  ["вул", "вул."],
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
    return name ? `${short} ${name}` : value;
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
  return rooms === 0 ? t("rooms_studio") : t("rooms_n", { n: String(rooms) });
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

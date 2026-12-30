// Тонка типізована обгортка над window.Telegram.WebApp (лише те, що використовуємо).

interface WebApp {
  initData: string;
  initDataUnsafe: { start_param?: string; user?: { id: number } };
  version: string;
  /** "unknown" — сторінку відкрито не в клієнті Telegram (звичайний браузер). */
  platform?: string;
  BackButton?: BackButton;
  ready(): void;
  expand(): void;
  isVersionAtLeast(version: string): boolean;
  openLink(url: string): void;
  openTelegramLink?(url: string): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  requestContact?(cb: (shared: boolean) => void): void;
  showConfirm?(message: string, cb: (ok: boolean) => void): void;
  downloadFile?(params: { url: string; file_name: string }, cb?: (accepted: boolean) => void): void;
}

interface BackButton {
  show(): void;
  hide(): void;
  onClick(cb: () => void): void;
  offClick(cb: () => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: WebApp };
  }
}

export function getWebApp(): WebApp | null {
  const app = window.Telegram?.WebApp;
  // Поза Telegram скрипт теж створює об'єкт, але initData порожній.
  return app && app.initData ? app : null;
}

/** Звичайний браузер: ті самі екрани без можливостей Telegram — усе йде запасним шляхом. */
export const BROWSER_APP: WebApp = {
  initData: "",
  initDataUnsafe: {},
  version: "0",
  platform: "unknown",
  ready: () => undefined,
  expand: () => undefined,
  isVersionAtLeast: () => false,
  openLink: (url) => void window.open(url, "_blank", "noopener"),
};

export function startParam(app: WebApp | null): string | null {
  return app?.initDataUnsafe.start_param ?? new URLSearchParams(location.search).get("start");
}

/** Поділитися номером (FR-TMA-5). Номер прийде боту повідомленням-контактом від Telegram. */
export function requestContact(app: WebApp): Promise<boolean> {
  return new Promise((resolve) => {
    if (!app.requestContact || !app.isVersionAtLeast("6.9")) {
      resolve(false);
      return;
    }
    app.requestContact((shared) => resolve(shared));
  });
}

/** Підтвердження дії. Два вікна поспіль не викликай: Telegram не відкриває друге одразу після
 *  першого, а SDK вважає його відкритим — і кожен наступний виклик кидає WebAppPopupOpened. */
export function confirm(app: WebApp | null, message: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (app?.showConfirm && app.isVersionAtLeast("6.2")) {
      try {
        app.showConfirm(message, resolve);
      } catch {
        resolve(false);
      }
    } else resolve(window.confirm(message));
  });
}

export function openLink(app: WebApp | null, url: string): void {
  if (app) app.openLink(url);
  else window.open(url, "_blank", "noopener");
}

/** Завантажити файл на пристрій. У Telegram (Bot API 8.0+) — його власне вікно «Зберегти файл»;
 *  у звичайному браузері — посилання з Content-Disposition: attachment.
 *  false — старий Telegram без downloadFile: хай викликач пропонує інший шлях (файл у чат). */
export function downloadFile(app: WebApp | null, url: string, fileName: string): boolean {
  if (app?.initData) {
    if (!app.downloadFile || !app.isVersionAtLeast("8.0")) return false;
    app.downloadFile({ url, file_name: fileName });
    return true;
  }
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

/** Відкрити t.me-посилання (бот із deep link) усередині Telegram. */
export function openTelegramLink(app: WebApp | null, url: string): void {
  if (app?.openTelegramLink) app.openTelegramLink(url);
  else openLink(app, url);
}

/** Рідна кнопка «Назад» Telegram: у його верхній панелі, а на Android її натискає й
 *  системна «Назад». null — старий клієнт чи звичайний браузер: тоді своя кнопка в шапці. */
export function nativeBackButton(app: WebApp | null): BackButton | null {
  if (!app?.BackButton || !app.platform || app.platform === "unknown") return null;
  return app.isVersionAtLeast("6.1") ? app.BackButton : null;
}

/** Своя світла тема Домовика: фарбуємо панелі Telegram у фон застосунку (не навпаки). */
export function applyBrandChrome(app: WebApp): void {
  if (!app.isVersionAtLeast("6.1")) return;
  app.setHeaderColor?.(BRAND_BG);
  app.setBackgroundColor?.(BRAND_BG);
  if (app.isVersionAtLeast("7.10")) app.setBottomBarColor?.("#ffffff");
}

/** Панелі Telegram у колір тла сторінки (аркуші лежать на шавлієвому). Повертає «як було». */
export function tintChrome(color: string): () => void {
  const app = getWebApp();
  if (!app?.isVersionAtLeast("6.1")) return () => undefined;
  app.setHeaderColor?.(color);
  app.setBackgroundColor?.(color);
  return () => applyBrandChrome(app);
}

/** Поки на екрані карта, рух пальцем униз не згортає застосунок (Bot API 7.7). Повертає «відпустити». */
export function holdVerticalSwipes(app: WebApp): () => void {
  if (!app.isVersionAtLeast("7.7")) return () => undefined;
  app.disableVerticalSwipes?.();
  return () => app.enableVerticalSwipes?.();
}

const BRAND_BG = "#ffffff";

export type { WebApp };

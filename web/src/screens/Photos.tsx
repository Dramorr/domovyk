// Фото об'єкта (FR-PRP-10, ADR 0011): міні-слайдер, перегляд на весь екран і керування для власника.
// Файли — за авторизацією (initData), тому показуємо через blob-URL і тримаємо в кеші сесії.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { api, ApiFailure, type Photo } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { era, recall, remember } from "../memory";
import { confirm, type WebApp } from "../telegram";
import { errorText, Sheet, SheetHead, toast } from "../ui";

export const PHOTO_MAX = 15; // як PropertiesConfig.max_photos на бекенді

/** Звідки брати файли: власник — через об'єкт, учасники оренди — через оренду, орендар у пошуку — через оголошення.
 *  `move-in` — «Стан при заселенні»: id — оренди. */
export type PhotoSource = { kind: "property" | "lease" | "listing" | "move-in"; id: string };

/** Фото для показу; підпис є лише у «Стані при заселенні». */
export type Shot = Pick<Photo, "id" | "width" | "height"> & { position?: number; caption?: string | null };

const PHOTO_BASE = {
  property: (id: string) => `properties/${id}`,
  lease: (id: string) => `leases/${id}`,
  listing: (id: string) => `listings/${id}`,
  "move-in": (id: string) => `leases/${id}/move-in`,
} as const;

function photoPath(src: PhotoSource, photoId: string): string {
  return `/api/v1/${PHOTO_BASE[src.kind](encodeURIComponent(src.id))}/photos/${encodeURIComponent(photoId)}`;
}

const urls = new Map<string, Promise<string>>();
// Уже завантажені: на знайомій сторінці фото є одразу, без сірого кадру.
const ready = new Map<string, string>();

function photoUrl(path: string): Promise<string> {
  let url = urls.get(path);
  if (!url) {
    url = api.photoFile(path).then(({ data }) => {
      const made = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
      ready.set(path, made);
      return made;
    });
    url.catch(() => urls.delete(path));
    urls.set(path, url);
  }
  return url;
}

/** Фото в рамці. `frame`: горизонтальне заповнює рамку, вертикальне — цілком на розмитому тлі з себе ж. */
export function PhotoImage({ src, photo, mode }: { src: PhotoSource; photo: Shot; mode: "frame" | "cover" | "contain" }) {
  const path = photoPath(src, photo.id);
  const [url, setUrl] = useState<string | null>(ready.get(path) ?? null);
  /** Щойно завантажилось — проступає, а не вискакує. */
  const [late] = useState(!url);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    photoUrl(path)
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [path]);

  if (!url) return <span className={`photo-ph${failed ? " failed" : ""}`} />;
  const portrait = photo.height > photo.width * 1.05;
  if (mode === "frame" && portrait) {
    return (
      <>
        <img className={`photo-img photo-backdrop${late ? " late" : ""}`} src={url} alt="" aria-hidden draggable={false} />
        <img className={`photo-img contain${late ? " late" : ""}`} src={url} alt="" draggable={false} />
      </>
    );
  }
  return <img className={`photo-img${mode === "contain" ? " contain" : ""}${late ? " late" : ""}`} src={url} alt="" draggable={false} />;
}

function useSlideIndex() {
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const onScroll = () => {
    const el = ref.current;
    if (el && el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };
  return { ref, index, onScroll };
}

function Dots({ count, index }: { count: number; index: number }) {
  // Більше — не вміщаються в ширину екрана, вистачить лічильника.
  if (count < 2 || count > PHOTO_MAX) return null;
  return (
    <span className="photo-dots" aria-hidden>
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={i === index ? "on" : ""} />
      ))}
    </span>
  );
}

/** Міні-слайдер: гортання пальцем, крапки, лічильник; тап — на весь екран. `compact` — нижча рамка 16:9. */
/** `onTap` — замість повноекранного перегляду (картка в результатах відкриває оголошення). */
export function PhotoSlider({
  photos,
  source,
  compact = false,
  onTap,
}: {
  photos: Photo[];
  source: PhotoSource;
  compact?: boolean;
  onTap?: () => void;
}) {
  const { ref, index, onScroll } = useSlideIndex();
  const [full, setFull] = useState<number | null>(null);
  if (photos.length === 0) return null;
  return (
    <div className={`photo-slider${compact ? " compact" : ""}`}>
      <div className="photo-track" ref={ref} onScroll={onScroll}>
        {photos.map((p, i) => (
          <button
            key={p.id}
            type="button"
            className="photo-slide"
            aria-label={t("ph_open", { n: String(i + 1), total: String(photos.length) })}
            onClick={() => (onTap ? onTap() : setFull(i))}
          >
            {Math.abs(i - index) <= 1 ? <PhotoImage src={source} photo={p} mode="frame" /> : <span className="photo-ph" />}
          </button>
        ))}
      </div>
      <Dots count={photos.length} index={index} />
      {photos.length > 1 && (
        <span className="photo-count">
          {index + 1}/{photos.length}
        </span>
      )}
      {full !== null && <PhotoViewer photos={photos} source={source} start={full} onClose={() => setFull(null)} />}
    </div>
  );
}

export function PhotoViewer({
  photos,
  source,
  start,
  onClose,
}: {
  photos: Shot[];
  source: PhotoSource;
  start: number;
  onClose: () => void;
}) {
  const { ref, index, onScroll } = useSlideIndex();
  const caption = photos[index]?.caption;

  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollLeft = start * el.clientWidth;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [ref, start, onClose]);

  return createPortal(
    <div className="photo-viewer" role="dialog" aria-modal="true">
      <div className="photo-track" ref={ref} onScroll={onScroll}>
        {photos.map((p, i) => (
          <div key={p.id} className="photo-slide">
            {Math.abs(i - index) <= 1 ? <PhotoImage src={source} photo={p} mode="contain" /> : <span className="photo-ph" />}
          </div>
        ))}
      </div>
      <button type="button" className="photo-close" aria-label={t("ph_close")} onClick={onClose}>
        <Icon name="close" size={22} />
      </button>
      {caption && <p className="photo-caption">{caption}</p>}
      <Dots count={photos.length} index={index} />
      {photos.length > 1 && (
        <span className="photo-count">
          {index + 1}/{photos.length}
        </span>
      )}
    </div>,
    document.body,
  );
}

function photoError(e: unknown, tooMany: string): string {
  if (e instanceof ApiFailure && e.kind === "domain" && e.field === "file" && e.reason) {
    if (e.reason === "too_many") return tooMany;
    return t(`ph_err_${e.reason}` as TextKey);
  }
  return errorText(e);
}

// Завантаження живе довше за екран: вийшли й повернулись — черга та сама. Стан — у memory.ts, тож вихід
// з акаунта його стирає; тут — хто на нього дивиться й куди віддавати відповіді.

type Uploading = { progress: { done: number; total: number } | null; error: string | null };
type Via = { send: (file: Blob) => Promise<unknown>; done: (result: unknown) => void };

const IDLE: Uploading = { progress: null, error: null };
const viewers = new Map<string, Set<() => void>>();
const vias = new Map<string, Via>();
/** Сторінки, де ці фото просто показують: бачать нове, навіть коли шторка закрита. */
const shows = new Map<string, Set<(result: unknown) => void>>();

const uploadKey = (src: PhotoSource) => `upload:${src.kind}:${src.id}`;
const uploadState = (key: string) => recall<Uploading>(key) ?? IDLE;

/** Чи ще йдуть фото сюди — просто зараз, а не на час останнього малювання. */
export const isUploading = (src: PhotoSource): boolean => !!uploadState(uploadKey(src)).progress;

function setUploading(key: string, next: Partial<Uploading>): void {
  remember(key, { ...uploadState(key), ...next });
  viewers.get(key)?.forEach((redraw) => redraw());
}

/** По одному; що не підійшло — кажемо наприкінці: на екрані, а коли з нього вже пішли — тостом. */
async function uploadAll(key: string, files: File[], room: number, tooMany: string): Promise<void> {
  if (!files.length || uploadState(key).progress) return;
  const mine = era();
  const batch = files.slice(0, room);
  const errors: string[] = files.length > room ? [tooMany] : [];
  setUploading(key, { progress: { done: 0, total: batch.length }, error: null });
  for (const [i, file] of batch.entries()) {
    try {
      const result = await vias.get(key)?.send(file);
      if (mine !== era()) return;
      // За цей час екран могли відкрити наново: відповідь — тому, що зараз.
      vias.get(key)?.done(result);
      shows.get(key)?.forEach((show) => show(result));
    } catch (e) {
      if (mine !== era()) return;
      errors.push(photoError(e, tooMany));
    }
    setUploading(key, { progress: { done: i + 1, total: batch.length } });
  }
  const why = [...new Set(errors)].join(" ");
  const seen = !!viewers.get(key)?.size;
  setUploading(key, { progress: null, error: seen && why ? why : null });
  if (why && !seen) toast(t("ph_err_some", { why }), true);
}

/** Черга фото квартири додала ще одне: `show` отримує весь список. Без змін — через useCallback. */
export function usePhotosAdded(propertyId: string, show: (photos: Photo[]) => void): void {
  useEffect(() => {
    const key = uploadKey({ kind: "property", id: propertyId });
    const all = shows.get(key) ?? new Set();
    const mine = (result: unknown) => show(result as Photo[]);
    shows.set(key, all.add(mine));
    return () => void all.delete(mine);
  }, [propertyId, show]);
}

/** Додати кілька фото одразу, з поступом. `done` — відповідь сервера на кожне. */
export function usePhotoUpload<T>({
  source,
  room,
  tooMany,
  send,
  done,
}: {
  source: PhotoSource;
  room: number;
  tooMany: string;
  send: (file: Blob) => Promise<T>;
  done?: (result: T) => void;
}) {
  const key = uploadKey(source);
  const input = useRef<HTMLInputElement>(null);
  const watch = useCallback(
    (redraw: () => void) => {
      const all = viewers.get(key) ?? new Set();
      viewers.set(key, all.add(redraw));
      return () => {
        all.delete(redraw);
        // Помилку вже бачили.
        if (!all.size && recall(key) && !uploadState(key).progress) remember(key, IDLE);
      };
    },
    [key],
  );
  const { progress, error } = useSyncExternalStore(watch, () => uploadState(key));
  useEffect(() => void vias.set(key, { send, done: (x) => done?.(x as T) }));

  return {
    busy: !!progress,
    error,
    setError: (text: string | null) => setUploading(key, { error: text }),
    /** Напис плитки «Додати». */
    label: progress ? t("ph_uploading", { n: String(Math.min(progress.done + 1, progress.total)), total: String(progress.total) }) : t("ph_add"),
    pick: () => input.current?.click(),
    field: (
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void uploadAll(key, files, room, tooMany);
        }}
      />
    ),
  };
}

/** Керування фото об'єкта: додати (кілька одразу), зробити обкладинкою, видалити. */
export function PhotoManager({
  propertyId,
  photos,
  onChange,
  webApp,
}: {
  propertyId: string;
  photos: Photo[];
  onChange: (photos: Photo[]) => void;
  webApp: WebApp | null;
}) {
  const [busy, setBusy] = useState(false);
  const source: PhotoSource = { kind: "property", id: propertyId };
  const room = PHOTO_MAX - photos.length;
  const { setError, ...upload } = usePhotoUpload({ source, room, tooMany: t("ph_err_too_many"), send: (file) => api.addPhoto(propertyId, file), done: onChange });

  async function act(action: () => Promise<Photo[]>) {
    setBusy(true);
    setError(null);
    try {
      onChange(await action());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="hint small">{t("ph_hint", { max: String(PHOTO_MAX) })}</p>
      <div className="photo-grid">
        {photos.map((p, i) => (
          <div key={p.id} className="photo-tile">
            <PhotoImage src={source} photo={p} mode="cover" />
            {i === 0 && <span className="photo-badge">{t("ph_cover")}</span>}
            <div className="photo-tile-actions">
              {i > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  aria-label={t("ph_make_cover")}
                  title={t("ph_make_cover")}
                  onClick={() => act(() => api.coverPhoto(propertyId, p.id))}
                >
                  <Icon name="star" size={18} />
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                aria-label={t("ph_delete")}
                title={t("ph_delete")}
                onClick={async () => {
                  if (await confirm(webApp, t("ph_delete_confirm"))) await act(() => api.deletePhoto(propertyId, p.id));
                }}
              >
                <Icon name="trash" size={16} />
              </button>
            </div>
          </div>
        ))}
        {room > 0 && (
          <button type="button" className="photo-tile photo-add" disabled={upload.busy} onClick={upload.pick}>
            <Icon name="plus" size={26} />
            <span>{upload.label}</span>
          </button>
        )}
      </div>
      {upload.field}
      {upload.error && <p className="error">{upload.error}</p>}
    </div>
  );
}

/** Керування фото квартири — шторкою поверх сторінки, а не окремим екраном. */
export function PhotoSheet({
  propertyId,
  photos,
  onChange,
  webApp,
  onClose,
}: {
  propertyId: string;
  photos: Photo[];
  onChange: (photos: Photo[]) => void;
  webApp: WebApp | null;
  onClose: () => void;
}) {
  return (
    <Sheet label={t("ph_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("ph_title")} onClose={close} />
          <PhotoManager propertyId={propertyId} photos={photos} onChange={onChange} webApp={webApp} />
        </>
      )}
    </Sheet>
  );
}

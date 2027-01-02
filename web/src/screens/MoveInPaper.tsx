// «Стан при заселенні» (ADR 0062): фото кімнат, ключі, техніка й пошкодження на аркуші. Власник пише просто
// на ньому й надсилає, відповідальний орендар підтверджує — і далі це вже незмінний доказ для обох.

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { api, ApiFailure, type Lease, type MoveIn, type MoveInPhoto } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useLive, useLiveData } from "../live";
import { era, recall, remember } from "../memory";
import { confirm, type WebApp } from "../telegram";
import { EmptyState, errorField, errorText, toast } from "../ui";
import { writeSheet } from "../writing";
import { leaseHead } from "./DealPath";
import { Desk, fullDate } from "./LeasePaper";
import { PaperHead, Row, Sides, type Action } from "./Paper";
import { isUploading, PhotoImage, PhotoViewer, usePhotoUpload, type PhotoSource } from "./Photos";

const PHOTOS_MAX = 40; // як MoveInConfig.max_photos на бекенді
const NOTE_MAX = 1000; // обидва — як у domain/movein.py
const CAPTION_MAX = 40;

const NOTES = [
  { at: "keys", label: "mi_keys" },
  { at: "appliances", label: "mi_appliances" },
  { at: "damages", label: "mi_damages" },
] as const;

// ------------------------------------------------------------ правки власника

/** Запити однієї оренди йдуть по черзі, навіть коли з екрана вже пішли: остання відповідь завжди найновіша. */
const lanes = new Map<string, Promise<unknown>>();

function inLane<T>(id: string, action: () => Promise<T>): Promise<T> {
  const mine = era();
  // Вийшли з акаунта — решта черги не йде від імені наступного.
  const step = () => (mine === era() ? action() : Promise.reject(new ApiFailure("unauthorized")));
  const next = (lanes.get(id) ?? Promise.resolve()).then(step, step);
  lanes.set(id, next);
  return next;
}

/** Написане, але ще не збережене: ключ — розділ або фото, чий це підпис. */
type Edits = Record<string, string>;

const isNote = (at: string): at is (typeof NOTES)[number]["at"] => NOTES.some((x) => x.at === at);

const savedText = (m: MoveIn, at: string): string => (isNote(at) ? m[at] : m.photos.find((p) => p.id === at)?.caption) ?? "";

/** Дані екрана й усе, що власник у них пише. Незбережене лежить у пам'яті застосунку: не дійшло — буде на
 *  місці, коли сторінку відкриють знову. */
function useMoveIn(id: string) {
  const dataKey = `move-in:${id}`;
  const editsKey = `move-in-edits:${id}`;
  const latest = useRef<MoveIn | null>(recall<MoveIn>(dataKey));
  const load = useCallback(() => inLane(id, async () => (latest.current = await api.moveIn(id))), [id]);
  const { data: m, error, set, reload } = useLiveData<MoveIn>(load, null, dataKey);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  /** Поле, у якому зараз курсор: чужа зміна його не чіпає. */
  const [held, setHeld] = useState<{ at: string; text: string } | null>(null);
  const focus = useRef<string | null>(null);
  const gone = useRef(false);
  const born = useRef(era());
  const [failed, setFailed] = useState<{ at: string; text: string } | null>(null);

  const read = () => recall<Edits>(editsKey) ?? {};
  const write = (next: Edits) => {
    remember(editsKey, next);
    redraw();
  };
  const drop = (at: string) => write(Object.fromEntries(Object.entries(read()).filter(([x]) => x !== at)));

  const apply = (next: MoveIn) => {
    if (born.current !== era()) return;
    latest.current = next;
    remember(dataKey, next);
    set(next);
  };
  /** Дія й її відповідь — разом у черзі: наступний запит бачить уже новий стан. */
  const act = (action: () => Promise<MoveIn>) => inLane(id, async () => apply(await action()));

  /** Зберегти все написане. false — щось не дійшло, воно лишилось на екрані. */
  async function save(): Promise<boolean> {
    if (!Object.keys(read()).length) return true;
    let at = "";
    try {
      await inLane(id, async () => {
        const sent = read();
        const now = latest.current;
        if (!now?.can_edit) return;
        const settle = (x: string) => {
          // Дописали, доки зберігалось, — новіше не чіпаємо.
          if (focus.current !== x && read()[x] === sent[x]) drop(x);
        };
        const dirty = Object.keys(sent).filter((x) => (isNote(x) || now.photos.some((p) => p.id === x)) && sent[x]?.trim() !== savedText(now, x));
        Object.keys(sent).filter((x) => !dirty.includes(x)).forEach(settle);

        const notes = dirty.filter(isNote);
        if (notes[0]) {
          at = notes[0];
          const note = (x: (typeof NOTES)[number]["at"]) => (sent[x] ?? savedText(now, x)).trim() || null;
          apply(await api.saveMoveIn(id, { keys: note("keys"), appliances: note("appliances"), damages: note("damages") }));
          notes.forEach(settle);
        }
        for (const photo of dirty.filter((x) => !isNote(x))) {
          at = photo;
          apply(await api.captionMoveInPhoto(id, photo, sent[photo]?.trim() || null));
          settle(photo);
        }
      });
      setFailed(null);
      return true;
    } catch (e) {
      if (gone.current && born.current === era()) toast(errorText(e), true);
      setFailed({ at, text: errorText(e) });
      // Сервер відмовив: стан міг змінитись на іншому пристрої.
      if (e instanceof ApiFailure && e.kind === "domain") void reload();
      return false;
    }
  }

  const saving = useRef(save);
  saving.current = save;
  useEffect(() => {
    gone.current = false;
    // Лишилось з минулого разу.
    void saving.current();
    // Кнопка «Назад» чи згорнутий застосунок курсора з поля не забирають.
    const hide = () => void (document.visibilityState === "hidden" && saving.current());
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      gone.current = true;
      focus.current = null;
      void saving.current();
    };
  }, []);
  // Не зберегло через зв'язок — пробуємо ще, коли він є.
  useLive(() => void (failed && save()));

  const editable = !!m?.can_edit;
  useEffect(() => {
    if (editable) return;
    focus.current = null;
    setHeld(null);
    // Полів уже немає: збережене більше не тримаємо, інакше воно перекрило б новіше після «Змінити».
    const now = latest.current;
    if (now) remember(editsKey, Object.fromEntries(Object.entries(recall<Edits>(editsKey) ?? {}).filter(([x, v]) => v.trim() !== savedText(now, x))));
  }, [editable, editsKey]);

  const text = (at: string): string => read()[at] ?? (held?.at === at ? held.text : m ? savedText(m, at) : "");
  return {
    m,
    error,
    reload,
    act,
    save,
    drop,
    text,
    failed: (at: string) => failed?.at === at && <p className="error">{failed.text}</p>,
    /** Властивості поля: пишемо, виходимо з нього — зберігаємо. */
    field: (at: string) => ({
      value: text(at),
      onFocus: () => {
        focus.current = at;
        setHeld({ at, text: text(at) });
      },
      onChange: (e: { target: { value: string } }) => write({ ...read(), [at]: e.target.value }),
      onBlur: () => {
        focus.current = null;
        setHeld(null);
        void save();
      },
    }),
  };
}

// ------------------------------------------------------------ аркуш

export function MoveInPaper({ l, webApp }: { l: Lease; webApp: WebApp }) {
  const { m, error: unread, reload, act, save, drop, text, failed, field } = useMoveIn(l.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState<number | null>(null);
  const photos = m?.photos ?? [];
  const source: PhotoSource = { kind: "move-in", id: l.id };
  const upload = usePhotoUpload({
    source,
    room: PHOTOS_MAX - photos.length,
    tooMany: t("mi_err_too_many", { max: String(PHOTOS_MAX) }),
    send: (file) => act(() => api.addMoveInPhoto(l.id, file)),
  });

  // Надіслали, повернули, підтвердили — аркуш пишеться наново, і доти дії не натискаються (ADR 0050).
  const body = useRef<HTMLDivElement>(null);
  const stage = m && `${m.status}:${m.revision}`;
  const was = useRef(stage);
  useLayoutEffect(() => {
    const first = was.current === null;
    if (stage === was.current) return;
    was.current = stage;
    const sheet = body.current?.closest<HTMLElement>(".path-sheet");
    if (sheet && !first) writeSheet(sheet);
  }, [stage]);

  if (!m) return unread ? <p className="error">{unread}</p> : <div className="skeleton" style={{ height: 320 }} />;

  const live = l.status === "active" || l.status === "ending";
  const edit = m.can_edit;

  if (!edit && !photos.length && !NOTES.some((x) => m[x.at])) {
    return (
      <>
        <h1>{t("mi_title")}</h1>
        <EmptyState pose={live ? "tea" : "sleep"}>
          <p>{t(live ? "mi_draft" : "mi_none")}</p>
        </EmptyState>
      </>
    );
  }

  async function run(action: () => Promise<MoveIn>, explain: (e: unknown) => string = errorText) {
    setBusy(true);
    setError(null);
    try {
      await act(action);
    } catch (e) {
      setError(explain(e));
      // Інша сторона могла щось змінити — показуємо, як є.
      if (e instanceof ApiFailure && e.kind === "domain") await reload();
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    // Надіслане вже не приймає фото: решта черги загубилась би.
    if (isUploading(source)) return;
    setBusy(true);
    // Кнопка не забирає курсора з поля на iPhone, тож дописане зберігаємо тут.
    if (await save()) await run(() => api.sendMoveIn(l.id));
    else setBusy(false);
  }

  async function approve(seen: number) {
    if (!(await confirm(webApp, t("mi_confirm_ask")))) return;
    await run(
      () => api.confirmMoveIn(l.id, seen),
      (e) => (errorField(e) === "revision" ? t("mi_changed") : errorText(e)),
    );
  }

  async function remove(photo: MoveInPhoto) {
    if (!(await confirm(webApp, t("ph_delete_confirm")))) return;
    await run(async () => {
      const next = await api.deleteMoveInPhoto(l.id, photo.id);
      drop(photo.id);
      return next;
    });
  }

  const state =
    m.status === "confirmed"
      ? m.confirmed_at && t("mi_confirmed", { date: fullDate(m.confirmed_at) })
      : m.status === "sent"
        ? live
          ? !m.can_confirm && t("mi_waiting")
          : t("mi_unconfirmed")
        : !edit && t("mi_unsent");
  const ready = photos.length > 0 || NOTES.some((x) => text(x.at).trim());
  const acts: Action[] = edit
    ? [{ label: t("mi_send"), icon: "send", disabled: !ready || upload.busy, onClick: () => void send() }]
    : m.can_reopen
      ? [{ label: t("mi_edit"), icon: "edit", tone: "quiet", onClick: () => void run(() => api.reopenMoveIn(l.id)) }]
      : m.can_confirm
        ? [{ label: t("mi_confirm"), icon: "check", onClick: () => void approve(m.revision) }]
        : [];

  return (
    <Desk>
      <PaperHead {...leaseHead(l)} kind={t("mi_title")} />
      {state && (
        <div className="deal-rows">
          <Row>{state}</Row>
        </div>
      )}
      <div ref={body} className="mi">
        {(edit || photos.length > 0) && (
          <div className="mi-shots">
            {photos.map((p, i) => {
              const n = String(i + 1);
              return (
                <figure key={p.id}>
                  <button type="button" className="mi-shot" aria-label={t("ph_open", { n, total: String(photos.length) })} onClick={() => setFull(i)}>
                    <PhotoImage src={source} photo={p} mode="cover" />
                  </button>
                  {edit && (
                    <button type="button" className="mi-drop" disabled={busy} aria-label={t("mi_delete_n", { n })} onClick={() => void remove(p)}>
                      <Icon name="trash" size={16} />
                    </button>
                  )}
                  {edit ? (
                    <input
                      type="text"
                      maxLength={CAPTION_MAX}
                      readOnly={busy}
                      placeholder={t("mi_room")}
                      aria-label={t("mi_room_n", { n })}
                      enterKeyHint="done"
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      {...field(p.id)}
                    />
                  ) : (
                    p.caption && <figcaption>{p.caption}</figcaption>
                  )}
                  {edit && failed(p.id)}
                </figure>
              );
            })}
            {edit && photos.length < PHOTOS_MAX && (
              <button type="button" className="mi-shot photo-add" disabled={busy || upload.busy} onClick={upload.pick}>
                <Icon name="plus" size={26} />
                <span>{upload.label}</span>
              </button>
            )}
          </div>
        )}
        {edit && upload.field}
        {upload.error && <p className="error">{upload.error}</p>}
        {NOTES.filter((x) => edit || m[x.at]).map((x) => (
          <section key={x.at}>
            <h3 className="paper-month" id={`mi-${x.at}`}>
              {t(x.label)}
            </h3>
            {edit ? (
              // Копія тексту під полем тримає його висоту: поле росте саме, без замірів і стрибків прокрутки.
              <div className="mi-note" data-text={text(x.at)}>
                <textarea className="deal-write" rows={2} maxLength={NOTE_MAX} readOnly={busy} aria-labelledby={`mi-${x.at}`} {...field(x.at)} />
              </div>
            ) : (
              <p className="mi-text">{m[x.at]}</p>
            )}
            {edit && failed(x.at)}
          </section>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <Sides sides={[]} acts={acts} busy={busy} />
      {full !== null && photos[full] && <PhotoViewer photos={photos} source={source} start={full} onClose={() => setFull(null)} />}
    </Desk>
  );
}

// Власник: новий об'єкт і власність (BOT_FLOWS §3: PRP-NEW, PRP-OWN). Список — LandlordHome, картка — PropertyCard.

import { Cells } from "../choice";
import { useCallback, useContext, useEffect, useRef, useState } from "react";

import {
  api,
  ApiFailure,
  type AddressCandidate,
  type City,
  type Ownership,
  type Property,
  type PropertyCreate,
} from "../api/client";
import { DIIA_URL } from "../config";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { StateLine } from "../sections";
import { Field, errorCode, errorField, errorText, NavContext, Sheet, SheetHead, toast } from "../ui";
import { Stepper, type Step } from "./Stepper";
import { PdfPreview } from "./PdfPreview";

export function numberOrNull(raw: string): number | null {
  const value = raw.trim().replace(",", ".");
  if (!value) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function fieldName(field: string | undefined): string {
  const names: Record<string, TextKey> = {
    apartment: "prp_apartment",
    street: "prp_street",
    house_number: "prp_house",
    entrance: "prp_entrance",
    floor: "prp_floor",
    rooms: "prp_rooms",
    area: "prp_area",
  };
  return field && names[field] ? t(names[field]) : (field ?? "");
}

export function propertyError(e: unknown): string {
  switch (errorCode(e)) {
    case "duplicate_address":
      return t("prp_duplicate");
    case "property_already_yours":
      return t("prp_already_yours");
    case "has_open_lease":
      return t("prp_delete_has_lease");
    case "has_live_listing":
      return t("prp_delete_has_listing");
    case "phone_required":
      return t("prp_phone_required");
    case "invalid_input":
      return errorField(e) ? t("prp_bad_field", { field: fieldName(errorField(e)) }) : errorText(e);
    default:
      return errorText(e);
  }
}

// ------------------------------------------------------------------- PRP-NEW

type Draft = {
  kind: "apartment" | "house";
  /** Точка на карті й район, якщо геокодер знає цей будинок. */
  address: AddressCandidate | null;
  street: string;
  house: string;
  apartment: string;
  entrance: string;
  floor: string;
  rooms: number;
  area: string;
};

const EMPTY: Draft = {
  kind: "apartment",
  address: null,
  street: "",
  house: "",
  apartment: "",
  entrance: "",
  floor: "",
  rooms: 1,
  area: "",
};

/** Поле кроку «Адреса», яке не прийме сервер: ті самі межі, що в domain/properties.py. */
function badField(d: Draft): string | null {
  const bare = (raw: string, prefix: RegExp) => raw.trim().toLowerCase().replace(prefix, "").replace(/\s/g, "");
  const house = bare(d.house, /^(буд(инок)?\.?|№)\s*/).replace(/-(?=[а-яіїєґa-z])/g, "");
  if (!/^\d{1,4}[а-яіїєґa-z]?(\/\d{1,4}[а-яіїєґa-z]?)?$/.test(house)) return "house_number";
  if (d.kind === "apartment" && !/^[0-9а-яіїєґa-z/-]{1,10}$/.test(bare(d.apartment, /^(кв(артира)?\.?|№)\s*/))) return "apartment";
  const outside = (raw: string, min: number, max: number) => {
    const n = numberOrNull(raw);
    return raw.trim() !== "" && (n === null || n < min || n > max);
  };
  if (outside(d.floor, -3, 100) || !Number.isInteger(numberOrNull(d.floor) ?? 0)) return "floor";
  if (outside(d.area, 5, 1000)) return "area";
  return null;
}

const DOC_MAX_MB = 10; // як OWNERSHIP_MAX_DOCUMENT_MB на бекенді

type Doc = { blob: Blob; name: string };

const letters = (s: string) => s.toLowerCase().replace(/[’ʼ`]/g, "'").split(/[^\p{L}\d']+/u).filter(Boolean);
/** Тип вулиці («вул.», «просп.») геокодер пише повністю — порівнюємо лише назву. */
const STREET_TYPE = /^(вул|просп|пл|бульв|пров|наб)$/;

function sameHouse(a: AddressCandidate, street: string, house: string): boolean {
  const plain = (s: string) => s.toLowerCase().replace(/[\s-]/g, "");
  const there = letters(a.street);
  return plain(a.house_number) === plain(house) && letters(street).every((w) => STREET_TYPE.test(w) || there.includes(w));
}

/** Вулиця з підказками від трьох букв. Немає в довіднику (нова) — лишаємо, як написали. */
function StreetInput({ value, city, onChange }: { value: string; city?: string; onChange: (street: string) => void }) {
  const [found, setFound] = useState<string[] | null>(null);
  const [picked, setPicked] = useState(value);
  const q = value.trim();

  useEffect(() => {
    if (q.length < 3 || value === picked) {
      setFound(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      api
        .streets(q, city)
        .then((all) => live && setFound(all))
        .catch(() => live && setFound(null));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [q, value, picked, city]);

  const open = !!found && found.length > 0;
  return (
    <>
      <div className={`search-field street${open ? " open" : ""}`}>
        <Field label={t("prp_street")}>
          <input
            id="prp-street"
            className="input"
            autoComplete="off"
            value={value}
            maxLength={100}
            placeholder={t("prp_street_placeholder")}
            onChange={(e) => onChange(e.target.value)}
          />
        </Field>
        {open && (
          <div className="suggest" role="listbox" aria-label={t("prp_street")}>
            {found.map((street) => (
              <button
                key={street}
                type="button"
                role="option"
                aria-selected={false}
                className="suggest-item"
                onClick={() => {
                  setPicked(street);
                  setFound(null);
                  onChange(street);
                }}
              >
                <span className="row-title">{street}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {found && !open && <p className="hint small">{t("prp_street_unknown")}</p>}
    </>
  );
}

/** PRP-NEW: слайдер кроків. Довідку можна додати одразу (тоді перевірка йде сама) або пізніше. */
export function NewProperty({ onBack, onCreated }: { onBack: () => void; onCreated: (p: Property) => void }) {
  const [at, setAt] = useState(0);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const [created, setCreated] = useState<Property | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // ADR 0008: місто з довідника. Вибір показуємо, лише коли активних міст більше одного.
  const [cities, setCities] = useState<City[]>([]);
  const [city, setCity] = useState<string | undefined>(undefined);

  useEffect(() => {
    api
      .cities()
      .then((all) => {
        const active = all.filter((c) => c.status === "active");
        setCities(active);
        setCity((c) => c ?? active[0]?.code);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [at]);

  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setBad(null);
    setError(null);
  };
  const go = (i: number) => {
    setError(null);
    setAt(i);
  };

  const addressReady = draft.street.trim().length >= 2 && !!draft.house.trim() && (draft.kind === "house" || !!draft.apartment.trim());

  /** «Далі»: шукаємо будинок заради району й точки на карті. Не знайшовся — не біда, адреса є. */
  async function locate() {
    if (busy || !addressReady) return;
    const wrong = badField(draft);
    setBad(wrong);
    if (wrong) return setError(t("prp_bad_field", { field: fieldName(wrong) }));
    setBusy(true);
    setError(null);
    try {
      const found = await api.searchAddress(`${draft.street}, ${draft.house}`, city);
      set({ address: found.find((a) => sameHouse(a, draft.street, draft.house)) ?? null });
    } catch {
      set({ address: null });
    } finally {
      setBusy(false);
    }
    go(1);
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    if (file.size > DOC_MAX_MB * 1024 * 1024) return setError(t("own_bad_file", { mb: String(DOC_MAX_MB) }));
    // Читаємо одразу: на телефонах Telegram дає файл через тимчасовий доступ.
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      return setError(t("own_read_failed"));
    }
    if (data.byteLength === 0) return setError(t("own_read_failed"));
    setDoc({ blob: new Blob([data], { type: "application/pdf" }), name: file.name || "document.pdf" });
  }

  function body(): PropertyCreate {
    const a = draft.address;
    return {
      kind: draft.kind,
      address: {
        city_code: city ?? null,
        street: draft.street,
        house_number: draft.house,
        district: a?.district ?? null,
        lat: a?.lat ?? null,
        lon: a?.lon ?? null,
        place_id: a?.place_id ?? null,
      },
      apartment: draft.kind === "apartment" ? draft.apartment : null,
      entrance: draft.entrance || null,
      floor: numberOrNull(draft.floor),
      rooms: draft.rooms,
      area: numberOrNull(draft.area),
    };
  }

  async function create() {
    setBusy(true);
    setError(null);
    let prop = created;
    try {
      prop ??= await api.createProperty(body());
      setCreated(prop);
    } catch (e) {
      // Сервер не прийняв адресу чи поле — виправляють їх на першому кроці, а не біля довідки.
      if (["invalid_input", "duplicate_address", "property_already_yours"].includes(errorCode(e) ?? "")) {
        setBad(errorField(e) ?? null);
        setAt(0);
      }
      setError(propertyError(e));
      setBusy(false);
      return;
    }
    if (doc) {
      try {
        await api.uploadDocument(prop.id, doc.blob, doc.name);
        await api.submitOwnership(prop.id);
      } catch (e) {
        // Об'єкт уже є — не створюємо вдруге; довідку можна додати в розділі «Власність».
        setError(t("prp_doc_failed", { error: errorText(e) }));
        setBusy(false);
        return;
      }
    }
    onCreated(prop);
  }

  const steps: Step[] = [
    {
      key: "address",
      title: t("prp_step_address_title"),
      content: (
        <div className="form-rows">
          <Cells<Draft["kind"]>
            kind="one"
            name={t("prp_kind_question")}
            picked={[draft.kind]}
            options={["apartment", "house"]}
            label={(kind) => t(kind === "apartment" ? "prp_kind_apartment_plain" : "prp_kind_house_plain")}
            onPick={(kind) => set({ kind })}
          />
          {cities.length > 1 && city && (
            <Field label={t("prp_city")} keep>
              <select
                className="input"
                value={city}
                onChange={(e) => {
                  setCity(e.target.value);
                  set({ street: "", address: null });
                }}
              >
                {cities.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <StreetInput value={draft.street} city={city} onChange={(street) => set({ street, address: null })} />
          <div className={draft.kind === "apartment" ? "pair" : undefined}>
            <Field label={t("prp_house")}>
              <input
                className="input"
                aria-invalid={bad === "house_number"}
                value={draft.house}
                maxLength={20}
                placeholder="12"
                onChange={(e) => set({ house: e.target.value, address: null })}
              />
            </Field>
            {draft.kind === "apartment" && (
              <Field label={t("prp_apartment")}>
                <input className="input" aria-invalid={bad === "apartment"} value={draft.apartment} maxLength={10} onChange={(e) => set({ apartment: e.target.value })} />
              </Field>
            )}
          </div>
          <div className="field">
            {t("prp_rooms")}
            <Cells<number>
              kind="one"
              name={t("prp_rooms")}
              picked={[draft.rooms]}
              options={[0, 1, 2, 3, 4, 5]}
              label={(n) => (n === 0 ? t("rooms_studio") : n === 5 ? "5+" : String(n))}
              onPick={(rooms) => set({ rooms })}
            />
          </div>
          <p className="hint small">{t("prp_more_optional")}</p>
          <div className="pair three">
            <Field label={t("prp_entrance")}>
              <input className="input" value={draft.entrance} maxLength={10} onChange={(e) => set({ entrance: e.target.value })} />
            </Field>
            <Field label={t("prp_floor")}>
              <input className="input" inputMode="numeric" aria-invalid={bad === "floor"} value={draft.floor} maxLength={3} onChange={(e) => set({ floor: e.target.value })} />
            </Field>
            <Field label={t("prp_area")}>
              <input className="input" inputMode="decimal" aria-invalid={bad === "area"} value={draft.area} maxLength={7} onChange={(e) => set({ area: e.target.value })} />
            </Field>
          </div>
        </div>
      ),
      action: {
        label: busy ? t("saving") : t("next"),
        disabled: busy || !addressReady,
        onClick: () => void locate(),
      },
    },
    {
      key: "doc",
      title: t("prp_step_doc_title"),
      content: (
        <>
          <OwnershipWhy />
          {doc ? (
            <FileRow name={doc.name} file={doc.blob} busy={busy} onRemove={() => setDoc(null)} />
          ) : (
            // Файл піде лише з кнопкою внизу, тож «Завантажую…» тут не кажемо.
            <UploadField limitMb={DOC_MAX_MB} busy={false} onClick={() => !busy && fileInput.current?.click()} />
          )}
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden onChange={onFile} />
        </>
      ),
      action: created
        ? { label: t("prp_open_property"), final: true, onClick: () => onCreated(created) }
        : {
            label: busy ? t("saving") : t(doc ? "prp_create" : "prp_create_no_doc"),
            final: true,
            icon: doc ? "check" : undefined,
            secondary: !doc,
            disabled: busy,
            onClick: () => void create(),
          },
    },
  ];

  // Уперед крапкою чи свайпом — теж через перевірку полів.
  return <Stepper steps={steps} at={at} onGo={(i) => (i > at ? void locate() : go(i))} onExit={onBack} error={error} />;
}

// ------------------------------------------------------------------- PRP-OWN

/** Навіщо довідка, яка саме і де її взяти. Спільне для нової квартири й шторки «Власність». */
function OwnershipWhy() {
  const nav = useContext(NavContext);
  return (
    <>
      <p>
        {t("own_why")}{" "}
        {nav?.links.privacy && (
          <>
            {t("own_more")}{" "}
            <button type="button" className="inline-link" onClick={() => nav.openLink(nav.links.privacy)}>
              {t("own_privacy")}
            </button>
            .
          </>
        )}
      </p>
      <p>{t("own_what")}</p>
      <button type="button" className="button diia" onClick={() => nav?.openLink(DIIA_URL)}>
        {t("own_open_diia")}
      </button>
    </>
  );
}

/** Поле, куди додають файл. */
function UploadField({ limitMb, busy, onClick }: { limitMb: number; busy: boolean; onClick: () => void }) {
  return (
    <button type="button" className="upload-field" disabled={busy} onClick={onClick}>
      <Icon name="upload" size={24} />
      <b>{t(busy ? "own_uploading" : "own_add_file")}</b>
      <span>{t("own_file_limits", { mb: String(limitMb) })}</span>
    </button>
  );
}

/** Доданий файл: перша сторінка (коли файл вибрано щойно), назва й «Видалити». */
function FileRow({ name, file, busy, onRemove }: { name: string; file?: Blob; busy?: boolean; onRemove?: () => void }) {
  return (
    <div>
      <div className="file-row">
        <Icon name="doc" size={20} />
        <span>{name}</span>
        {onRemove && (
          <button type="button" className="link" disabled={busy} onClick={onRemove}>
            {t("delete")}
          </button>
        )}
      </div>
      {file && <PdfPreview file={file} />}
    </div>
  );
}

/** Шторка «Власність»: стан або довідка. Відкривається з квартири й з переліку перед публікацією. */
export function OwnershipSheet({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const [own, setOwn] = useState<Ownership | null>(null);
  // Щойно вибрані файли — лише для прев'ю: сервер документ назад не віддає.
  const [local, setLocal] = useState<Record<string, Blob>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api
      .ownership(id)
      .then(setOwn)
      .catch((e: unknown) => setError(errorText(e)));
  }, [id]);

  useEffect(load, [load]);

  async function run(action: () => Promise<Ownership>) {
    setBusy(true);
    setError(null);
    try {
      setOwn(await action());
    } catch (e) {
      const code = errorCode(e);
      if (e instanceof ApiFailure && e.kind === "network") setError(t("own_upload_failed"));
      else if (code === "too_many_documents") setError(t("own_too_many"));
      else if (code === "invalid_input" && errorField(e) === "file")
        setError(t("own_bad_file", { mb: String(own?.max_document_mb ?? 10) }));
      else setError(errorText(e));
      load();
    } finally {
      setBusy(false);
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (own && file.size > own.max_document_mb * 1024 * 1024) {
      setError(t("own_bad_file", { mb: String(own.max_document_mb) }));
      return;
    }
    // Спершу читаємо файл повністю: на телефонах Telegram дає файл через тимчасовий
    // доступ, і потокове читання під час відправки може обірватися ще до сервера.
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      setError(t("own_read_failed"));
      return;
    }
    if (data.byteLength === 0) {
      setError(t("own_read_failed"));
      return;
    }
    const blob = new Blob([data], { type: "application/pdf" });
    const known = new Set(own?.verification?.documents.map((d) => d.id));
    await run(async () => {
      const next = await api.uploadDocument(id, blob, file.name || "document.pdf");
      const added = next.verification?.documents.find((d) => !known.has(d.id));
      if (added) setLocal((files) => ({ ...files, [added.id]: blob }));
      return next;
    });
  }

  // Окремого екрана «надіслано» немає: тост із галочкою, а рядок квартири вже каже «перевіряємо».
  async function submit(close: () => void) {
    setBusy(true);
    setError(null);
    try {
      await api.submitOwnership(id);
      toast(t("own_submitted_toast"));
      onChange();
      close();
    } catch (e) {
      setError(errorText(e));
      load();
      setBusy(false);
    }
  }

  const v = own?.verification;
  const collecting = own?.ownership_status === "unverified" || own?.ownership_status === "rejected";
  // Після відмови нова спроба = нова чернетка; документи відхиленої не показуємо як поточні.
  const draftDocs = v && v.status === "draft" ? v.documents : [];

  return (
    <Sheet label={t("prp_card_ownership")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("prp_card_ownership")} onClose={close} />
          {!own && !error && <div className="skeleton" />}
          {own?.ownership_status === "verified" && (
            <StateLine text={t("row_own_verified")} tone="good">
              {t("own_verified")}
            </StateLine>
          )}
          {own?.ownership_status === "pending" && <StateLine text={t("own_pending_title")}>{t("own_pending")}</StateLine>}
          {own?.ownership_status === "rejected" && v?.status === "rejected" && (
            <StateLine text={t("own_rejected_title")} tone="bad">
              {t("own_rejected", { reason: v.reject_reason ?? "" })}
            </StateLine>
          )}

          {own && collecting && (
            <>
              <OwnershipWhy />
              {draftDocs.map((d) => (
                <FileRow key={d.id} name={d.filename} file={local[d.id]} busy={busy} onRemove={() => void run(() => api.removeDocument(id, d.id))} />
              ))}
              <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden onChange={onFile} />
              {draftDocs.length === 0 ? (
                <UploadField limitMb={own.max_document_mb} busy={busy} onClick={() => fileInput.current?.click()} />
              ) : (
                <>
                  {draftDocs.length < own.max_documents && (
                    <button className="button secondary" disabled={busy} onClick={() => fileInput.current?.click()}>
                      <Icon name="upload" size={20} />
                      {t(busy ? "own_uploading" : "own_add_more")}
                    </button>
                  )}
                  <button className="button" disabled={busy} onClick={() => void submit(close)}>
                    <Icon name="send" size={20} />
                    {t("own_submit")}
                  </button>
                </>
              )}
              {own.dev_bypass_available && (
                <button
                  className="link quiet"
                  disabled={busy}
                  onClick={() => void run(() => api.devVerify(id)).then(onChange)}
                >
                  {t("own_dev_verify")}
                </button>
              )}
            </>
          )}

          {v?.status === "pending" && v.documents.map((d) => <FileRow key={d.id} name={d.filename} />)}
          {error && <p className="error">{error}</p>}
        </>
      )}
    </Sheet>
  );
}

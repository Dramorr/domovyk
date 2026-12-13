// Анкета об'єкта й рівень заповненості (FR-PRP-8). Форма будується з profileSpec.ts.
// Розділи — акордеоном (ProfileSections); окремі екрани лишились для анкети з оголошення й фото з шапки.

import { useEffect, useRef, useState } from "react";

import { api, type Photo, type Property, type PropertyDetails } from "../api/client";
import { t, type TextKey } from "../i18n";
import { PROFILE_KEYS, PROFILE_SECTIONS } from "../profileSpec";
import { PHOTO_MAX, PhotoManager } from "./Photos";
import { answered, SectionQuestions, type Values } from "./ProfileQuestions";
import type { WebApp } from "../telegram";
import { Chip, errorCode, errorField, errorText, Fold, formatAddress, Ring, Screen } from "../ui";

function label(key: string): string {
  return t(key as TextKey);
}

export function CompletenessBar({ p }: { p: Property }) {
  const c = p.completeness;
  if (!c) return null;
  return (
    <div className="completeness">
      <Ring percent={c.percent} warn={!c.publishable} />
      <div className="completeness-text">
        <strong>{label(`pf_level_${c.level}`)}</strong>
        <span className="hint small">{t("pf_answered", { n: String(c.answered), total: String(c.total) })}</span>
      </div>
    </div>
  );
}

export function PublishHint({ p }: { p: Property }) {
  const c = p.completeness;
  if (!c || c.publishable) return null;
  return (
    <div>
      {!c.publishable && (
        <p className="hint small">{t("pf_publish_min", { min: String(c.publish_min), left: String(c.publish_min - c.percent) })}</p>
      )}
    </div>
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function saveError(e: unknown): { text: string; section?: string } {
  // «heating_other» — свій варіант до «Опалення»: підпис і розділ — як у самого поля.
  const raw = errorField(e);
  const field = raw?.replace(/_other$/, "");
  const text =
    errorCode(e) === "contacts_in_text"
      ? raw !== field
        ? t("pf_contacts_in_other")
        : t("pf_contacts_in_text")
      : field
        ? t("prp_bad_field", { field: label(`pf_${field}`) })
        : errorText(e);
  const where = field ? PROFILE_SECTIONS.find((s) => s.fields.some((f) => f.key === field)) : undefined;
  return { text, section: where?.key };
}

function bodyOf(values: Values): PropertyDetails {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined)) as PropertyDetails;
}

/** Анкета акордеоном (ADR 0023): фото й розділи згорнуті, «Заповнено x з n» — лише всередині
 *  розділу. Одна кнопка «Зберегти» на всю анкету з'являється внизу, щойно є зміни; вихід зі
 *  сторінки чи вкладки зберігає незбережене сам. */
export function ProfileSections({
  p,
  onSaved,
  photos,
  onPhotos,
  webApp,
}: {
  p: Property;
  onSaved: (p: Property) => void;
  photos: Photo[] | null;
  onPhotos: (photos: Photo[]) => void;
  webApp: WebApp | null;
}) {
  const [values, setValues] = useState<Values>(() => ({ ...(p.details ?? {}) }));
  const [opened, setOpened] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saved = (p.details ?? {}) as Values;
  const dirty = PROFILE_KEYS.some((key) => !sameValue(values[key], saved[key]));
  const missing = p.completeness?.missing_important ?? [];

  // Автозбереження при виході: останні значення — в ref, бо прибирання ефекту бачить лише перший рендер.
  const latest = useRef({ values, dirty, id: p.id, onSaved });
  latest.current = { values, dirty, id: p.id, onSaved };
  useEffect(
    () => () => {
      const last = latest.current;
      if (last.dirty) api.updateProfile(last.id, bodyOf(last.values)).then(last.onSaved, () => undefined);
    },
    [],
  );

  async function save() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await api.updateProfile(p.id, bodyOf(values));
      onSaved(updated);
      setValues({ ...(updated.details ?? {}) });
      setMessage(t("pf_saved"));
    } catch (e) {
      const { text, section } = saveError(e);
      setError(text);
      // Помилка в полі — відкриваємо той розділ.
      if (section) setOpened(section);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="card">
        <h2>{t("pf_title")}</h2>
        <CompletenessBar p={p} />
        <PublishHint p={p} />
      </section>
      <Fold
        id={`pf:${p.id}:photos`}
        title={t("ph_title")}
        aside={photos !== null && photos.length === 0 ? <Chip tone="warn">{t("ph_none")}</Chip> : undefined}
        className="pf-section"
      >
        <p className="hint small">{t("ph_count", { n: String(photos?.length ?? 0), max: String(PHOTO_MAX) })}</p>
        {photos && <PhotoManager propertyId={p.id} photos={photos} onChange={onPhotos} webApp={webApp} />}
      </Fold>
      {PROFILE_SECTIONS.map((s) => {
        const done = s.fields.filter((f) => answered(values[f.key])).length;
        return (
          <Fold
            key={s.key}
            id={`pf:${p.id}:${s.key}`}
            title={label(`pf_section_${s.key}`)}
            aside={<Ring percent={Math.round((100 * done) / s.fields.length)} size={34} />}
            open={opened === s.key ? true : undefined}
            onToggle={(o) => {
              if (!o && opened === s.key) setOpened(null);
            }}
            className="pf-section"
          >
            <SectionQuestions
              section={s}
              values={values}
              missing={missing}
              onChange={(key, v) => {
                setMessage(null);
                setValues((x) => ({ ...x, [key]: v }));
              }}
            />
          </Fold>
        );
      })}
      {(dirty || error || message) && (
        <div className="sticky-actions">
          {error && <p className="error">{error}</p>}
          {message && !dirty && <p className="ok">{message}</p>}
          {dirty && (
            <button className="button" onClick={save} disabled={busy}>
              {busy ? t("saving") : t("pf_save")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Окремий екран анкети (з оголошення) або одного розділу (з шапки квартири — «Додати фото»). */
export function PropertyProfile({
  id,
  webApp,
  onBack,
  section: only,
}: {
  id: string;
  webApp: WebApp | null;
  onBack: () => void;
  /** Відкрити одразу цей розділ; «Назад» і «Зберегти» повертають туди, звідки прийшли. */
  section?: string;
}) {
  const [prop, setProp] = useState<Property | null>(null);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [values, setValues] = useState<Values>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .property(id)
      .then((p) => {
        setProp(p);
        setValues({ ...(p.details ?? {}) });
      })
      .catch((e: unknown) => setError(errorText(e)));
    api
      .photos(id)
      .then(setPhotos)
      .catch(() => setPhotos([]));
  }, [id]);

  if (!prop) {
    return (
      <Screen onBack={onBack}>
        {error ? <p className="error">{error}</p> : <p className="hint">{t("loading")}</p>}
      </Screen>
    );
  }

  if (only === "photos") {
    return (
      <Screen onBack={onBack} title={t("pf_title")}>
        <h2>{t("ph_title")}</h2>
        {photos && <PhotoManager propertyId={id} photos={photos} onChange={setPhotos} webApp={webApp} />}
      </Screen>
    );
  }

  const section = only ? PROFILE_SECTIONS.find((s) => s.key === only) : undefined;
  if (section) {
    const missing = prop.completeness?.missing_important ?? [];
    const save = async () => {
      setBusy(true);
      setError(null);
      try {
        await api.updateProfile(id, bodyOf(values));
        onBack();
      } catch (e) {
        setError(saveError(e).text);
      } finally {
        setBusy(false);
      }
    };
    return (
      <Screen onBack={onBack} title={t("pf_title")}>
        <h2>{label(`pf_section_${section.key}`)}</h2>
        <section className="card">
          <SectionQuestions
            section={section}
            values={values}
            missing={missing}
            onChange={(key, v) => setValues((x) => ({ ...x, [key]: v }))}
          />
        </section>
        <div className="sticky-actions">
          {error && <p className="error">{error}</p>}
          <button className="button" onClick={save} disabled={busy}>
            {busy ? t("saving") : t("pf_save")}
          </button>
        </div>
      </Screen>
    );
  }

  return (
    <Screen onBack={onBack} title={t("pf_title")}>
      <p className="hint">{formatAddress(prop)}</p>
      <p className="hint small">{t("pf_intro")}</p>
      <ProfileSections p={prop} onSaved={setProp} photos={photos} onPhotos={setPhotos} webApp={webApp} />
    </Screen>
  );
}

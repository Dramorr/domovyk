// Анкета об'єкта й рівень заповненості (FR-PRP-8). Форма будується з profileSpec.ts.
// Розділи — акордеоном (ProfileSections); окремі екрани лишились для анкети з оголошення й фото з шапки.

import { useCallback, useEffect, useRef, useState } from "react";

import { api, type Photo, type Property, type PropertyDetails } from "../api/client";
import { t, type TextKey } from "../i18n";
import { FORM_SECTIONS, PROFILE_KEYS } from "../profileSpec";
import { Icon } from "../icons";
import { PhotoEditButton, PhotoSheet, PhotoSlider } from "./Photos";
import { FlatDetails } from "./Properties";
import { answered, SectionQuestions, type Values } from "./ProfileQuestions";
import type { WebApp } from "../telegram";
import { errorCode, errorField, errorText, Fold, formatAddress, Ring, Screen } from "../ui";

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
  const where = field ? FORM_SECTIONS.find((s) => s.fields.some((f) => f.key === field)) : undefined;
  return { text, section: where?.key };
}

function bodyOf(values: Values): PropertyDetails {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined)) as PropertyDetails;
}

const SAVE_AFTER_MS = 800;

/** Анкета акордеоном (ADR 0023): розділи згорнуті, «Заповнено x з n» — лише всередині розділу.
 *  Кнопки «Зберегти» немає: зміни йдуть на сервер самі за мить після відповіді й при виході. */
export function ProfileSections({ p, onSaved }: { p: Property; onSaved: (p: Property) => void }) {
  const [values, setValues] = useState<Values>(() => ({ ...(p.details ?? {}) }));
  const [opened, setOpened] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);
  const missing = p.completeness?.missing_important ?? [];

  // Порівнюємо з тим, що вже надіслали, а не з відповіддю сервера: він підчищає текст,
  // і курсор у полі не має стрибати.
  const sent = useRef<Values>(values);
  const latest = useRef({ values, onSaved });
  latest.current = { values, onSaved };
  // Запити йдуть по черзі: пізніша відповідь не має затерти новішу анкету.
  const queue = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    const next = latest.current.values;
    if (PROFILE_KEYS.every((key) => sameValue(next[key], sent.current[key]))) return;
    const before = sent.current;
    sent.current = next;
    setStatus("saving");
    queue.current = queue.current.then(async () => {
      try {
        latest.current.onSaved(await api.updateProfile(p.id, bodyOf(next)));
        setError(null);
        setStatus("saved");
      } catch (e) {
        // Не збереглося: наступна зміна (чи вихід) спробує ще раз.
        if (sent.current === next) sent.current = before;
        const { text, section } = saveError(e);
        setStatus("idle");
        setError(text);
        if (section) setOpened(section);
      }
    });
  }, [p.id]);

  useEffect(() => {
    const timer = window.setTimeout(flush, SAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [values, flush]);
  useEffect(() => flush, [flush]);

  return (
    <>
      <section className="card" id="profile">
        <h2>{t("pf_title")}</h2>
        <CompletenessBar p={p} />
        <PublishHint p={p} />
      </section>
      {FORM_SECTIONS.map((s) => {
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
              onChange={(key, v) => setValues((x) => ({ ...x, [key]: v }))}
            />
          </Fold>
        );
      })}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : (
        status !== "idle" && (
          <p className="save-status" role="status">
            {status === "saving" ? t("saving") : t("pf_saved")}
          </p>
        )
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
  const [photoSheet, setPhotoSheet] = useState(false);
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


  const section = only ? FORM_SECTIONS.find((s) => s.key === only) : undefined;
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
            {busy ? t("saving") : t("save")}
          </button>
        </div>
      </Screen>
    );
  }

  return (
    <Screen onBack={onBack} title={t("pf_title")}>
      {photos &&
        (photos.length > 0 ? (
          <div className="page-hero">
            <PhotoSlider photos={photos} source={{ kind: "property", id }} compact />
            <PhotoEditButton count={photos.length} onClick={() => setPhotoSheet(true)} />
          </div>
        ) : (
          <button type="button" className="photo-empty" onClick={() => setPhotoSheet(true)}>
            <Icon name="photo" size={28} />
            <span>{t("prp_card_add_photos")}</span>
          </button>
        ))}
      {photoSheet && photos && (
        <PhotoSheet propertyId={id} photos={photos} onChange={setPhotos} webApp={webApp} onClose={() => setPhotoSheet(false)} />
      )}
      <p className="hint profile-address">{formatAddress(prop)}</p>
      <p className="hint small">{t("pf_intro")}</p>
      <FlatDetails p={prop} onSaved={setProp} />
      <ProfileSections p={prop} onSaved={setProp} />
    </Screen>
  );
}

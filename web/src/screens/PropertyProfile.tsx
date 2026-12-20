// Анкета об'єкта й рівень заповненості (FR-PRP-8). Питання — у profileSpec.ts, відповіді — ProfileQuestions.tsx.

import { useCallback, useEffect, useRef, useState } from "react";

import { api, type Property, type PropertyDetails } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { FORM_SECTIONS, PROFILE_KEYS } from "../profileSpec";
import { answered, AnswerRow, SectionQuestions, summary, type Values } from "./ProfileQuestions";
import { numberOrNull, propertyError } from "./Properties";
import { areaText, errorCode, errorField, errorText, formatAddress, roomsText, Screen, Sheet, SheetHead } from "../ui";

function label(key: string): string {
  return t(key as TextKey);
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

/** Базове про квартиру: живе не в анкеті, а в самому об'єкті, але для людини це та сама анкета. */
function FlatSheet({ p, onSaved, onClose }: { p: Property; onSaved: (p: Property) => void; onClose: () => void }) {
  const [form, setForm] = useState({ entrance: p.entrance ?? "", floor: p.floor?.toString() ?? "", rooms: p.rooms, area: p.area ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(close: () => void) {
    setBusy(true);
    setError(null);
    try {
      onSaved(
        await api.updateProperty(p.id, {
          entrance: form.entrance || null,
          floor: numberOrNull(form.floor),
          rooms: form.rooms,
          area: numberOrNull(form.area),
        }),
      );
      close();
    } catch (e) {
      setError(propertyError(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("pf_flat_sheet")} onClose={onClose} className="pq-sheet">
      {(close) => (
        <>
          <SheetHead title={t("pf_flat_sheet")} onClose={close} />
          <div className="pair">
            <label className="field">
              {t("prp_rooms")}
              <input className="input" type="number" min={0} max={30} value={form.rooms} onChange={(e) => setForm({ ...form, rooms: Number(e.target.value) })} />
            </label>
            <label className="field">
              {t("prp_area")}
              <input className="input" inputMode="decimal" value={form.area} maxLength={7} onChange={(e) => setForm({ ...form, area: e.target.value })} />
            </label>
          </div>
          <div className="pair">
            <label className="field">
              {t("prp_floor")}
              <input className="input" inputMode="numeric" value={form.floor} maxLength={3} onChange={(e) => setForm({ ...form, floor: e.target.value })} />
            </label>
            <label className="field">
              {t("prp_entrance")}
              <input className="input" value={form.entrance} maxLength={10} onChange={(e) => setForm({ ...form, entrance: e.target.value })} />
            </label>
          </div>
          {error && <p className="error">{error}</p>}
          <button type="button" className="button" disabled={busy} onClick={() => void save(close)}>
            {t("pf_done")}
          </button>
        </>
      )}
    </Sheet>
  );
}

/** Анкета (ADR 0036): скільки відповідей, тонка смужка і розділи-акордеон, згорнутий показує підсумок.
 *  Кнопки «Зберегти» немає: зміни йдуть на сервер самі за мить після відповіді й при виході. */
export function PropertyProfile({ id, onBack }: { id: string; onBack: () => void }) {
  const [prop, setProp] = useState<Property | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.property(id).then(setProp).catch((e: unknown) => setError(errorText(e)));
  }, [id]);
  return (
    <Screen onBack={onBack}>
      {prop ? <ProfileForm p={prop} onSaved={setProp} /> : error ? <p className="error">{error}</p> : <div className="skeleton" style={{ height: 200 }} />}
    </Screen>
  );
}

const FIRST = "apartment"; // сюди ж ідуть кімнати, площа, поверх і під'їзд

function ProfileForm({ p, onSaved }: { p: Property; onSaved: (p: Property) => void }) {
  const [values, setValues] = useState<Values>(() => ({ ...(p.details ?? {}) }));
  const [open, setOpen] = useState<string | null>(null);
  const [flat, setFlat] = useState(false);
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
        if (section) setOpen(section);
      }
    });
  }, [p.id]);

  useEffect(() => {
    const timer = window.setTimeout(flush, SAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [values, flush]);
  useEffect(() => flush, [flush]);

  // Кімнати, площа й поверх — теж відповіді анкети: сервер рахує так само. Під'їзд — ні.
  const flatRows = [
    { key: "rooms", label: t("prp_rooms"), text: roomsText(p.rooms), short: roomsText(p.rooms) },
    { key: "area", label: t("pf_fact_area"), text: p.area ? areaText(p.area) : null },
    { key: "floor", label: t("prp_floor"), text: p.floor != null ? String(p.floor) : null, short: p.floor != null ? t("prp_floor_n", { n: String(p.floor) }) : null },
    { key: "entrance", label: t("prp_entrance"), text: p.entrance || null, optional: true },
  ];
  const sections = [...FORM_SECTIONS].sort((a, b) => Number(b.key === FIRST) - Number(a.key === FIRST));
  const counted = sections.map((s) => {
    const base = s.key === FIRST ? flatRows.filter((r) => !r.optional) : [];
    const lack = s.fields.filter((f) => !answered(values[f.key])).length + base.filter((r) => !r.text).length;
    const brief = [...(s.key === FIRST ? flatRows.filter((r) => !r.optional).map((r) => r.short ?? r.text) : []), ...s.fields.map((f) => summary(f, values))];
    return { s, lack, total: s.fields.length + base.length, brief: brief.filter(Boolean).join(", ") };
  });
  const total = counted.reduce((n, x) => n + x.total, 0);
  const done = total - counted.reduce((n, x) => n + x.lack, 0);
  const c = p.completeness;

  return (
    <>
      <p className="page-over">{formatAddress(p)}</p>
      <div className="pf-top">
        <h1 className="page-title">{t("pf_title")}</h1>
        <span>{t("pf_progress", { n: String(done), total: String(total) })}</span>
      </div>
      <div className="pf-bar" aria-hidden="true">
        <span style={{ width: `${(100 * done) / total}%` }} />
      </div>
      {c && !c.publishable && <p className="hint small">{t("pf_publish_min", { min: String(c.publish_min), left: String(c.publish_min - c.percent) })}</p>}
      {counted.map(({ s, lack, brief }) => {
        const isOpen = open === s.key;
        return (
          <section key={s.key} className={`acc${isOpen ? " open" : ""}`}>
            <h2>
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.key)}>
                <span className="acc-body">
                  <span className="acc-title">{label(`pf_section_${s.key}`)}</span>
                  {!isOpen && brief && <span className="acc-brief">{brief}</span>}
                </span>
                {lack > 0 && <span className="acc-lack">{t("pf_lack", { n: String(lack) })}</span>}
                <span className="acc-chevron">
                  <Icon name="chevron" size={18} />
                </span>
              </button>
            </h2>
            {isOpen && (
              <div className="acc-inner">
                <SectionQuestions
                  section={s}
                  values={values}
                  missing={missing}
                  onChange={(key, v) => setValues((x) => ({ ...x, [key]: v }))}
                  before={
                    s.key === FIRST &&
                    flatRows.map((r) => <AnswerRow key={r.key} name={r.label} text={r.text} onClick={() => setFlat(true)} />)
                  }
                />
              </div>
            )}
          </section>
        );
      })}
      {flat && <FlatSheet p={p} onSaved={onSaved} onClose={() => setFlat(false)} />}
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

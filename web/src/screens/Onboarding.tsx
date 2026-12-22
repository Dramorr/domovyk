// Онбординг (BOT_FLOWS §1, FR-USR-1/7): презентація → «Давай знайомитись!» (ім'я, роль, згода) → номер.

import { useEffect, useState } from "react";

import { api, ApiFailure, type Me, type User } from "../api/client";
import { BirthDateInput } from "../birthDate";
import { t, type TextKey } from "../i18n";
import { openLink, requestContact, type WebApp } from "../telegram";
import { Icon, type IconName } from "../icons";
import { MascotArt } from "../mascot";
import { errorText, Mascot, Screen } from "../ui";

const NAME_RE = /^\p{L}[\p{L} '’ʼ-]*$/u;

export function isValidName(raw: string): boolean {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length >= 2 && name.length <= 40 && NAME_RE.test(name);
}

type Role = "tenant" | "landlord";

/** ПІБ для договору: 2–4 слова без ініціалів. Остаточно перевіряє бекенд (domain/names.py). */
function isValidLegalName(raw: string): boolean {
  const words = raw.trim().split(/\s+/);
  return words.length >= 2 && words.length <= 4 && words.every((w) => w.length >= 2 && NAME_RE.test(w));
}

export function ConsentAndName({
  me,
  webApp,
  onRegistered,
}: {
  me: Me;
  webApp: WebApp;
  onRegistered: (user: User) => void;
}) {
  const [step, setStep] = useState<"intro" | "name">("intro");
  const [consent, setConsent] = useState(me.consent);
  const [role, setRole] = useState<Role | null>(null);
  const [name, setName] = useState("");
  const [birth, setBirth] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Людина виправляє поле — стара помилка більше не про нього.
  useEffect(() => setError(null), [name, birth, role]);

  if (step === "intro") return <Intro onStart={() => setStep("name")} />;

  async function submit() {
    const missing = !isValidLegalName(name)
      ? t("prof_bad_legal_name")
      : !birth
        ? t("onb_birth_required")
        : !role
          ? t("onb_role_required")
          : !agreed
            ? t("onb_consent_required")
            : null;
    if (missing || !role) {
      setError(missing);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await api.register({
        legal_name: name,
        terms_version: consent.terms_version,
        privacy_version: consent.privacy_version,
        birth_date: birth,
      });
      // Роль не збереглась — спитаємо ще раз після номера (ModeChoice).
      onRegistered(await api.setMode(role).catch(() => user));
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "consent_outdated") {
        // Правила змінились, поки людина заповнювала: беремо нові версії й просимо згоду ще раз.
        const fresh = await api.me().catch(() => null);
        if (fresh) setConsent(fresh.consent);
        setAgreed(false);
        setError(t("onb_consent_outdated"));
      } else if (e instanceof ApiFailure && e.code === "too_young") {
        setError(t("prof_too_young"));
      } else if (e instanceof ApiFailure && e.code === "invalid_input") {
        setError(e.field === "birth_date" ? t("prof_bad_birth_date") : t("prof_bad_legal_name"));
      } else if (e instanceof ApiFailure && e.code === "already_registered") {
        window.location.reload();
      } else {
        setError(errorText(e));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen onBack={() => setStep("intro")}>
      <h1 className="page-title">{t("onb_name_title")}</h1>
      <label className="field">
        {t("onb_name_label")}
        <input
          className="input"
          value={name}
          maxLength={120}
          autoComplete="name"
          placeholder={t("onb_name_placeholder")}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <p className="hint small">{t("onb_name_hint")}</p>
      <div className="field">
        {t("prof_birth_date")}
        <BirthDateInput value={birth} onChange={setBirth} />
        <p className="hint small">{t("onb_birth_hint")}</p>
      </div>
      <div className="field">
        {t("onb_role_label")}
        <div className="mode-cards role-cards">
          {(["tenant", "landlord"] as const).map((r) => (
            <RoleCard
              key={r}
              role={r}
              title={t(r === "tenant" ? "onb_role_tenant" : "onb_role_landlord")}
              picked={role === r}
              onClick={() => setRole(r)}
            />
          ))}
        </div>
      </div>
      <div className="home-cta with-consent">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="check consent">
          <input id="consent" type="checkbox" checked={agreed} onChange={(e) => {
              setAgreed(e.target.checked);
              setError(null);
            }} />
          <p>
            <label htmlFor="consent">{t("onb_consent_text")}</label>{" "}
            <button type="button" className="inline-link" onClick={() => openLink(webApp, consent.terms_url)}>
              {t("onb_terms")}
            </button>{" "}
            {t("onb_consent_and")}{" "}
            <button type="button" className="inline-link" onClick={() => openLink(webApp, consent.privacy_url)}>
              {t("onb_privacy")}
            </button>
          </p>
        </div>
        <button className="button" onClick={submit} disabled={busy}>
          {busy ? t("saving") : t("onb_name_next")}
        </button>
      </div>
    </Screen>
  );
}

// ---------------------------------------------------------------- знайомство (ONB-0, FR-USR-7)

const SELL: { key: "owners" | "contract" | "after"; icon: IconName }[] = [
  { key: "owners", icon: "shield" },
  { key: "contract", icon: "pen" },
  { key: "after", icon: "bell" },
];

/** Презентація одним екраном: чим Домовик кращий, і одна кнопка. */
function Intro({ onStart }: { onStart: () => void }) {
  return (
    <Screen>
      <div className="intro one">
        <div className="intro-hero">
          <div className="intro-art">
            <MascotArt pose="wave" appear />
          </div>
          <h1>{t("onb_intro_title")}</h1>
          <p>{t("onb_intro_text")}</p>
        </div>
        <ul className="intro-points">
          {SELL.map(({ key, icon }) => (
            <li key={key}>
              <span className="trust-icon">
                <Icon name={icon} size={20} />
              </span>
              <span>
                <b>{t(`onb_sell_${key}` as TextKey)}</b>
                {t(`onb_sell_${key}_sub` as TextKey)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="home-cta">
        <button className="button" onClick={onStart}>
          {t("onb_intro_start")}
        </button>
      </div>
    </Screen>
  );
}

/** Картка «орендую / здаю» для ModeChoice. */
function RoleCard({
  role,
  title,
  picked,
  disabled,
  onClick,
}: {
  role: Role;
  title: string;
  picked: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`choice-big mode-row ${role}${picked ? " picked" : ""}`}
      aria-pressed={picked}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="row-icon">
        <Icon name={role === "tenant" ? "search" : "building"} />
      </span>
      <span className="mode-row-text">
        {title}
        <span className="quick-sub">{t(role === "tenant" ? "mode_tenant_sub" : "mode_landlord_sub")}</span>
      </span>
      <MascotArt className="mode-peek" tone={role} appear={false} />
    </button>
  );
}

// ---------------------------------------------------------------- номер телефону

const POLL_MS = 1500;
const POLL_TRIES = 12;

export function PhoneStep({ webApp, onDone }: { webApp: WebApp; onDone: (user: User) => void }) {
  const [state, setState] = useState<"idle" | "waiting" | "declined" | "timeout" | "error">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);

  async function share() {
    setError(null);
    const shared = await requestContact(webApp);
    if (!shared) {
      setState("declined");
      return;
    }
    // Номер приходить боту повідомленням від Telegram; чекаємо, поки бекенд його збереже.
    setState("waiting");
    for (let i = 0; i < POLL_TRIES; i++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      try {
        const me = await api.me();
        if (me.user?.has_phone) {
          onDone(me.user);
          return;
        }
      } catch (e) {
        setState("error");
        setError(errorText(e));
        return;
      }
    }
    setState("timeout");
  }

  return (
    <Screen>
      <Mascot pose="point" />
      <h1 className="center-text">{t("onb_phone_title")}</h1>
      <p className="center-text">{t("onb_phone_text")}</p>
      {state === "waiting" && <p className="hint">{t("onb_phone_waiting")}</p>}
      {state === "declined" && <p className="error">{t("onb_phone_declined")}</p>}
      {state === "timeout" && <p className="error">{t("onb_phone_timeout")}</p>}
      {error && <p className="error">{error}</p>}
      <p className="hint small center-text">{t("onb_phone_fallback")}</p>
      <div className="home-cta">
        <button className="button" onClick={share} disabled={state === "waiting"}>
          {t("onb_phone_button")}
        </button>
      </div>
    </Screen>
  );
}

// ONB-4 · «Що тебе привело?» (ADR 0006): режим, а не тип акаунта — змінюється будь-коли.
export function ModeChoice({ onDone }: { onDone: (user: User) => void }) {
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<"tenant" | "landlord" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(mode: "tenant" | "landlord") {
    if (busy) return;
    setBusy(true);
    setPicked(mode); // маскот визирає з картки — і лише тоді переходимо
    setError(null);
    try {
      const [user] = await Promise.all([api.setMode(mode), new Promise((r) => window.setTimeout(r, 450))]);
      onDone(user as User);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setPicked(null);
    }
  }

  return (
    <Screen>
      <Mascot size="md" />
      <h1 className="center-text">{t("mode_question")}</h1>
      <p className="hint center-text">{t("mode_question_hint")}</p>
      <div className="mode-cards">
        <RoleCard role="tenant" title={t("mode_tenant_title")} picked={picked === "tenant"} disabled={busy} onClick={() => choose("tenant")} />
        <RoleCard role="landlord" title={t("mode_landlord_title")} picked={picked === "landlord"} disabled={busy} onClick={() => choose("landlord")} />
      </div>
      {error && <p className="error">{error}</p>}
    </Screen>
  );
}

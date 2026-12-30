// Онбординг (BOT_FLOWS §1, FR-USR-1/7/9): презентація → номер і згода → ім'я й пароль → роль і місто.

import { useEffect, useState } from "react";

import { api, type AuthState, type City, startSession, type User } from "../api/client";
import { BirthDateInput } from "../birthDate";
import { t, type TextKey } from "../i18n";
import { openLink, requestContact, type WebApp } from "../telegram";
import { Icon, type IconName } from "../icons";
import { MascotArt } from "../mascot";
import { badNamePart, nameError, NameFields, toNameForm, type NameForm } from "../nameFields";
import { errorCode, errorField, errorText, formatPhone, Mascot, Screen } from "../ui";
import { AuthForm, authError, BrowserEntry, Login, LoginHint, NewPassword, PASSWORD_MIN, PasswordField } from "./Auth";

const NAME_RE = /^\p{L}[\p{L} '’ʼ-]*$/u;

export function isValidName(raw: string): boolean {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length >= 2 && name.length <= 40 && NAME_RE.test(name);
}

type Role = "tenant" | "landlord";
type Draft = NameForm & { birth: string; password: string; role: Role | null; city: string };

/** Ще без сесії: реєстрація, вхід або новий пароль — залежно від того, що знаємо з Telegram. */
export function Guest({
  auth,
  webApp,
  onAuth,
  onEntered,
}: {
  auth: AuthState | null;
  webApp: WebApp;
  onAuth: (auth: AuthState) => void;
  onEntered: () => void;
}) {
  const [view, setView] = useState<"start" | "login" | "password">("start");
  if (!auth) return <BrowserEntry onEntered={onEntered} />;
  if (auth.account === "no_password") return <NewPassword auth={auth} first onEntered={onEntered} />;
  if (auth.account === "password") {
    return view === "password" ? (
      <NewPassword auth={auth} first={false} onBack={() => setView("start")} onEntered={onEntered} />
    ) : (
      <Login phone={auth.phone} onForgot={() => setView("password")} onEntered={onEntered} />
    );
  }
  // Номер щойно підтверджено, а акаунт із ним уже є.
  if (auth.phone_taken) return <Login phone={auth.phone} note={t("login_phone_known")} onEntered={onEntered} />;
  if (view === "login") return <Login onBack={() => setView("start")} onEntered={onEntered} />;
  return <Registration auth={auth} webApp={webApp} onAuth={onAuth} onLogin={() => setView("login")} onEntered={onEntered} />;
}

/** Три кроки: номер і згода → ім'я й пароль → що шукаєш і де (ONB-1…ONB-3). */
function Registration({
  auth,
  webApp,
  onAuth,
  onLogin,
  onEntered,
}: {
  auth: AuthState;
  webApp: WebApp;
  onAuth: (auth: AuthState) => void;
  onLogin: () => void;
  onEntered: () => void;
}) {
  const [step, setStep] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [draft, setDraft] = useState<Draft>({ ...toNameForm(null), birth: "", password: "", role: null, city: "" });
  const [cities, setCities] = useState<City[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .cities()
      .then((all) => {
        const open = all.filter((c) => c.status === "active");
        setCities(open);
        setDraft((d) => ({ ...d, city: d.city || (open[0]?.code ?? "") }));
      })
      .catch(() => undefined);
  }, []);

  const edit = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
  };
  const go = (to: number, problem: string | null = null) => {
    setStep(to);
    setError(problem);
    window.scrollTo(0, 0);
  };

  if (step === 0) return <Intro onStart={() => go(1)} onLogin={onLogin} />;

  const head = (
    <div className="reg-steps" role="img" aria-label={t("reg_step", { n: String(step), of: "3" })}>
      {[1, 2, 3].map((n) => (
        <span key={n} className={n <= step ? "on" : undefined} />
      ))}
    </div>
  );

  if (step === 1) {
    return (
      <Screen onBack={() => go(0)}>
        {head}
        <PhoneConsent auth={auth} webApp={webApp} agreed={agreed} problem={error} onAgree={setAgreed} onAuth={onAuth} onNext={() => go(2)} />
      </Screen>
    );
  }

  if (step === 2) {
    const next = () => {
      const bad = badNamePart(draft);
      if (bad) return setError(nameError(bad));
      if (!draft.birth) return setError(t("onb_birth_required"));
      if (draft.password.length < PASSWORD_MIN) return setError(t("pw_short"));
      go(3);
    };
    return (
      <Screen onBack={() => go(1)}>
        {head}
        <h1 className="page-title">{t("onb_name_title")}</h1>
        <AuthForm busy={false} error={error} button={t("onb_name_next")} onSubmit={next}>
          <NameFields value={draft} onChange={edit} />
          <div className="field">
            {t("prof_birth_date")}
            <BirthDateInput value={draft.birth} onChange={(birth) => edit({ birth })} />
            <p className="hint small">{t("onb_birth_hint")}</p>
          </div>
          <LoginHint phone={auth.phone} />
          <PasswordField fresh label={t("login_password")} value={draft.password} onChange={(password) => edit({ password })} />
          <p className="hint small">{t("pw_rule")}</p>
        </AuthForm>
      </Screen>
    );
  }

  async function finish() {
    if (!draft.role) return setError(t("onb_role_required"));
    setBusy(true);
    setError(null);
    try {
      startSession(
        await api.register({
          last_name: draft.last_name,
          first_name: draft.first_name,
          middle_name: draft.middle_name.trim() || null,
          birth_date: draft.birth,
          password: draft.password,
          mode: draft.role,
          city_code: draft.city,
          terms_version: auth.consent.terms_version,
          privacy_version: auth.consent.privacy_version,
        }),
      );
      onEntered();
    } catch (e) {
      setBusy(false);
      const code = errorCode(e);
      const field = errorField(e) ?? "";
      if (code === "consent_outdated" || code === "phone_required") {
        // Правила змінились або номер застарів, поки людина заповнювала: беремо свіжий стан.
        const fresh = await api.authState().catch(() => null);
        if (fresh) onAuth(fresh);
        setAgreed(false);
        go(1, t(code === "phone_required" ? "onb_phone_again" : "onb_consent_outdated"));
      } else if (code === "already_registered" || field === "phone") {
        const fresh = await api.authState().catch(() => null);
        if (fresh) onAuth(fresh);
      } else if (code === "too_young") go(2, t("prof_too_young"));
      else if (code === "weak_password") go(2, authError(e));
      else if (field === "birth_date") go(2, t("prof_bad_birth_date"));
      else if (nameError(field)) go(2, nameError(field));
      else setError(field === "city_code" ? t("prof_bad_city") : errorText(e));
    }
  }

  return (
    <Screen onBack={() => go(2)}>
      {head}
      <h1 className="page-title">{t("onb_role_label")}</h1>
      <AuthForm busy={busy} error={error} button={t("reg_finish")} onSubmit={() => void finish()}>
        <div className="mode-cards role-cards">
          {(["tenant", "landlord"] as const).map((r) => (
            <RoleCard
              key={r}
              role={r}
              title={t(r === "tenant" ? "onb_role_tenant" : "onb_role_landlord")}
              picked={draft.role === r}
              onClick={() => edit({ role: r })}
            />
          ))}
        </div>
        <label className="setting-row">
          <Icon name="building" size={22} />
          <span className="sec-label">{t("prof_city")}</span>
          <select value={draft.city} onChange={(e) => edit({ city: e.target.value })}>
            {cities.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </AuthForm>
    </Screen>
  );
}

/** Крок 1: номер дає сам Telegram однією кнопкою, код вводити не треба. */
function PhoneConsent({
  auth,
  webApp,
  agreed,
  problem,
  onAgree,
  onAuth,
  onNext,
}: {
  auth: AuthState;
  webApp: WebApp;
  agreed: boolean;
  problem: string | null;
  onAgree: (agreed: boolean) => void;
  onAuth: (auth: AuthState) => void;
  onNext: () => void;
}) {
  const [error, setError] = useState<string | null>(problem);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!agreed) return setError(t("onb_consent_required"));
    if (auth.phone) return onNext();
    setError(null);
    if (!(await requestContact(webApp))) return setError(t("onb_phone_declined"));
    setBusy(true);
    try {
      const fresh = await waitFor(async () => {
        const state = await api.authState();
        return state.phone || state.banned ? state : null;
      });
      if (!fresh) return setError(t("onb_phone_timeout"));
      onAuth(fresh);
      if (fresh.phone && !fresh.phone_taken && !fresh.banned) onNext();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="page-title">{t("onb_phone_title")}</h1>
      <p className="hint">{t("onb_phone_text")}</p>
      {auth.phone && (
        <div className="info-row phone-row">
          <span className="info-label">{t("prof_phone_row")}</span>
          <span className="phone-value">{formatPhone(auth.phone)}</span>
          <span className="phone-ok" title={t("prof_phone_yes")} aria-label={t("prof_phone_yes")}>
            <Icon name="check" size={18} />
          </span>
        </div>
      )}
      {busy && <p className="hint">{t("onb_phone_waiting")}</p>}
      {!auth.phone && <p className="hint small">{t("onb_phone_fallback")}</p>}
      <div className="home-cta with-consent">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="check consent">
          <input
            id="consent"
            type="checkbox"
            checked={agreed}
            onChange={(e) => {
              onAgree(e.target.checked);
              setError(null);
            }}
          />
          <p>
            <label htmlFor="consent">{t("onb_consent_text")}</label>{" "}
            <button type="button" className="inline-link" onClick={() => openLink(webApp, auth.consent.terms_url)}>
              {t("onb_terms")}
            </button>{" "}
            {t("onb_consent_and")}{" "}
            <button type="button" className="inline-link" onClick={() => openLink(webApp, auth.consent.privacy_url)}>
              {t("onb_privacy")}
            </button>
          </p>
        </div>
        <button className="button" onClick={() => void submit()} disabled={busy}>
          {t(auth.phone ? "onb_name_next" : "onb_phone_button")}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- знайомство (ONB-0, FR-USR-7)

const SELL: { key: "owners" | "contract" | "after"; icon: IconName }[] = [
  { key: "owners", icon: "shield" },
  { key: "contract", icon: "pen" },
  { key: "after", icon: "bell" },
];

/** Презентація одним екраном: чим Домовик кращий, і одна кнопка. */
function Intro({ onStart, onLogin }: { onStart: () => void; onLogin: () => void }) {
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
        <button className="link" onClick={onLogin}>
          {t("onb_have_account")}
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

/** Номер приходить боту повідомленням від Telegram; чекаємо, поки бекенд його збереже. */
async function waitFor<T>(check: () => Promise<T | null>): Promise<T | null> {
  for (let i = 0; i < POLL_TRIES; i++) {
    await new Promise((done) => setTimeout(done, POLL_MS));
    const found = await check();
    if (found) return found;
  }
  return null;
}

/** Акаунт без номера (старий): підтвердити треба один раз. */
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
    setState("waiting");
    try {
      const user = await waitFor(async () => {
        const me = await api.me();
        return me.user.has_phone ? me.user : null;
      });
      if (user) return onDone(user);
    } catch (e) {
      setState("error");
      setError(errorText(e));
      return;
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

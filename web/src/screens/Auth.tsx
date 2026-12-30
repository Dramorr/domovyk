// Вхід у Домовик (ADR 0054, FR-USR-9): номер і пароль — однаково в Telegram і в браузері.
// Telegram лишається доказом номера й способом поставити новий пароль, якщо старий забуто.

import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { api, type AuthState, startSession, type User } from "../api/client";
import { BOT_USERNAME } from "../config";
import { t } from "../i18n";
import { Icon } from "../icons";
import { badNamePart, nameError, NameFields, toNameForm, type NameForm } from "../nameFields";
import { errorCode, errorField, errorReason, errorText, Field, formatPhone, Mascot, Screen, Sheet, SheetHead, toast } from "../ui";

export const PASSWORD_MIN = 8; // як password_min_length на бекенді

/** Людською мовою про те, що не так із входом чи паролем. */
export function authError(e: unknown): string {
  const code = errorCode(e);
  if (code === "bad_credentials") return t(errorField(e) === "current" ? "pw_current_wrong" : "login_wrong");
  if (code === "too_many_attempts") return t("login_wait");
  if (code === "weak_password") {
    const reason = errorReason(e);
    return t(reason === "common" ? "pw_common" : reason === "personal" ? "pw_personal" : reason === "long" ? "pw_long" : "pw_short");
  }
  return errorText(e);
}

export function PasswordField({
  label,
  value,
  fresh = false,
  onChange,
}: {
  label: string;
  value: string;
  /** Новий пароль: телефон запропонує згенерувати й зберегти. */
  fresh?: boolean;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="pw">
      <Field label={label}>
        <input
          className="input"
          type={shown ? "text" : "password"}
          value={value}
          maxLength={128}
          autoComplete={fresh ? "new-password" : "current-password"}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
      <button type="button" className="pw-eye" aria-label={t(shown ? "pw_hide" : "pw_show")} aria-pressed={shown} onClick={() => setShown(!shown)}>
        <Icon name={shown ? "eyeOff" : "eye"} size={20} />
      </button>
    </div>
  );
}

/** Невидиме поле з номером: менеджер паролів збереже пароль під ним, а не під ім'ям. */
export function LoginHint({ phone }: { phone?: string | null }) {
  return <input className="visually-hidden" type="tel" name="username" autoComplete="username" value={phone ?? ""} readOnly tabIndex={-1} aria-hidden="true" />;
}

/** Форма з помилкою й кнопкою, закріпленими внизу. Enter у полі — те саме, що кнопка. */
export function AuthForm({ busy, error, button, above, onSubmit, children }: { busy: boolean; error: string | null; button: string; above?: ReactNode; onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!busy) onSubmit();
      }}
    >
      {children}
      <div className="home-cta with-consent">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {above}
        <button className="button" type="submit" disabled={busy}>
          {busy ? t("saving") : button}
        </button>
      </div>
    </form>
  );
}

export function Login({
  phone: known,
  note,
  onBack,
  onForgot,
  onEntered,
}: {
  phone?: string | null;
  /** Чому людина тут, якщо вона йшла реєструватись. */
  note?: string | null;
  onBack?: () => void;
  /** Новий пароль через свій Telegram; без нього — лише підказка, де це зробити. */
  onForgot?: () => void;
  onEntered: () => void;
}) {
  const [phone, setPhone] = useState(known ? formatPhone(known) : "+380 ");
  const [password, setPassword] = useState("");
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (phone.replace(/\D/g, "").length < 10) return setError(t("login_phone_needed"));
    if (!password) return setError(t("login_password_needed"));
    setBusy(true);
    setError(null);
    try {
      startSession(await api.login({ phone, password }));
      onEntered();
    } catch (e) {
      setError(authError(e));
      setBusy(false);
    }
  }

  return (
    <Screen onBack={onBack}>
      <h1 className="page-title">{t("login_title")}</h1>
      {note && <p className="hint">{note}</p>}
      <AuthForm busy={busy} error={error} button={t("login_button")} onSubmit={submit}>
        <Field label={t("login_phone")}>
          <input
            className="input"
            type="tel"
            name="username"
            value={phone}
            maxLength={24}
            autoComplete="username"
            onChange={(e) => {
              setPhone(e.target.value);
              setError(null);
            }}
          />
        </Field>
        <PasswordField
          label={t("login_password")}
          value={password}
          onChange={(v) => {
            setPassword(v);
            setError(null);
          }}
        />
        <button type="button" className="link" onClick={onForgot ?? (() => setForgot(true))}>
          {t("login_forgot")}
        </button>
        {forgot && <p className="hint">{t("login_forgot_where")}</p>}
      </AuthForm>
    </Screen>
  );
}

/** Без Telegram: увійти можна, а зареєструватись — поки лише там, де підтверджують номер. */
export function BrowserEntry({ onEntered }: { onEntered: () => void }) {
  const [login, setLogin] = useState(false);
  if (login) return <Login onBack={() => setLogin(false)} onEntered={onEntered} />;
  return (
    <Screen center>
      <Mascot />
      <h1>{t("browser_title")}</h1>
      <p>{t("browser_text")}</p>
      <div className="home-cta">
        <button className="button" onClick={() => setLogin(true)}>
          {t("login_button")}
        </button>
        {BOT_USERNAME && (
          <a className="button ghost" href={`https://t.me/${BOT_USERNAME}`}>
            {t("browser_register")}
          </a>
        )}
      </div>
    </Screen>
  );
}

/** Новий пароль через свій Telegram: перший для старого акаунта або замість забутого. */
export function NewPassword({ auth, first, onBack, onEntered }: { auth: AuthState; first: boolean; onBack?: () => void; onEntered: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (password.length < PASSWORD_MIN) return setError(t("pw_short"));
    setBusy(true);
    setError(null);
    try {
      startSession(await api.resetPassword({ password }));
      onEntered();
    } catch (e) {
      setError(authError(e));
      setBusy(false);
    }
  }

  return (
    <Screen onBack={onBack}>
      <h1 className="page-title">{t(first ? "pw_first_title" : "pw_new_title")}</h1>
      {first && <p className="hint">{t("pw_first_text")}</p>}
      <AuthForm busy={busy} error={error} button={t("pw_save")} onSubmit={submit}>
        <LoginHint phone={auth.phone} />
        <PasswordField
          fresh
          label={t("pw_new")}
          value={password}
          onChange={(v) => {
            setPassword(v);
            setError(null);
          }}
        />
        <p className="hint small">{t("pw_rule")}</p>
      </AuthForm>
    </Screen>
  );
}

/** Зміна пароля в налаштуваннях. `canReset` — відкрито у своєму Telegram, він і є доказом. */
export function PasswordSheet({ phone, canReset, onClose }: { phone?: string | null; canReset: boolean; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(close: () => void) {
    if (!forgot && !current) return setError(t("pw_current_needed"));
    if (password.length < PASSWORD_MIN) return setError(t("pw_short"));
    setBusy(true);
    setError(null);
    try {
      if (forgot) startSession(await api.resetPassword({ password }));
      else await api.changePassword({ current, password });
      toast(t("pw_changed"));
      close();
    } catch (e) {
      setError(authError(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("pw_change")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("pw_change")} onClose={close} />
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void submit(close);
            }}
          >
            <LoginHint phone={phone} />
            {!forgot && <PasswordField label={t("pw_current")} value={current} onChange={setCurrent} />}
            <PasswordField fresh label={t("pw_new")} value={password} onChange={setPassword} />
            <p className="hint small">{t("pw_rule")}</p>
            {!forgot && canReset && (
              <button type="button" className="link" onClick={() => setForgot(true)}>
                {t("pw_forgot_current")}
              </button>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="button" type="submit" disabled={busy}>
              {busy ? t("saving") : t("pw_save")}
            </button>
          </form>
        </>
      )}
    </Sheet>
  );
}

/** Старий акаунт без прізвища чи імені: договору вони потрібні, тож питаємо один раз на вході. */
export function NameGate({ onDone }: { onDone: (user: User) => void }) {
  const [form, setForm] = useState<NameForm>(toNameForm(null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Одне слово зі старого ПІБ могло лишитись ім'ям — не змушуємо вводити його знову.
    api
      .personal()
      .then((p) => setForm((f) => (f.last_name || f.first_name ? f : toNameForm(p))))
      .catch(() => undefined);
  }, []);

  async function submit() {
    const bad = badNamePart(form);
    if (bad) return setError(nameError(bad));
    setBusy(true);
    setError(null);
    try {
      await api.savePersonal({ ...(await api.personal()), ...form });
      onDone((await api.me()).user);
    } catch (e) {
      setError(nameError(errorField(e) ?? "") ?? errorText(e));
      setBusy(false);
    }
  }

  return (
    <Screen>
      <h1 className="page-title">{t("name_gate_title")}</h1>
      <AuthForm busy={busy} error={error} button={t("onb_name_next")} onSubmit={submit}>
        <NameFields
          value={form}
          onChange={(patch) => {
            setForm((f) => ({ ...f, ...patch }));
            setError(null);
          }}
        />
      </AuthForm>
    </Screen>
  );
}

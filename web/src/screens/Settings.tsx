// SET-1 (BOT_FLOWS §16): як працює застосунок — відображуване ім'я, місто, сповіщення, вхід.
// Хто ти (фото, дані для договору, відгуки, видалення акаунта) — у профілі (Profile.tsx).

import { useEffect, useState } from "react";

import { api, type City, type LeaseSummary, type Personal, type User } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { Rows, SectionRow } from "../sections";
import { Divider, Field, errorField, errorText, Screen, toast } from "../ui";
import { PasswordSheet } from "./Auth";
import { isOpenLease, leaseAddress } from "./Leases";
import { isValidName } from "./Onboarding";

export function Settings({
  user,
  onUserChange,
  onBack,
  onLeaseNotify,
  ownTelegram,
  onLogout,
}: {
  user: User;
  onUserChange: (user: User) => void;
  onBack?: () => void;
  /** Налаштування сповіщень однієї оренди (NTF-LEASE). */
  onLeaseNotify: (leaseId: string) => void;
  /** Відкрито в Telegram, до якого прив'язано цей акаунт: тоді забутий пароль міняємо тут же. */
  ownTelegram: boolean;
  onLogout: () => void;
}) {
  const [name, setName] = useState(user.display_name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [personal, setPersonal] = useState<Personal | null>(null);
  const [cities, setCities] = useState<City[]>([]);
  // Оренди, для яких можна налаштувати сповіщення: лише незавершені.
  const [leases, setLeases] = useState<LeaseSummary[] | null>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .personal()
      .then((p) => {
        setPersonal(p);
        setEmail(p.recovery_email ?? "");
      })
      .catch((e: unknown) => setError(errorText(e)));
    api
      .cities()
      .then(setCities)
      .catch(() => setCities([]));
    api
      .leases()
      .then((all) => setLeases(all.filter((l) => isOpenLease(l.status))))
      .catch(() => setLeases([]));
  }, []);

  /** Зберігається, щойно людина вийшла з поля; порожнє повертає попереднє ім'я. */
  async function saveName() {
    const next = name.trim().replace(/\s+/g, " ");
    setNameError(null);
    if (!next || next === user.display_name) return setName(user.display_name);
    if (!isValidName(next)) return setNameError(t("onb_name_invalid"));
    try {
      const saved = await api.rename(next);
      setName(saved.display_name);
      onUserChange(saved);
      toast(t("prof_saved"));
    } catch (e) {
      setNameError(errorField(e) === "display_name" ? t("onb_name_invalid") : errorText(e));
    }
  }

  /** Зберігається одразу; решту полів запит замінює цілком, тож надсилаємо їх як були. */
  async function saveCity(code: string) {
    if (!personal) return;
    const before = personal;
    setPersonal({ ...before, city_code: code || null });
    setBusy(true);
    setError(null);
    try {
      setPersonal(await api.savePersonal({ ...before, city_code: code || null }));
    } catch (e) {
      setPersonal(before);
      setError(errorField(e) === "city_code" ? t("prof_bad_city") : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Як ім'я: зберігається, щойно вийшли з поля; порожнє — прибирає пошту. */
  async function saveEmail() {
    const next = email.trim();
    setEmailError(null);
    if (!personal || next === (personal.recovery_email ?? "")) return setEmail(next);
    try {
      const saved = await api.savePersonal({ ...personal, recovery_email: next || null });
      setPersonal(saved);
      setEmail(saved.recovery_email ?? "");
      toast(t("prof_saved"));
    } catch (e) {
      setEmailError(errorField(e) === "recovery_email" ? t("set_email_bad") : errorText(e));
    }
  }

  return (
    <Screen onBack={onBack} title={t("set_title")}>
      <Field label={t("prof_name")}>
        <input
          className="input"
          value={name}
          maxLength={40}
          autoComplete="nickname"
          enterKeyHint="done"
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          onBlur={() => void saveName()}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </Field>
      {nameError ? (
        <p className="error" role="alert">
          {nameError}
        </p>
      ) : (
        <p className="hint small">{t("prof_name_hint")}</p>
      )}
      {!personal && !error && <div className="skeleton" />}
      {personal && (
        <label className="setting-row">
          <Icon name="building" size={22} />
          <span className="sec-label">{t("prof_city")}</span>
          <select value={personal.city_code ?? ""} disabled={busy} onChange={(e) => void saveCity(e.target.value)}>
            <option value="">{t("prof_city_none")}</option>
            {cities.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p className="error">{error}</p>}

      <h2 className="section-title">{t("set_login")}</h2>
      {personal && (
        <>
          <Field label={t("set_email")}>
            <input
              className="input"
              type="email"
              value={email}
              maxLength={254}
              autoComplete="email"
              enterKeyHint="done"
              onChange={(e) => {
                setEmail(e.target.value);
                setEmailError(null);
              }}
              onBlur={() => void saveEmail()}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </Field>
          {emailError && (
            <p className="error" role="alert">
              {emailError}
            </p>
          )}
        </>
      )}
      <Rows>
        <SectionRow icon="lock" label={t("pw_change")} onClick={() => setChanging(true)} />
      </Rows>
      {changing && <PasswordSheet phone={personal?.phone} canReset={ownTelegram} onClose={() => setChanging(false)} />}

      <h2 className="section-title">{t("ntf_settings_title")}</h2>
      {leases === null && <div className="skeleton" />}
      {leases && <p className="hint small">{t(leases.length ? "ntf_settings_hint" : "ntf_settings_none")}</p>}
      {!!leases?.length && (
        <Rows>
          {leases.map((l) => (
            <SectionRow
              key={l.id}
              icon="key"
              label={leaseAddress(l)}
              line={{ text: t(`ls_role_${l.my_role}` as TextKey) }}
              onClick={() => onLeaseNotify(l.id)}
            />
          ))}
        </Rows>
      )}

      <div className="screen-end">
        <Divider />
        <button className="link danger" onClick={onLogout}>
          {t("set_logout")}
        </button>
      </div>
    </Screen>
  );
}

// SET-1 (BOT_FLOWS §16): як працює застосунок — відображуване ім'я, місто, сповіщення, вхід і видалення акаунта.
// Хто ти (фото, дані для договору, відгуки) — у профілі (Profile.tsx).

import { useEffect, useState } from "react";

import { api, type City, type LeaseSummary, type Personal, type User } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { Rows, SectionRow } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { Divider, errorCode, errorField, errorText, Screen, toast } from "../ui";
import { isOpenLease, leaseAddress } from "./Leases";
import { isValidName } from "./Onboarding";

export function Settings({
  user,
  onUserChange,
  webApp,
  onBack,
  onDeleted,
  onLeaseNotify,
}: {
  user: User;
  onUserChange: (user: User) => void;
  webApp: WebApp;
  onBack?: () => void;
  onDeleted: () => void;
  /** Налаштування сповіщень однієї оренди (NTF-LEASE). */
  onLeaseNotify: (leaseId: string) => void;
}) {
  const [name, setName] = useState(user.display_name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [personal, setPersonal] = useState<Personal | null>(null);
  const [cities, setCities] = useState<City[]>([]);
  // Оренди, для яких можна налаштувати сповіщення: лише незавершені.
  const [leases, setLeases] = useState<LeaseSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .personal()
      .then(setPersonal)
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
      setPersonal(await api.savePersonal({ legal_name: before.legal_name, birth_date: before.birth_date, city_code: code || null }));
    } catch (e) {
      setPersonal(before);
      setError(errorField(e) === "city_code" ? t("prof_bad_city") : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    if (!(await confirm(webApp, t("prof_delete_confirm")))) return;
    setBusy(true);
    try {
      await api.deleteAccount();
      onDeleted();
    } catch (e) {
      setError(errorCode(e) === "has_open_lease" ? t("prof_delete_has_lease") : errorText(e));
      setBusy(false);
    }
  }

  return (
    <Screen onBack={onBack} title={t("set_title")}>
      <label className="field">
        {t("prof_name")}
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
      </label>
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
      <div className="setting-row">
        <Icon name="send" size={22} />
        <span className="sec-label">{t("set_login")}</span>
        <span className="setting-value">Telegram</span>
      </div>
      {error && <p className="error">{error}</p>}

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

      <Divider />
      <button className="link danger" onClick={deleteAccount} disabled={busy}>
        {t("prof_delete")}
      </button>
    </Screen>
  );
}

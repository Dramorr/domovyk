// Онбординг (BOT_FLOWS §1, FR-USR-1/7): знайомство (слайди, згода на останньому) → ім'я → номер.

import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";

import { api, ApiFailure, type Me, type User } from "../api/client";
import { BirthDateInput } from "../birthDate";
import { t, type TextKey } from "../i18n";
import { openLink, requestContact, type WebApp } from "../telegram";
import { Icon, type IconName } from "../icons";
import { MascotArt } from "../mascot";
import { errorText, Mascot, Screen, type Pose } from "../ui";

const NAME_RE = /^\p{L}[\p{L} '’ʼ-]*$/u;

export function isValidName(raw: string): boolean {
  const name = raw.trim().replace(/\s+/g, " ");
  return name.length >= 2 && name.length <= 40 && NAME_RE.test(name);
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
  const [introAt, setIntroAt] = useState(0);
  const [role, setRole] = useState<Role | null>(null);
  const [name, setName] = useState(me.telegram.first_name);
  const [birth, setBirth] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (step === "intro") {
    return (
      <Intro
        startAt={introAt}
        role={role}
        onRole={setRole}
        error={error}
        onTerms={() => openLink(webApp, me.consent.terms_url)}
        onPrivacy={() => openLink(webApp, me.consent.privacy_url)}
        onAccept={() => {
          setError(null);
          setStep("name");
        }}
      />
    );
  }

  async function submit() {
    if (!isValidName(name)) {
      setError(t("onb_name_invalid"));
      return;
    }
    if (!birth) {
      setError(t("onb_birth_required"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await api.register({
        display_name: name,
        terms_version: me.consent.terms_version,
        privacy_version: me.consent.privacy_version,
        birth_date: birth,
      });
      // Роль обрано на слайдері. Не збереглась — спитаємо ще раз після номера (ModeChoice).
      onRegistered(role ? await api.setMode(role).catch(() => user) : user);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "consent_outdated") {
        setIntroAt(Infinity);
        setStep("intro");
        setError(t("onb_consent_outdated"));
      } else if (e instanceof ApiFailure && e.code === "too_young") {
        setError(t("prof_too_young"));
      } else if (e instanceof ApiFailure && e.code === "invalid_input") {
        setError(e.field === "birth_date" ? t("prof_bad_birth_date") : t("onb_name_invalid"));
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
    <Screen
      onBack={() => {
        setIntroAt(Infinity);
        setStep("intro");
      }}
    >
      <h1 className="center-text">{t("onb_name_title")}</h1>
      <p className="hint center-text">{t("onb_name_text")}</p>
      <label className="field">
        {t("onb_name_label")}
        <input
          className="input"
          value={name}
          maxLength={40}
          placeholder={t("onb_name_placeholder")}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>
      <div className="field">
        {t("prof_birth_date")}
        <BirthDateInput value={birth} onChange={setBirth} />
      </div>
      <p className="hint small">{t("onb_birth_hint")}</p>
      {error && <p className="error">{error}</p>}
      <button className="button" onClick={submit} disabled={busy}>
        {busy ? t("saving") : t("onb_name_next")}
      </button>
    </Screen>
  );
}

// ---------------------------------------------------------------- знайомство (ONB-0, FR-USR-7)

type Role = "tenant" | "landlord";
type SlideKey = "welcome" | "how" | "contract" | "next" | "t_search" | "t_apply" | "l_add" | "l_pick";

/** Спільні слайди → вибір «орендую / здаю» → слайди ролі → згода.
 *  Тексти — у uk.json (`onb_intro_<key>_title/_text`). */
const COMMON: SlideKey[] = ["welcome", "how", "contract", "next"];
const BY_ROLE: Record<Role, SlideKey[]> = { tenant: ["t_search", "t_apply"], landlord: ["l_add", "l_pick"] };
const ROLE_AT = COMMON.length;

const ART: Record<Exclude<SlideKey, "next">, { pose: Pose; icon?: IconName }> = {
  welcome: { pose: "wave" },
  how: { pose: "lantern", icon: "shield" },
  contract: { pose: "contract", icon: "pen" },
  t_search: { pose: "search", icon: "bell" },
  t_apply: { pose: "celebrate", icon: "key" },
  l_add: { pose: "point", icon: "building" },
  l_pick: { pose: "tea", icon: "users" },
};

/** Коло оренди від пошуку до виїзду — по черзі підсвічуємо етапи. */
const CYCLE: IconName[] = ["search", "home", "pen", "meter", "chat", "key"];

const SWIPE_PX = 48;

/** Неактивні слайди недоступні з клавіатури. Типи React 18 ще не знають `inert`. */
function inert(on: boolean): object {
  return on ? { inert: "" } : {};
}

/** Маскот слайда. Коли слайд стає видимим, Домовик проявляється заново (key). */
function SlideArt({ icon, pose = "wave", active }: { icon?: IconName; pose?: Pose; active: boolean }) {
  return (
    <div className="intro-art">
      <MascotArt key={active ? "on" : "off"} pose={pose} appear={active} />
      {icon && (
        <span className="intro-badge">
          <Icon name={icon} size={26} />
        </span>
      )}
    </div>
  );
}

function CycleArt({ active }: { active: boolean }) {
  return (
    <div className="cycle-art" aria-hidden="true">
      <span className="cycle-ring" />
      <MascotArt key={active ? "on" : "off"} className="cycle-mascot" appear={active} />
      {CYCLE.map((icon, i) => {
        const angle = ((i * 360) / CYCLE.length - 90) * (Math.PI / 180);
        return (
          <span
            key={icon}
            className="cycle-node"
            style={{
              left: `calc(50% + ${Math.cos(angle) * 42}%)`,
              top: `calc(50% + ${Math.sin(angle) * 42}%)`,
              animationDelay: `${i * 0.8}s`,
            }}
          >
            <Icon name={icon} size={20} />
          </span>
        );
      })}
    </div>
  );
}

function SlideBody({ slide, active }: { slide: SlideKey; active: boolean }) {
  return (
    <>
      {slide === "next" ? <CycleArt active={active} /> : <SlideArt {...ART[slide]} active={active} />}
      <h1>{t(`onb_intro_${slide}_title` as TextKey)}</h1>
      <p>{t(`onb_intro_${slide}_text` as TextKey)}</p>
    </>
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

/** Слайди перед реєстрацією; без вибраної ролі далі вибору не пускаємо. Останній — згода. */
export function Intro({
  startAt = 0,
  role,
  onRole,
  error,
  onTerms,
  onPrivacy,
  onAccept,
}: {
  startAt?: number;
  role: Role | null;
  onRole: (role: Role) => void;
  error: string | null;
  onTerms: () => void;
  onPrivacy: () => void;
  onAccept: () => void;
}) {
  const roleSlides = role ? BY_ROLE[role] : [];
  const last = role ? ROLE_AT + roleSlides.length + 1 : ROLE_AT; // згода, а до вибору — сам вибір
  const [at, setAt] = useState(Math.min(startAt, last));
  const touchX = useRef<number | null>(null);
  const go = (i: number) => setAt(Math.max(0, Math.min(last, i)));

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight") setAt((i) => Math.min(last, i + 1));
      if (e.key === "ArrowLeft") setAt((i) => Math.max(0, i - 1));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last]);

  function onTouchStart(e: TouchEvent) {
    touchX.current = e.touches[0]?.clientX ?? null;
  }

  function onTouchEnd(e: TouchEvent) {
    const from = touchX.current;
    const to = e.changedTouches[0]?.clientX;
    touchX.current = null;
    if (from === null || to === undefined || Math.abs(to - from) < SWIPE_PX) return;
    go(to < from ? at + 1 : at - 1);
  }

  const dots = [...COMMON, "role", ...(role ? [...roleSlides, "final"] : [])];

  function pick(next: Role) {
    onRole(next);
    setAt(ROLE_AT + 1);
  }

  const slideAt = (key: string, i: number, body: ReactNode) => (
    <section
      key={key}
      className="intro-slide"
      aria-roledescription={t("onb_intro_slide")}
      aria-hidden={i !== at}
      {...inert(i !== at)}
    >
      {body}
    </section>
  );

  return (
    <Screen>
      <div className="intro" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <div className="intro-top">
          {at < last && at !== ROLE_AT && (
            <button className="link" onClick={() => go(role ? last : ROLE_AT)}>
              {t("onb_intro_skip")}
            </button>
          )}
        </div>

        <div className="intro-viewport" aria-roledescription={t("onb_intro_carousel")}>
          <div className="intro-track" style={{ transform: `translateX(-${at * 100}%)` }}>
            {COMMON.map((key, i) => slideAt(key, i, <SlideBody slide={key} active={i === at} />))}
            {slideAt(
              "role",
              ROLE_AT,
              <>
                <SlideArt pose="point" active={at === ROLE_AT} />
                <h1>{t("onb_intro_role_title")}</h1>
                <p>{t("onb_intro_role_text")}</p>
              </>,
            )}
            {roleSlides.map((key, n) =>
              slideAt(key, ROLE_AT + 1 + n, <SlideBody slide={key} active={at === ROLE_AT + 1 + n} />),
            )}
            {role &&
              slideAt(
                "final",
                last,
                <>
                  <SlideArt pose="contract" active={at === last} />
                  <h1>{t("onb_intro_final_title")}</h1>
                  <p>
                    <span className="badge">{t("onb_intro_beta")}</span> {t("onb_beta_note")}
                  </p>
                  <p>{t("onb_consent_text")}</p>
                  <p className="links">
                    <button className="link" onClick={onTerms}>
                      {t("onb_terms")}
                    </button>
                    {" · "}
                    <button className="link" onClick={onPrivacy}>
                      {t("onb_privacy")}
                    </button>
                  </p>
                </>,
              )}
          </div>
        </div>

        <div className="intro-bottom">
          <div className="intro-dots">
            {dots.map((key, i) => (
              <button
                key={key}
                className={`intro-dot${i === at ? " active" : ""}`}
                aria-current={i === at ? "step" : undefined}
                aria-label={t("onb_intro_goto", { n: String(i + 1) })}
                onClick={() => go(i)}
              />
            ))}
          </div>
          {error && <p className="error">{error}</p>}
          {/* На виборі ролі «Далі» немає: сама відповідь веде вперед. */}
          {at === ROLE_AT ? (
            <div className="pair">
              <button className="button role-tenant" onClick={() => pick("tenant")}>
                <Icon name="search" size={20} />
                {t("onb_intro_tenant_role")}
              </button>
              <button className="button role-landlord" onClick={() => pick("landlord")}>
                <Icon name="building" size={20} />
                {t("onb_intro_landlord_role")}
              </button>
            </div>
          ) : at < last ? (
            <button className="button" onClick={() => go(at + 1)}>
              {t("onb_intro_next")} <Icon name="chevron" size={20} />
            </button>
          ) : (
            <button className="button" onClick={onAccept}>
              {t("onb_accept")}
            </button>
          )}
        </div>
      </div>
    </Screen>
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
      <button className="button" onClick={share} disabled={state === "waiting"}>
        {t("onb_phone_button")}
      </button>
      <p className="hint small">{t("onb_phone_fallback")}</p>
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

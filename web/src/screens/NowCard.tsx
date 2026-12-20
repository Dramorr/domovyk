// «Зараз» (ADR 0023): одна наступна дія, яку рахує бекенд (domain/overview.py).
// Зазвичай її каже Домовик у кутку (useNowHelper, web/src/helper.tsx); картка на сторінці —
// лише для критичного (прострочення), там маскота немає.
// Кнопка — лише коли дія в іншому місці; якщо вона прямо нижче на «Огляді», кнопки немає.

import type { NowOut } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { MascotArt } from "../mascot";
import { useHelper } from "../helper";
import { formatDate, type Pose } from "../ui";

export type NowTarget = NowOut["target"];

/** Критичне не ховаємо в Домовика: воно лишається карткою на сторінці, без маскота. */
export const isCriticalNow = (now: NowOut) => now.code === "rent_overdue" || now.code === "listing_blocked";

function nowText(now: NowOut): string {
  const date = now.on ? formatDate(now.on) : "";
  // Без дати — коротший варіант тексту (напр. «Усе гаразд.» без «наступна оплата …»).
  const key = (now.on || now.code !== "all_good" ? `now_${now.code}` : "now_all_good_plain") as TextKey;
  return t(key, { count: String(now.count ?? 0), date });
}

/** Крок «Зараз» — у Домовика в кутку. `scope` відрізняє квартири й оренди між собою. */
export function useNowHelper(now: NowOut | null | undefined, scope: string, onTarget: (target: NowTarget) => void): void {
  const shown = now && !isCriticalNow(now) ? now : null;
  useHelper(
    shown && {
      key: `${scope}:${shown.code}:${shown.count ?? ""}`,
      text: nowText(shown),
      tone: shown.tone,
      button:
        shown.target !== "none" && shown.target !== "overview"
          ? { label: t("helper_btn"), onClick: () => onTarget(shown.target) }
          : undefined,
    },
  );
}

/** Маскот у картці «Зараз»: спокійний з чаєм, коли все гаразд чи чекаємо іншу сторону,
 *  з договором — на кроках договору. На тривожних кодах (прострочення тощо) — без маскота. */
function nowPose(code: string): Pose | null {
  if (code === "all_good" || code.startsWith("wait_")) return "tea";
  if (code.startsWith("contract_") || ["sign_contract", "confirm_external", "agree_terms", "tenant_agree", "review_proposal"].includes(code)) return "contract";
  return null;
}

export function NowCard({ now, onTarget }: { now: NowOut; onTarget: (target: NowTarget) => void }) {
  const text = nowText(now);
  const button = now.target !== "none" && now.target !== "overview";
  const pose = nowPose(now.code);
  return (
    <section className={`card now-card tone-${now.tone}${pose ? " with-mascot" : ""}`}>
      {pose && <MascotArt className="now-mascot" pose={pose} />}
      <span className="now-label">{t("now_label")}</span>
      <p className="now-text">{text}</p>
      {button && (
        <button className={now.tone === "action" ? "button" : "button secondary"} onClick={() => onTarget(now.target)}>
          {t(`now_btn_${now.target}` as TextKey)}
          <Icon name="chevron" size={18} />
        </button>
      )}
    </section>
  );
}

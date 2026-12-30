// Стан заявки словом: для списків, стопок і «Всіх заявок».

import type { Application } from "../api/client";
import { t, type TextKey } from "../i18n";
import type { Line, Tone } from "../sections";
import { formatSlot } from "./ShowingDays";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

const TONE: Record<Application["status"], Tone> = {
  pending: "action",
  approved: "good",
  declined: "quiet",
  withdrawn: "quiet",
  expired: "quiet",
  showing_scheduled: "good",
  showing_done: "good",
  no_show: "quiet",
  lease_created: "good",
};

/** Ще в роботі: відмови, відкликані й прострочені сюди не входять. */
export const LIVE_APPLICATIONS = new Set<Application["status"]>(["pending", "approved", "showing_scheduled", "showing_done"]);

/** Розділ «Моїх заявок»; він же — колір бульбашки: хід орендаря, погоджено, чекаємо відповіді. */
export type ApplicationGroup = "action" | "good" | "wait" | "closed";

export const GROUP_TITLE: Record<ApplicationGroup, TextKey> = {
  action: "ap_group_action",
  good: "ap_status_approved",
  wait: "ap_status_pending",
  closed: "ap_group_closed",
};

/** Непрочитане повідомлення — теж хід орендаря. Запропонував зміни — чекає відповіді, хоч саму
 *  заявку вже схвалено. Підписана оренда — вже не заявка. */
function groupOf(item: Application): ApplicationGroup {
  if (!LIVE_APPLICATIONS.has(item.status) && !(item.status === "lease_created" && item.signing)) return "closed";
  if (item.unread > 0 || applicationState(item).tone === "action") return "action";
  return item.status === "pending" || item.deal_turn === "landlord" ? "wait" : "good";
}

export function groupApplications(items: Application[]): Record<ApplicationGroup, Application[]> {
  const groups: Record<ApplicationGroup, Application[]> = { action: [], good: [], wait: [], closed: [] };
  for (const item of items) groups[groupOf(item)].push(item);
  return groups;
}

/** Чий хід в умовах: діяти треба лише тому, чия черга. */
const DEAL_STATE: Record<NonNullable<Application["deal_turn"]>, Record<"tenant" | "landlord", { text: TextKey; mine: boolean }>> = {
  setup: { landlord: { text: "ap_set_terms", mine: true }, tenant: { text: "ap_wait_landlord", mine: false } },
  tenant: { landlord: { text: "ss_wait_tenant", mine: false }, tenant: { text: "ss_agree", mine: true } },
  landlord: { landlord: { text: "ls_proposal_title", mine: true }, tenant: { text: "ss_wait_reply", mine: false } },
  agreed: { landlord: { text: "ss_sign", mine: true }, tenant: { text: "ap_wait_landlord", mine: false } },
};

/** Стан заявки словом. Поки власник не відкрив: орендарю — «Не переглянуто», власнику — «Нова». */
export function applicationState(item: Pick<Application, "status" | "signing" | "viewed" | "my_role" | "proposed_at" | "deal_turn">): Line {
  const tenant = item.my_role === "tenant";
  if (item.proposed_at && !tenant) return { text: k("ap_proposes", { when: formatSlot(item.proposed_at) }), tone: "action" };
  if (item.status === "pending") {
    const key = item.viewed ? "ap_status_pending" : tenant ? "ap_status_unseen" : "ap_status_new";
    return { text: k(key), tone: tenant ? "quiet" : "action" };
  }
  if (item.deal_turn) {
    const state = DEAL_STATE[item.deal_turn][tenant ? "tenant" : "landlord"];
    return { text: t(state.text), tone: state.mine ? "action" : "quiet" };
  }
  if (item.status === "lease_created" && !item.signing) return { text: t("dp_signed"), tone: "quiet" };
  if (item.status === "withdrawn" && !tenant) return { text: t("ap_status_withdrawn_landlord"), tone: "quiet" };
  return { text: k(`ap_status_${item.status}`), tone: TONE[item.status] };
}

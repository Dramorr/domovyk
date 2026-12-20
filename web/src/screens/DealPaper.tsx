// Договір аркушем (ADR 0036): головне на сторінці оформлення оренди. На папері — ключові умови
// й два місця для сторін: спершу погодження, потім підписи. Тап відкриває сам договір (PDF),
// «Умови оренди» розкриваються тут же, «Змінити умови» — поруч із договором.

import { useState } from "react";

import type { ContractState, Lease } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { money } from "../sections";
import { formatDate } from "../ui";
import { termsLines } from "./Leases";

type SlotState = "empty" | "mine" | "agreed" | "proposed" | "signed" | "review" | "rejected";
type Slot = { role: "landlord" | "tenant"; name: string; state: SlotState; text: string };

const SIGNATURE: Record<"none" | "accepted" | "review" | "rejected", SlotState> = {
  none: "empty",
  accepted: "signed",
  review: "review",
  rejected: "rejected",
};

/** Розчерк — умовний малюнок, не справжній підпис. */
const SCRIBBLE = {
  landlord: "M4 24c6-14 12-20 15-17s-7 18-3 19 9-13 13-13-2 11 2 11 6-10 10-10 0 9 4 9 8-8 13-9 14-1 30-5",
  tenant: "M6 12c8-8 18-8 17-1S9 25 12 27s14-16 19-16-5 13 0 13 7-12 11-12-1 10 4 10 8-7 12-7 12 3 29-3",
};

function slots(l: Lease, contract: ContractState | null): Slot[] {
  const name = (role: "landlord" | "tenant") => {
    const member = l.members.find((m) => m.role === (role === "tenant" ? "responsible" : "landlord"));
    const mine = l.my_role === (role === "tenant" ? "responsible" : "landlord");
    return mine ? t("dp_you") : (member?.display_name ?? "—");
  };
  const roles = ["landlord", "tenant"] as const;
  if (l.status === "awaiting_signatures") {
    // Договір, підписаний поза Домовиком, підтверджують цілком — місць для підписів немає.
    if (!contract || contract.contract?.source === "uploaded_external") return [];
    return roles.map((role) => {
      const sig = contract.parties.find((p) => p.role === role)?.signature?.state;
      const state = (sig ?? "none") as keyof typeof SIGNATURE;
      return { role, name: name(role), state: SIGNATURE[state] ?? "empty", text: t(`ct_sig_${state}` as TextKey) };
    });
  }
  return roles.map((role) => {
    const value = l.agreement[role];
    const me = l.my_role === (role === "tenant" ? "responsible" : "landlord");
    const proposedHere = !!l.proposal && (l.proposal.by === "landlord") === (role === "landlord");
    if (proposedHere) return { role, name: name(role), state: "proposed", text: t("dp_proposed") };
    if (value === "agreed" && !l.proposal) return { role, name: name(role), state: "agreed", text: t("dp_agreed") };
    return { role, name: name(role), state: me ? "mine" : "empty", text: t(me ? "dp_mine" : "dp_waiting") };
  });
}

/** Умова на папері; запропоновано іншу — стара закреслена, нова поруч. */
function Value({ now, next }: { now: string; next?: string }) {
  if (next === undefined || next === now) return <>{now}</>;
  return (
    <>
      <s>{now}</s> <ins>{next}</ins>
    </>
  );
}

export function DealPaper({
  l,
  contract,
  pay,
  onOpen,
  onEdit,
  onInviteCo,
}: {
  l: Lease;
  contract: ContractState | null;
  /** Куди платити, словами. */
  pay: string;
  /** Немає — договору ще немає з ким показувати (орендаря чекаємо). */
  onOpen?: () => void;
  /** Змінити чи запропонувати зміни — лише тому, хто зараз може. */
  onEdit?: () => void;
  onInviteCo?: () => void;
}) {
  const p = l.proposal;
  const now = termsLines(l.terms);
  const next = p ? termsLines(p.terms) : now;
  const changed = now.some((line, i) => line !== next[i]);
  // Змінили самі умови — розгортаємо одразу, щоб не довелось шукати.
  const [open, setOpen] = useState(changed);
  const coTenants = l.members.filter((m) => m.role === "co_tenant").map((m) => m.display_name);
  const period = (from: string, to: string) => t("ls_period", { from: formatDate(from), to: formatDate(to) });
  const deposit = (n: number | null | undefined) => (n ? money(n) : t("dp_no_deposit"));
  const sides = slots(l, contract);
  return (
    <section className="deal-desk">
      {/* Тап по аркушу — зручність; з клавіатури те саме робить кнопка внизу. */}
      <div className={`deal-paper${onOpen ? " tappable" : ""}`} onClick={onOpen}>
        <span className="deal-title">{t("dp_title")}</span>
        <span className="deal-price">
          <Value now={money(l.rent_amount)} next={p ? money(p.rent_amount) : undefined} /> <small>{t("dp_per_month")}</small>
        </span>
        <span className="deal-facts">
          <span>{t("lf_period")}</span>
          <b>
            <Value now={period(l.start_date, l.end_date)} next={p ? period(p.start_date, p.end_date) : undefined} />
          </b>
          <span>{t("lf_due")}</span>
          <b>
            <Value
              now={t("lf_due_value", { day: String(l.rent_due_day) })}
              next={p ? t("lf_due_value", { day: String(p.rent_due_day) }) : undefined}
            />
          </b>
          <span>{t("lf_deposit")}</span>
          <b>
            <Value now={deposit(l.deposit_amount)} next={p ? deposit(p.deposit_amount) : undefined} />
          </b>
        </span>
        <div className="deal-terms" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="deal-terms-head" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t("dp_terms")}
            <Icon name="chevron" size={18} />
          </button>
          {open && (
            <>
              <ul>
                {now.map((line, i) => (
                  <li key={line}>
                    <Value now={line} next={next[i]} />
                  </li>
                ))}
                <li>{t("dp_pay", { how: pay })}</li>
                {coTenants.length > 0 && <li>{t("dp_co", { names: coTenants.join(", ") })}</li>}
                {l.pending_invites.map((i) => (
                  <li key={i.role}>{t("ls_pending_invite", { role: t(`ls_member_${i.role}` as TextKey), date: formatDate(i.expires_at) })}</li>
                ))}
              </ul>
              {onInviteCo && (
                <button type="button" className="link with-icon" onClick={onInviteCo}>
                  <Icon name="plus" size={18} />
                  {t("ls_invite_co")}
                </button>
              )}
            </>
          )}
        </div>
        {sides.length > 0 && (
          <span className="deal-sides">
            {sides.map((s) => (
              <span key={s.role} className={`deal-side ${s.state}`}>
                <span className="deal-role">{t(s.role === "landlord" ? "dp_landlord" : "dp_tenant")}</span>
                <span className="deal-mark" aria-hidden>
                  {s.state === "agreed" && <Icon name="check" size={26} />}
                  {s.state === "mine" && <Icon name="pen" size={22} />}
                  {s.state === "proposed" && <Icon name="swap" size={22} />}
                  {(s.state === "signed" || s.state === "review") && (
                    <svg viewBox="0 0 96 32">
                      <path d={SCRIBBLE[s.role]} />
                    </svg>
                  )}
                </span>
                <b>{s.name}</b>
                <span className="deal-state">{s.text}</span>
              </span>
            ))}
          </span>
        )}
        {(onOpen || onEdit) && (
          <div className="deal-actions" onClick={(e) => e.stopPropagation()}>
            {onOpen && (
              <button type="button" onClick={onOpen}>
                <Icon name={p ? "swap" : "doc"} size={20} />
                {t(p ? "ls_proposal_view" : "dp_open")}
              </button>
            )}
            {onEdit && (
              <button type="button" onClick={onEdit}>
                <Icon name="edit" size={20} />
                {t("ls_edit")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

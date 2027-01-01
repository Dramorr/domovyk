// Договір підписано обома: Домовик вітає кожну сторону один раз, на якому б екрані вона не була.

import { useContext, useEffect, useState } from "react";

import { api, type LeaseSummary } from "../api/client";
import { t } from "../i18n";
import { LiveContext } from "../live";
import { isFresh, markSeen } from "../sections";
import { Mascot, type Mode, Sheet } from "../ui";
import { isJustSigned } from "./Contract";

const seenKey = (userId: string, leaseId: string) => `signed:${userId}:${leaseId}`;

export function LeaseSigned({ userId, mode }: { userId: string; mode: Mode }) {
  const tick = useContext(LiveContext);
  const [lease, setLease] = useState<LeaseSummary | null>(null);
  const shown = lease !== null;

  useEffect(() => {
    if (shown) return;
    let alive = true;
    const look = async () => {
      // Оренди іншого режиму привітаємо, коли людина в нього перейде.
      const mine = (await api.leases()).filter(
        (l) => l.status === "active" && (l.my_role === "landlord") === (mode === "landlord") && isFresh(seenKey(userId, l.id), "1"),
      );
      for (const l of mine) {
        const signedAt = (await api.leaseOverview(l.id)).life?.contract_signed_at;
        if (!alive) return;
        if (signedAt && isJustSigned(signedAt)) return setLease(l);
        // Давно підписана оренда: більше про неї не питаємо.
        if (signedAt) markSeen(seenKey(userId, l.id), "1");
      }
    };
    // Немає мережі — спробуємо з наступним оновленням.
    look().catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [tick, mode, userId, shown]);

  if (!lease) return null;
  const landlord = lease.my_role === "landlord";
  const title = landlord ? t("signed_title_landlord") : t("signed_title_tenant");
  return (
    <Sheet
      label={title}
      onClose={() => {
        markSeen(seenKey(userId, lease.id), "1");
        setLease(null);
      }}
    >
      {(close) => (
        <div className="mascot-note">
          <Mascot pose="celebrate" size="md" />
          <h2>{title}</h2>
          {!landlord && <p>{t("signed_text_tenant")}</p>}
          <button type="button" className="button" onClick={close}>
            {t("signed_ok")}
          </button>
        </div>
      )}
    </Sheet>
  );
}

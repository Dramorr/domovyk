import { useEffect, useState } from "react";

import { api, type TenantCard } from "../api/client";
import { t, tn } from "../i18n";
import { Icon } from "../icons";
import { Avatar, errorText, formatDate, formatPhone, Sheet, SheetHead } from "../ui";

/** Хто орендує: коротко, без окремої сторінки. Номер сервер віддає лише в чинній оренді. */
export function TenantSheet({ leaseId, onClose }: { leaseId: string; onClose: () => void }) {
  const [who, setWho] = useState<TenantCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.leaseTenant(leaseId).then(setWho).catch((e: unknown) => setError(errorText(e)));
  }, [leaseId]);
  return (
    <Sheet label={t("person_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("person_title")} onClose={close} />
          {who ? (
            <>
              <div className="tenant-who">
                <Avatar userId={who.user_id} version={who.avatar_version} name={who.display_name} size={64} />
                <div>
                  <p className="person-name">{who.display_name}</p>
                  {who.age != null && <p>{tn("person_age", who.age)}</p>}
                  <p>{t("person_since", { date: formatDate(who.member_since) })}</p>
                </div>
              </div>
              {who.phone && (
                <a className="button" href={`tel:${who.phone}`}>
                  <Icon name="phone" size={20} />
                  {t("person_call", { phone: formatPhone(who.phone) })}
                </a>
              )}
            </>
          ) : error ? (
            <p className="error">{error}</p>
          ) : (
            <div className="skeleton" />
          )}
        </>
      )}
    </Sheet>
  );
}

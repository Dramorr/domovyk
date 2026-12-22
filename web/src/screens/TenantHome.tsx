// Головна орендаря (ADR 0036): є оренда — одразу вона сама; немає — житло, з якого обирають.

import { useCallback, useEffect, useState } from "react";

import { api, type LeaseSummary } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";
import type { WebApp } from "../telegram";
import { errorText, HomeTown, Screen } from "../ui";
import { LeaseView, type LeaseNav } from "./LeaseCard";
import { isOpenLease, LeaseRows } from "./Leases";
import { TenantStart, type StartNav } from "./TenantStart";

const SIGNING = new Set<string>(["draft", "awaiting_tenant", "awaiting_signatures"]);

/** Жива оренда — перша: вона й стає головною. */
const RANK: Record<string, number> = { active: 0, ending: 1, awaiting_signatures: 2, awaiting_tenant: 3, draft: 4 };

export function TenantHome({
  webApp,
  nav,
  onOpen,
  onSearch,
  start,
}: {
  webApp: WebApp;
  nav: LeaseNav;
  onOpen: (id: string) => void;
  onSearch: () => void;
  /** Куди ведуть блоки головної, поки оренди немає. */
  start: StartNav;
}) {
  const [items, setItems] = useState<LeaseSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .leases()
      .then((all) => setItems(all.filter((l) => l.my_role !== "landlord")))
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  const open = (items ?? []).filter((l) => isOpenLease(l.status)).sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9));
  const main = open[0];
  const rest = (items ?? []).filter((l) => l.id !== main?.id);

  return (
    <Screen>
      {error && <p className="error">{error}</p>}
      {!items && !error && <div className="skeleton" style={{ height: 200 }} />}
      {main && <LeaseView key={main.id} id={main.id} webApp={webApp} nav={nav} onGone={load} />}
      {items && !main && <TenantStart nav={start} />}
      {rest.length > 0 && (
        <>
          <h2 className="section-title">{t("ls_other_title")}</h2>
          <LeaseRows items={rest} webApp={webApp} onOpen={onOpen} onHidden={(id) => setItems((xs) => xs?.filter((x) => x.id !== id) ?? null)} />
        </>
      )}
      {/* Під час оформлення містечко вже стоїть перед «Відмовитись» — друге зайве. */}
      {items && (!main || !SIGNING.has(main.status)) && <HomeTown />}
      {/* Є оренда — пошук лишається в меню; без неї він тут головна дія. */}
      {items && !main && (
        <div className="home-cta">
          <button className="button" onClick={onSearch}>
            <Icon name="search" size={20} />
            {t("home_q_search")}
          </button>
        </div>
      )}
    </Screen>
  );
}

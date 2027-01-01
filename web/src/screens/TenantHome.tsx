// Головна орендаря (ADR 0036): є оренда — одразу вона сама; немає — карта з житлом (ADR 0038).

import { useCallback, useEffect, useState } from "react";

import { api, type LeaseSummary } from "../api/client";
import { t } from "../i18n";
import { useLive } from "../live";
import { recall, remember } from "../memory";
import type { WebApp } from "../telegram";
import { EmptyState, errorText, HomeTown, Screen } from "../ui";
import { LeaseView, type LeaseNav } from "./LeaseCard";
import { isOpenLease, LeaseRows } from "./Leases";
import { Explore, type ExploreNav } from "./Explore";

const SIGNING = new Set<string>(["draft", "awaiting_tenant", "awaiting_signatures"]);

/** Жива оренда — перша: вона й стає головною. */
const RANK: Record<string, number> = { active: 0, ending: 1, awaiting_signatures: 2, awaiting_tenant: 3, draft: 4 };

// Повернення з оголошення не має чекати на список оренд, щоб показати ту саму карту.
const LEASES = "my-leases";

export function TenantHome({
  webApp,
  nav,
  onOpen,
  explore,
  onLeases,
}: {
  webApp: WebApp;
  nav: LeaseNav;
  onOpen: (id: string) => void;
  /** Куди веде карта, поки оренди немає. */
  explore: ExploreNav;
  /** Чи є жива оренда й завершені: від цього залежать «Пошук» та «Інші оренди» в меню. */
  onLeases: (live: boolean, past: boolean) => void;
}) {
  const [items, setItems] = useState<LeaseSummary[] | null>(recall(LEASES));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((quiet = false) => {
    api
      .leases()
      .then((all) => setItems(all.filter((l) => l.my_role !== "landlord")))
      .catch((e: unknown) => {
        if (!quiet) setError(errorText(e));
      });
  }, []);
  useEffect(() => load(), [load]);
  // Власник щойно перейшов до договору — головна сама стає орендою.
  useLive(() => load(true));
  useEffect(() => {
    remember(LEASES, items);
    if (items) onLeases(items.some((l) => isOpenLease(l.status)), items.some((l) => !isOpenLease(l.status)));
  }, [items, onLeases]);

  const open = (items ?? []).filter((l) => isOpenLease(l.status)).sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9));
  const main = open[0];
  const rest = (items ?? []).filter((l) => l.id !== main?.id);

  if (items && !main) return <Explore webApp={webApp} nav={explore} />;

  return (
    <Screen>
      {error && <p className="error">{error}</p>}
      {!items && !error && <div className="skeleton" style={{ height: 200 }} />}
      {main && <LeaseView key={main.id} id={main.id} webApp={webApp} nav={nav} onGone={() => load()} />}
      {rest.length > 0 && (
        <>
          <h2 className="section-title">{t("ls_other_title")}</h2>
          <LeaseRows items={rest} webApp={webApp} onOpen={onOpen} onHidden={(id) => setItems((xs) => xs?.filter((x) => x.id !== id) ?? null)} />
        </>
      )}
      {/* Під час оформлення містечко вже стоїть перед «Відмовитись» — друге зайве. */}
      {main && !SIGNING.has(main.status) && <HomeTown />}
    </Screen>
  );
}

/** Завершені оренди: з меню, поки живої немає. */
export function PastLeases({ webApp, onBack, onOpen }: { webApp: WebApp; onBack: () => void; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<LeaseSummary[] | null>(recall(LEASES));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .leases()
      .then((all) => setItems(all.filter((l) => l.my_role !== "landlord" && !isOpenLease(l.status))))
      .catch((e: unknown) => setError(errorText(e)));
  }, []);
  return (
    <Screen onBack={onBack} title={t("ls_other_title")}>
      {error && <p className="error">{error}</p>}
      {items?.length === 0 && <EmptyState pose="sleep">{t("ls_past_empty")}</EmptyState>}
      <LeaseRows items={items ?? []} webApp={webApp} onOpen={onOpen} onHidden={(id) => setItems((xs) => xs?.filter((x) => x.id !== id) ?? null)} />
    </Screen>
  );
}

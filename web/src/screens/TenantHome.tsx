// Головна орендаря (ADR 0036): є оренда — одразу вона сама; немає — шлях від пошуку до ключів.

import { useCallback, useEffect, useState } from "react";

import { api, type LeaseSummary } from "../api/client";
import { t } from "../i18n";
import { Icon } from "../icons";
import type { WebApp } from "../telegram";
import { errorText, HomeTown, PathSteps, Screen } from "../ui";
import { LeaseView, type LeaseNav } from "./LeaseCard";
import { isOpenLease, LeaseRows } from "./Leases";

const LIVE_APPLICATION = new Set<string>(["pending", "approved", "showing_scheduled", "showing_done"]);

/** Шлях орендаря на порожній головній. */
const TENANT_PATH = [
  { icon: "search", title: "path_t_search", sub: "path_t_search_sub" },
  { icon: "home", title: "path_t_apply", sub: "path_t_apply_sub" },
  { icon: "pen", title: "path_t_sign", sub: "path_t_sign_sub" },
  { icon: "meter", title: "path_t_live", sub: "path_t_live_sub" },
  { icon: "star", title: "path_t_end", sub: "path_t_end_sub" },
] as const;

const SIGNING = new Set<string>(["draft", "awaiting_tenant", "awaiting_signatures"]);

/** Жива оренда — перша: вона й стає головною. */
const RANK: Record<string, number> = { active: 0, ending: 1, awaiting_signatures: 2, awaiting_tenant: 3, draft: 4 };

export function TenantHome({
  webApp,
  nav,
  onOpen,
  onSearch,
  onApplications,
}: {
  webApp: WebApp;
  nav: LeaseNav;
  onOpen: (id: string) => void;
  onSearch: () => void;
  onApplications: () => void;
}) {
  const [items, setItems] = useState<LeaseSummary[] | null>(null);
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .leases()
      .then((all) => setItems(all.filter((l) => l.my_role !== "landlord")))
      .catch((e: unknown) => setError(errorText(e)));
    // Жива заявка — людина вже на кроці «Заявка й показ». Шлях видно лише без оренд, тож заявка
    // «оренду створено» тут завжди стара (оренду скасовано чи завершено) і кроку не зсуває.
    api
      .myApplications()
      .then((apps) => setStep(apps.some((a) => LIVE_APPLICATION.has(a.status)) ? 1 : 0))
      .catch(() => setStep(0));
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
      {items && !main && (
        <PathSteps
          steps={TENANT_PATH}
          current={step}
          go={step === 1 ? { label: "path_go_apps", onClick: onApplications } : undefined}
        />
      )}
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

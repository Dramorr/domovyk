// Головна власника (PRP-LIST, ADR 0036): об'єкти рядками — фото, адреса, ціна й один рядок стану.

import { useCallback, useEffect, useRef, useState } from "react";

import { api, type Property, type PropertyOverview } from "../api/client";
import { Facade } from "../facade";
import { t } from "../i18n";
import { Icon } from "../icons";
import { useLive } from "../live";
import { recall, remember } from "../memory";
import { propertyLine } from "../sections";
import { errorText, formatAddress, HomeTown, PathSteps, Screen } from "../ui";
import { rentText } from "./Leases";
import { PhotoImage } from "./Photos";

/** Шлях власника на порожній головній. */
const LANDLORD_PATH = [
  { icon: "plus", title: "path_l_add", sub: "path_l_add_sub" },
  { icon: "shield", title: "path_l_verify", sub: "path_l_verify_sub" },
  { icon: "users", title: "path_l_list", sub: "path_l_list_sub" },
  { icon: "pen", title: "path_l_sign", sub: "path_l_sign_sub" },
  { icon: "key", title: "path_l_live", sub: "path_l_live_sub" },
] as const;

function ObjectRow({ p, ov, onOpen }: { p: Property; ov?: PropertyOverview; onOpen: () => void }) {
  const line = ov && propertyLine(ov);
  return (
    <button type="button" className="obj-row" onClick={onOpen}>
      <span className="obj-pic">
        {ov?.cover_photo_id ? (
          <PhotoImage src={{ kind: "property", id: p.id }} photo={{ id: ov.cover_photo_id, position: 0, width: 4, height: 3 }} mode="cover" />
        ) : (
          <Facade id={p.id} house={p.kind === "house"} />
        )}
      </span>
      <span className="obj-body">
        <span className="obj-title">{formatAddress(p)}</span>
        {/* Поки стан вантажиться, рядки вже мають свою висоту — список не стрибає. */}
        <span className="obj-price">{ov ? (ov.price_amount ? rentText(ov.price_amount) : t("home_no_terms")) : " "}</span>
        <span className={`obj-state tone-${line?.tone ?? "quiet"}`}>{line?.text ?? " "}</span>
      </span>
      {!!ov?.chat_unread && (
        <span className="sec-count" aria-label={t("sec_new_n", { n: String(ov.chat_unread) })}>
          {ov.chat_unread}
        </span>
      )}
    </button>
  );
}

export function PropertyList({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }) {
  const [items, setItems] = useState<Property[] | null>(recall("properties"));
  const [states, setStates] = useState<Record<string, PropertyOverview>>(recall<Record<string, PropertyOverview>>("property-states") ?? {});
  const [error, setError] = useState<string | null>(null);

  const run = useRef(0);
  const load = useCallback((quiet: boolean) => {
    const mine = ++run.current;
    const fail = (e: unknown) => {
      if (!quiet && mine === run.current) setError(errorText(e));
    };
    api
      .properties()
      .then((all) => {
        if (mine !== run.current) return;
        setItems(all);
        for (const p of all) {
          api
            .propertyOverview(p.id)
            .then((ov) => {
              if (mine === run.current) setStates((x) => ({ ...x, [p.id]: ov }));
            })
            .catch(fail);
        }
      })
      .catch(fail);
  }, []);
  useEffect(() => load(false), [load]);
  useEffect(() => {
    if (items) remember("properties", items);
    remember("property-states", states);
  }, [items, states]);
  useLive(() => load(true));

  return (
    <Screen>
      <h1 className="page-title">{t("prp_list_title")}</h1>
      {error && <p className="error">{error}</p>}
      {!items && !error && (
        <>
          <div className="skeleton" />
          <div className="skeleton" />
        </>
      )}
      {items?.length === 0 ? (
        <PathSteps steps={LANDLORD_PATH} current={0} />
      ) : (
        <div className="sec-rows">{items?.map((p) => <ObjectRow key={p.id} p={p} ov={states[p.id]} onOpen={() => onOpen(p.id)} />)}</div>
      )}
      {items && <HomeTown />}
      <div className="home-cta">
        <button className="button" onClick={onNew}>
          <Icon name="plus" size={20} />
          {t("prp_add_short")}
        </button>
      </div>
    </Screen>
  );
}

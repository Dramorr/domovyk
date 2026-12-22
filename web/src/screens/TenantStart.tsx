// Головна орендаря без оренди (ADR 0036): не розповідь про застосунок, а саме житло.
// Спершу живі заявки, далі нові квартири міста, обране й збережені пошуки.

import { useEffect, useState } from "react";

import { api, type Application, type ListingSummary, type SavedSearch } from "../api/client";
import { Facade } from "../facade";
import { t } from "../i18n";
import { Rows, SectionRow } from "../sections";
import { EmptyState, formatAddress, roomsText } from "../ui";
import { ApplicationRow } from "./Applications";
import { PhotoImage } from "./Photos";
import { cityListings } from "./Search";

const LIVE = new Set<Application["status"]>(["pending", "approved", "showing_scheduled", "showing_done"]);
const FRESH_MAX = 6;

export type StartNav = {
  onListing: (id: string) => void;
  onApplication: (id: string) => void;
  onApplications: () => void;
  onFavorites: () => void;
  onSaved: () => void;
};

function FreshCard({ item, onOpen }: { item: ListingSummary; onOpen: () => void }) {
  const photo = item.photos[0];
  return (
    <button type="button" className="fresh-card" onClick={onOpen}>
      <span className="fresh-pic">
        {photo ? <PhotoImage src={{ kind: "listing", id: item.id }} photo={photo} mode="cover" /> : <Facade id={item.id} house={item.kind === "house"} />}
      </span>
      <b>{t("ls_rent_month", { rent: item.price_amount.toLocaleString("uk-UA") })}</b>
      <span>{formatAddress({ street: item.street, house_number: item.house_number })}</span>
      <span className="fresh-rooms">{roomsText(item.rooms)}</span>
    </button>
  );
}

export function TenantStart({ nav }: { nav: StartNav }) {
  const [apps, setApps] = useState<Application[]>([]);
  const [fresh, setFresh] = useState<ListingSummary[] | null>(null);
  const [favorites, setFavorites] = useState(0);
  const [saved, setSaved] = useState<SavedSearch[]>([]);

  useEffect(() => {
    // Кожен шматок сам по собі: не прийшов один — решта сторінки на місці.
    cityListings()
      .then((p) => setFresh(p.items.slice(0, FRESH_MAX)))
      .catch(() => setFresh([]));
    api.myApplications().then(setApps).catch(() => undefined);
    api
      .favorites()
      .then((xs) => setFavorites(xs.length))
      .catch(() => undefined);
    api.savedSearches().then(setSaved).catch(() => undefined);
  }, []);

  const live = apps.filter((a) => LIVE.has(a.status));

  return (
    <>
      <h1 className="page-title">{t("ts_title")}</h1>
      {live.length > 0 && (
        <section className="start-block">
          <h2 className="section-title">{t("ap_my_title")}</h2>
          <div className="sec-rows">
            {live.map((a) => (
              <ApplicationRow key={a.id} item={a} onOpen={() => nav.onApplication(a.id)} />
            ))}
          </div>
        </section>
      )}
      {!fresh && <div className="skeleton" style={{ height: 210 }} />}
      {fresh && fresh.length > 0 && (
        <section className="start-block">
          <h2 className="section-title">{t("ts_fresh")}</h2>
          <div className="fresh-list">
            {fresh.map((x) => (
              <FreshCard key={x.id} item={x} onOpen={() => nav.onListing(x.id)} />
            ))}
          </div>
        </section>
      )}
      {fresh?.length === 0 && live.length === 0 && <EmptyState pose="search">{t("ts_empty")}</EmptyState>}
      <Rows>
        {live.length === 0 && apps.length > 0 && <SectionRow icon="send" label={t("ap_my_title")} onClick={nav.onApplications} />}
        {favorites > 0 && <SectionRow icon="heart" label={t("fav_title")} onClick={nav.onFavorites} />}
        {saved.length > 0 && <SectionRow icon="bell" label={t("src_saved_title")} onClick={nav.onSaved} />}
      </Rows>
    </>
  );
}

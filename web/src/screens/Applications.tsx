// Заявки (M6, BOT_FLOWS §5–6, FR-APP-1..3, 6, 7, ADR 0043). Заявка — перші два аркуші шляху оренди:
// «Заявка» й «Умови»; усе потрібне й відповіді — на самому аркуші (ADR 0045). До схвалення сторони бачать
// одна одну (ім'я, вік), але не контакти, квартиру й поверх (правило 9).

import { useCallback, useEffect, useRef, useState } from "react";

import { api, ApiFailure, type Application, type ApplicationCard } from "../api/client";
import { loadDraft, saveDraft } from "../applyDraft";
import { keepCard, knownDeal, loadSigning, toldLeft } from "../dealCache";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData, useOnline } from "../live";
import { confirm, type WebApp } from "../telegram";
import { Avatar, Divider, EmptyState, errorCode, errorReason, errorText, formatAddress, formatDate, roomsText, Screen, Sheet, SheetHead } from "../ui";
import { Facade } from "../facade";
import { AllApplications, takeNear, useActiveApplications } from "./AllApplications";
import { type ApplicationGroup, applicationState, GROUP_TITLE, groupApplications, LIVE_APPLICATIONS } from "./applicationState";
import { ApplicationStack, DeclineSheet, freshApplications } from "./ApplicationStack";
import { ApplicationDraft, applicationHead, applicationKind, ApplicationPage, applicationSides, contactCells, dealMoves, DealPage, dealSides, DealPath, type PathPage } from "./DealPath";
import { LeaseView, onPath, type LeaseNav } from "./LeaseCard";
import { INK_MS } from "./Paper";
import { canSend, toDraft, type Draft } from "./PaperTerms";
import { PhotoImage } from "./Photos";
import { ShowingAsk, ShowingSheet } from "./Showings";
import { TenantLeft } from "./TenantLeft";
import { leaseError } from "./TermsForm";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

function money(n: number): string {
  return n.toLocaleString("uk-UA");
}

function applyError(e: unknown): string {
  switch (errorCode(e)) {
    case "contacts_in_text":
      return t("ap_err_contacts");
    case "conflict":
      return e instanceof ApiFailure && e.reason === "too_many" ? t("ap_err_too_many") : t("ap_err_already");
  }
  return errorText(e);
}

// ------------------------------------------------------------- APP-NEW: відгук

/** Повних років сьогодні за Києвом — те саме число, що його побачить власник. */
function ageOf(birthDate: string): number {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Kyiv" });
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return today.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

export function ApplySheet({
  listingId,
  me,
  onClose,
  onSent,
}: {
  listingId: string;
  /** Хто відгукується: ім'я побачить власник. */
  me: { id: string; display_name: string };
  onClose: () => void;
  onSent: (card: ApplicationCard) => void;
}) {
  const [text, setText] = useState(() => loadDraft(me.id, listingId));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [age, setAge] = useState<number | null>(null);
  useEffect(() => {
    // Без віку заявку теж приймаємо, тож помилку не показуємо.
    api
      .personal()
      .then((p) => setAge(p.birth_date ? ageOf(p.birth_date) : null))
      .catch(() => undefined);
  }, []);

  function write(next: string) {
    setText(next);
    saveDraft(me.id, listingId, next);
  }

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const sent = await api.apply(listingId, text.trim() || null);
      saveDraft(me.id, listingId, "");
      setDone(true);
      window.setTimeout(() => onSent(sent), INK_MS);
    } catch (e) {
      setError(applyError(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("ap_new_title")} className="desk" onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("ap_new_title")} onClose={close} />
          <ApplicationDraft name={me.display_name} age={age} text={text} sent={done} busy={busy} onText={write} onSend={() => void send()} />
          {error && <p className="error">{error}</p>}
        </>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------- списки

export function ApplicationRow({ item, onOpen }: { item: Application; onOpen: () => void }) {
  const state = applicationState(item);
  const end = (
    <>
      {item.unread > 0 && (
        <span className="sec-count" aria-label={t("sec_new_n", { n: String(item.unread) })}>
          {item.unread}
        </span>
      )}
      <span className="sec-chevron">
        <Icon name="chevron" size={18} />
      </span>
    </>
  );
  // Власник обирає людину, орендар — квартиру: перше й показуємо.
  if (item.my_role !== "tenant")
    return (
      <button type="button" className="sec-row" onClick={onOpen}>
        <Avatar userId={item.other.user_id} version={item.other.avatar_version} name={item.other.display_name} size={48} />
        <span className="sec-body">
          <span className="sec-label">{item.other.display_name}</span>
          <span className={`sec-line tone-${state.tone ?? "quiet"}`}>{state.text}</span>
          <span className="sec-line">{k("ap_sent_at", { date: formatDate(item.created_at) })}</span>
        </span>
        {end}
      </button>
    );
  return (
    <button type="button" className="obj-row" onClick={onOpen}>
      <span className="obj-pic">
        {item.listing.cover_photo_id ? (
          <PhotoImage
            src={{ kind: "listing", id: item.listing.listing_id }}
            photo={{ id: item.listing.cover_photo_id, position: 0, width: 4, height: 3 }}
            mode="cover"
          />
        ) : (
          <Facade id={item.listing.listing_id} house={false} />
        )}
      </span>
      <span className="obj-body">
        <span className="obj-title">{formatAddress(item.listing)}</span>
        <span className="obj-price">
          {k("ls_rent_month", { rent: money(item.rent_amount ?? item.listing.price_amount) })} · {roomsText(item.listing.rooms)}
        </span>
        <span className={`obj-state tone-${state.tone ?? "quiet"}`}>{state.text}</span>
      </span>
      {end}
    </button>
  );
}

const LIVE_GROUPS: ApplicationGroup[] = ["action", "good", "wait"];

/** Бульбашки «Моїх заявок»: скільки заявок у кожному стані, колір — стан. */
export function ApplicationBubbles({ items }: { items: Application[] }) {
  const groups = groupApplications(items);
  return (
    <>
      {LIVE_GROUPS.filter((g) => groups[g].length > 0).map((g) => (
        <span key={g} className={`ap-bubble ${g}`} role="img" aria-label={`${t(GROUP_TITLE[g])}: ${groups[g].length}`}>
          {groups[g].length}
        </span>
      ))}
    </>
  );
}

function TenantRows({ items, onOpen }: { items: Application[]; onOpen: (id: string) => void }) {
  return (
    <div className="sec-rows">
      {items.map((x) => (
        <ApplicationRow key={x.id} item={x} onOpen={() => onOpen(x.id)} />
      ))}
    </div>
  );
}

/** Обрана вкладка живе, доки відкритий застосунок: повернувся з заявки — вона та сама. */
let chosenGroup: ApplicationGroup | null = null;

/** APP-MY: живі заявки орендаря вкладками за станом; завершені — за іконкою біля назви. */
export function MyApplications({ onBack, onOpen, onHistory }: { onBack: () => void; onOpen: (id: string) => void; onHistory: () => void }) {
  const { data: items, error } = useLiveData<Application[]>(api.myApplications, null, "my-applications");
  const [picked, setPicked] = useState(chosenGroup);
  const groups = groupApplications(items ?? []);
  // Обрана вкладка спорожніла (заявка перейшла в інший стан) — перша, де щось є.
  const current = picked && groups[picked].length > 0 ? picked : LIVE_GROUPS.find((g) => groups[g].length > 0);
  return (
    <Screen
      onBack={onBack}
      title={t("ap_my_title")}
      actions={
        groups.closed.length > 0 && (
          <button type="button" className="icon-button" aria-label={t("ap_group_closed")} onClick={onHistory}>
            <Icon name="history" size={24} />
          </button>
        )
      }
    >
      {error && <p className="error">{error}</p>}
      {items && !current && <EmptyState pose={items.length ? "tea" : "search"}>{t(items.length ? "ap_live_empty" : "ap_my_empty")}</EmptyState>}
      {current && (
        <>
          <div className="ap-tabs" role="group" aria-label={t("ap_my_title")}>
            {LIVE_GROUPS.filter((g) => groups[g].length > 0).map((g) => (
              <button
                key={g}
                type="button"
                aria-pressed={g === current}
                onClick={() => {
                  chosenGroup = g;
                  setPicked(g);
                }}
              >
                {t(GROUP_TITLE[g])}
                <span className={`ap-bubble ${g}`}>{groups[g].length}</span>
              </button>
            ))}
          </div>
          <TenantRows items={groups[current]} onOpen={onOpen} />
        </>
      )}
      {!items && !error && <div className="skeleton" />}
    </Screen>
  );
}

/** Завершені заявки орендаря: відмови, відкликані, без відповіді, підписані. */
export function PastApplications({ onBack, onOpen }: { onBack: () => void; onOpen: (id: string) => void }) {
  const { data: items, error } = useLiveData<Application[]>(api.myApplications, null, "my-applications");
  const closed = groupApplications(items ?? []).closed;
  return (
    <Screen onBack={onBack} title={t("ap_group_closed")}>
      {error && <p className="error">{error}</p>}
      {items && (closed.length ? <TenantRows items={closed} onOpen={onOpen} /> : <EmptyState pose="sleep">{t("ap_closed_empty")}</EmptyState>)}
      {!items && !error && <div className="skeleton" />}
    </Screen>
  );
}

type View = "sheets" | "list";
/** Обраний вигляд живе, доки відкритий застосунок: повернувся з заявки — він той самий. */
let chosen: View = "sheets";

/** Екран «Заявки» квартири (ADR 0047): нові аркушами або всі списком; вигляд міняє іконка біля назви. */
export function IncomingApplications({ propertyId, subtitle, onBack, onOpen }: { propertyId: string; subtitle?: string; onBack: () => void; onOpen: (id: string) => void }) {
  const { data: items, error, set } = useLiveData<Application[]>(useCallback(() => api.incomingApplications(propertyId), [propertyId]), null, `incoming:${propertyId}`);
  const [picked, setPicked] = useState<View | null>(null);
  const patch = (id: string, next: Partial<Application>) => set((now) => now?.map((x) => (x.id === id ? { ...x, ...next } : x)) ?? null);
  const fresh = freshApplications(items ?? []);
  const hasFresh = fresh.length > 0;
  // Гортати нічого — список. Прийшла нова, поки він відкритий, — з-під пальця його не забираємо.
  const view = picked ?? (hasFresh ? chosen : "list");
  const loaded = !!items;
  useEffect(() => {
    if (loaded) setPicked((now) => now ?? (hasFresh ? chosen : "list"));
  }, [loaded, hasFresh]);
  const other: View = view === "sheets" ? "list" : "sheets";
  return (
    <Screen
      onBack={onBack}
      title={t("prp_tab_applications")}
      subtitle={subtitle}
      actions={
        (hasFresh || (loaded && view === "sheets")) && (
          <button
            type="button"
            className="icon-button"
            aria-label={t(other === "sheets" ? "ap_as_sheets" : "ap_as_list")}
            onClick={() => {
              chosen = other;
              setPicked(other);
            }}
          >
            <Icon name={other} size={24} />
          </button>
        )
      }
    >
      {!items ? (
        error ? (
          <p className="error">{error}</p>
        ) : (
          <div className="skeleton" />
        )
      ) : items.length === 0 ? (
        <EmptyState pose="tea">{t("ap_incoming_empty")}</EmptyState>
      ) : view === "sheets" ? (
        <ApplicationStack
          items={items}
          onCard={(card) => patch(card.id, card)}
          onSeen={(id) => patch(id, { viewed: true })}
          onOpen={onOpen}
          onEmpty={() => setPicked("list")}
        />
      ) : (
        <ApplicationList items={[...fresh, ...items.filter((x) => x.status !== "pending")]} onOpen={onOpen} />
      )}
    </Screen>
  );
}

function ApplicationList({ items, onOpen }: { items: Application[]; onOpen: (id: string) => void }) {
  const [liveOnly, setLiveOnly] = useState(true);
  const live = items.filter((x) => LIVE_APPLICATIONS.has(x.status));
  const shown = liveOnly ? live : items;
  return (
    <>
      {live.length < items.length && (
        <label className="switch-row">
          <span>{t("ap_live_only")}</span>
          <input type="checkbox" checked={liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
          <span className="switch" aria-hidden="true" />
        </label>
      )}
      <div className="sec-rows">
        {shown.map((x) => (
          <ApplicationRow key={x.id} item={x} onOpen={() => onOpen(x.id)} />
        ))}
      </div>
      {shown.length === 0 && <EmptyState pose="tea">{t("ap_live_empty")}</EmptyState>}
    </>
  );
}

// ------------------------------------------------------------- APP-CARD

/** Оренда з цієї заявки, показана раніше: повернулись із чату — вона вже на екрані. */
const knownLease = (id: string, leaseId?: string | null) => {
  const full = knownDeal(id);
  return leaseId && full?.contract && full.lease?.id === leaseId && onPath(full.lease) ? full.lease : null;
};

export function ApplicationScreen({
  id,
  webApp,
  onBack,
  onChat,
  onListing,
  onApplication,
  onRentOffer,
  leaseNav,
  onProperty,
  onLease,
}: {
  id: string;
  webApp: WebApp;
  onBack: () => void;
  onChat: () => void;
  onListing: (listingId: string) => void;
  /** Інша заявка — з календаря оглядів. */
  onApplication: (id: string) => void;
  /** Умови квартири ще не задано. */
  onRentOffer: (propertyId: string) => void;
  /** Куди ведуть дії аркушів «Договір» і «Ключі». */
  leaseNav: LeaseNav;
  onProperty: (propertyId: string) => void;
  /** Оренда вже триває: далі вона — на своїй сторінці. */
  onLease: (leaseId: string) => void;
}) {
  const { data: loaded, error: failed, set: setCard, reload } = useLiveData<ApplicationCard>(
    useCallback(() => api.application(id), [id]),
    useState(() => takeNear(id) ?? (knownLease(id, knownDeal(id)?.card?.lease_id) && (knownDeal(id)?.card ?? null)))[0],
  );
  const online = useOnline(useCallback(() => api.applicationOnline(id), [id]));
  const others = useActiveApplications(loaded?.my_role === "landlord" ? loaded.listing.property_id : null, !!loaded);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Обирають причину відмови. */
  const [declining, setDeclining] = useState(false);
  /** Умови правлять просто на аркуші. */
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showing, setShowing] = useState(false);

  useEffect(() => {
    if (loaded) keepCard(loaded);
  }, [loaded]);

  // Сформували договір — шлях триває на цій самій сторінці. Доки оренда вантажиться, лежить попередній аркуш.
  const leaseId = loaded?.lease_id;
  const [lease, setLease] = useState(() => knownLease(id, leaseId));
  const signing = !!leaseId && lease?.id === leaseId;
  useEffect(() => {
    if (!leaseId || signing) return;
    let alive = true;
    loadSigning(id, leaseId)
      .then(({ lease: next }) => {
        if (!alive) return;
        if (next && onPath(next)) setLease(next);
        else onLease(leaseId);
      })
      .catch(() => alive && onLease(leaseId));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, leaseId, signing]);
  const [before, setBefore] = useState<ApplicationCard | null>(null);
  if (loaded && !leaseId && loaded !== before) setBefore(loaded);

  // Орендар закрив заявку просто на очах у власника — пояснюємо.
  const [left, setLeft] = useState(false);
  const status = loaded?.status;
  const was = useRef(status);
  useEffect(() => {
    const prev = was.current;
    was.current = status;
    if (loaded?.my_role !== "landlord" || status !== "withdrawn" || !prev || prev === status) return;
    toldLeft(loaded.listing.property_id);
    setDraft(null);
    setDeclining(false);
    setShowing(false);
    setLeft(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  if (loaded && signing) {
    return (
      <Screen onBack={onBack}>
        <LeaseView id={leaseId} initial={lease} webApp={webApp} nav={leaseNav} onGone={onBack} onCancelled={() => onProperty(loaded.listing.property_id)} />
      </Screen>
    );
  }
  const card = leaseId ? before : loaded;
  if (!card) {
    return <Screen onBack={onBack}>{failed ? <p className="error">{failed}</p> : <div className="skeleton" style={{ height: 268 }} />}</Screen>;
  }

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      // Поки людина читала, інша сторона змінила умови: показуємо нові.
      setError(errorReason(e) === "terms_changed" ? t("ap_err_terms_changed") : draft ? leaseError(e) : errorText(e));
      void reload();
    } finally {
      setBusy(false);
    }
  }
  const run = (action: () => Promise<ApplicationCard>) =>
    act(async () => {
      setCard(await action());
      setDraft(null);
    });

  const landlord = card.my_role === "landlord";
  const { listing, deal, deal_turn: turn } = card;
  const pending = card.status === "pending";

  const may = dealMoves(card);
  // Свою ще не погоджену пропозицію орендар править далі, а не починає з чинних умов.
  const mine = deal ? toDraft(landlord ? deal.now : (deal.proposal ?? deal.now)) : null;
  const withdraw = async () => {
    if (await confirm(webApp, t("ap_withdraw_confirm"))) await run(() => api.withdrawApplication(card.id));
  };

  // Відповісти на пропозицію й погодити умови може лише той, чий хід; решта бачить стан.
  const proposedAt = deal?.proposed_at;
  const sides = dealSides(card, {
    yes: !may.yes
      ? undefined
      : landlord
        ? proposedAt
          ? () => void run(() => api.answerTerms(card.id, proposedAt, true))
          : undefined
        : () => void run(() => api.agreeTerms(card.id, deal!.now)),
    no: may.no && proposedAt ? () => void run(() => api.answerTerms(card.id, proposedAt, false)) : undefined,
    edit: may.edit ? () => setDraft(mine) : undefined,
    editing:
      draft && deal && mine
        ? {
            label: t(landlord ? "save" : "dp_send"),
            // Повернув усе, як було, — це скасовані зміни, теж надсилаємо.
            ready: canSend(draft, mine),
            save: () => void run(() => api.changeTerms(card.id, draft)),
            cancel: () => {
              setDraft(null);
              setError(null);
            },
          }
        : undefined,
    setup: may.setup ? () => onRentOffer(listing.property_id) : undefined,
    contract: may.contract
      ? () =>
          void act(async () => {
            const next = await api.leaseFromApplication(card.id);
            await loadSigning(card.id, next.id).catch(() => undefined);
            setCard({ ...card, status: "lease_created", lease_id: next.id });
          })
      : undefined,
  });
  const cells = contactCells(card, { onShowing: () => setShowing(true), chat: card.can_chat ? { unread: card.unread, open: onChat } : null });
  const pages: PathPage[] = [
    {
      title: t("path_app"),
      kind: applicationKind(card),
      mark: card.status,
      body: (
        <ApplicationPage
          card={card}
          busy={busy || !!leaseId}
          sides={applicationSides(card, {
            approve: card.can_approve ? () => void run(() => api.approveApplication(card.id)) : undefined,
            decline: card.can_decline ? () => setDeclining(true) : undefined,
          })}
        />
      ),
    },
    {
      title: t("path_terms"),
      kind: t("dp_terms"),
      mark: JSON.stringify([turn, card.status, deal?.now, deal?.proposal]),
      body: <DealPage card={card} sides={sides} cells={cells} busy={busy || !!leaseId} edit={draft && { draft, set: (patch) => setDraft({ ...draft, ...patch }) }} />,
    },
    { title: t("path_contract") },
    { title: t("path_keys") },
  ];

  const closedHint = !pending && !turn ? k(landlord && card.decline_reason === "closed" ? "ap_hint_landlord_closed" : `ap_hint_${card.my_role}_${card.status}`, { reason: card.decline_reason ? k(`ap_reason_${card.decline_reason}`) : "" }) : null;
  // Поки заявка без відповіді, власник відповідає на аркуші; далі передумати можна внизу сторінки.
  const no = card.can_withdraw ? "ap_withdraw" : landlord && card.can_decline && !pending ? "ap_decline" : null;

  return (
    <Screen onBack={onBack}>
      <ShowingAsk card={card} onCard={setCard} onReload={() => void reload()} />

      <DealPath
        key={card.id}
        id={card.id}
        head={applicationHead(card, onListing)}
        pages={pages}
        at={turn ? 1 : 0}
        locked={!!draft}
        other={landlord ? "tenant" : "landlord"}
        online={online}
        all={<AllApplications items={others} current={card.id} onOpen={onApplication} />}
      >
        {closedHint && <p className="hint path-note">{closedHint}</p>}
      </DealPath>
      {error && <p className="error">{error}</p>}

      {!landlord && pending && <p className="hint path-note">{t("src_no_money")}</p>}

      {no && !draft && (
        <>
          <Divider />
          <button
            type="button"
            className="link danger"
            disabled={busy || !!leaseId}
            onClick={() => (no === "ap_decline" ? setDeclining(true) : void withdraw())}
          >
            {t(no)}
          </button>
        </>
      )}

      {left && <TenantLeft name={card.other.display_name} onProperty={() => onProperty(listing.property_id)} onClose={() => setLeft(false)} />}
      {declining && <DeclineSheet onPick={(reason) => void run(() => api.declineApplication(card.id, reason))} onClose={() => setDeclining(false)} />}
      {showing && (
        <ShowingSheet
          card={card}
          webApp={webApp}
          onCard={setCard}
          onReload={() => void reload()}
          onApplication={(x) => (x === card.id ? setShowing(false) : onApplication(x))}
          onClose={() => setShowing(false)}
        />
      )}
    </Screen>
  );
}

// Оренда (BOT_FLOWS §7, ADR 0036). `LeaseView` — сама оренда очима орендаря: адреса, смуга оплати
// й рядки-розділи; вона ж — головна орендаря. `LeaseBody` — вміст: стан оформлення,
// оплати, договір з умовами й людьми; його ж показує об'єкт власника.

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";

import { api, type ApplicationCard, type Charge, type ContractState, type Invite, type Lease, type LeaseOverview } from "../api/client";
import { keepLease, knownDeal } from "../dealCache";
import { t, type TextKey } from "../i18n";
import { useLiveData, useOnline } from "../live";
import { recall, remember } from "../memory";
import { confirm, type WebApp } from "../telegram";
import { chargeTitle, isFresh, markSeen, money, paymentsLine, Rows, SectionRow, StateLine, Strip } from "../sections";
import { errorText, formatDate, Screen, ScreenEnd } from "../ui";
import { AgreementSheet } from "./AgreementBar";
import { ContractBlock, type ContractHandle } from "./Contract";
import {
  applicationHead,
  contactCells,
  applicationKind,
  ApplicationPage,
  applicationSides,
  ContractPage,
  DealPath,
  externalState,
  KeysPage,
  leaseHead,
  LeasePeople,
  leaseSides,
  payText,
  type PathPage,
} from "./DealPath";
import { canSend, leaseDraft, TermsPage, toDraft, type Draft } from "./PaperTerms";
import { AllApplications, useActiveApplications } from "./AllApplications";
import { LeaseContract, LeasePaper } from "./LeasePaper";
import { MoveInPaper } from "./MoveInPaper";
import { leaseAddress, offerToKeep, termsLines } from "./Leases";
import { PaySheet } from "./Payments";
import { PaymentsPaper } from "./PaymentsPaper";
import { dayOf } from "./ShowingDays";
import { ShowingAsk, ShowingSheet } from "./Showings";
import { TenantSheet } from "./TenantSheet";
import { leaseError } from "./TermsForm";

const k = (key: string) => t(key as TextKey);

// ------------------------------------------------------------ картка

/** Розділи оренди, у яких свій екран. */
export type LeasePart = "payments" | "contract" | "move-in";
export type LeaseSection = "main" | LeasePart;

const SIGNING = ["draft", "awaiting_tenant", "awaiting_signatures"];

/** Шлях оренди ще триває: оформлюємо або договір підписано, а заїзд попереду (етап «Ключі»). */
export function onPath(l: Lease): boolean {
  return SIGNING.includes(l.status) || (l.status === "active" && l.start_date > dayOf(new Date()));
}

/** Поки оформлюють і чекають заїзду, власник бачить оренду на сторінці квартири. */
const onProperty = (l: Lease): boolean => l.my_role === "landlord" && onPath(l);

export function LeaseBody({
  l,
  onChange,
  section,
  webApp,
  onGone,
  onEdit,
  onInvite,
  onChat,
  onListing,
  onPerson,
  onApplication,
  onMeters = () => undefined,
  children,
}: {
  l: Lease;
  /** Оренда змінилась після дії (погодження, договір, оплата) — оновити сторінку. */
  onChange: (lease?: Lease) => void;
  section: LeaseSection;
  webApp: WebApp;
  /** Оренди для цієї людини більше немає (вийшла, відмовилась, прибрала зі списку). */
  onGone: () => void;
  onEdit: (lease: Lease) => void;
  onInvite: (invite: Invite) => void;
  onChat: () => void;
  onListing: (listingId: string) => void;
  /** Марка з портретом: профіль орендаря (на сторінці квартири). */
  onPerson?: () => void;
  /** Інша заявка — з календаря оглядів. */
  onApplication: (id: string) => void;
  /** «Лічильники» — з аркуша «Платежі». */
  onMeters?: () => void;
  /** Рядки розділів — між кроками й небезпечною кнопкою внизу. */
  children?: ReactNode;
}) {
  const [seen] = useState(() => knownDeal(l.application_id));
  const [contract, setContract] = useState<ContractState | null>(
    (seen?.lease?.id === l.id ? seen.contract : null) ?? (section === "contract" ? recall(`contract:${l.id}`) : null),
  );
  useEffect(() => void (contract && remember(`contract:${l.id}`, contract)), [l.id, contract]);
  useEffect(() => keepLease(l, contract), [l, contract]);
  const block = useRef<ContractHandle>(null) as MutableRefObject<ContractHandle | null>;
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Орендар пропонує зміни просто на аркуші умов. */
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showing, setShowing] = useState(false);

  async function run(action: () => Promise<Lease | void>) {
    setBusy(true);
    setError(null);
    try {
      const r = await action();
      setDraft(null);
      onChange(r ?? undefined);
    } catch (e) {
      setError(draft ? leaseError(e) : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const open = !["cancelled", "ended"].includes(l.status);
  const beforeActive = SIGNING.includes(l.status);
  const path = section === "main" && onPath(l);
  const iAmResponsible = l.my_role === "responsible";
  const responsible = l.members.find((m) => m.role === "responsible") ?? null;
  const needsMyAgreement =
    iAmResponsible && l.status === "awaiting_tenant" && l.agreement.tenant !== "agreed" && !l.proposal;
  const proposalForMe = l.my_role === "landlord" && !!l.proposal && l.status === "awaiting_tenant";
  const landlordMustAgree =
    l.my_role === "landlord" && l.status === "awaiting_tenant" && !l.proposal && l.agreement.landlord !== "agreed";
  const pay = payText(l.pay);
  const inviteResponsible = () => run(async () => onInvite(await api.newInvite(l.id, "responsible")));

  const declineLease = async () => {
    if (!(await confirm(webApp, t("ls_decline_confirm")))) return;
    await run(async () => {
      await api.leaveLease(l.id);
      onGone();
    });
  };
  const leave = (
    <button
      className="link danger"
      disabled={busy}
      onClick={async () => {
        if (!(await confirm(webApp, t("ls_leave_confirm")))) return;
        await run(async () => {
          await api.leaveLease(l.id);
          onGone();
        });
      }}
    >
      {t("ls_leave")}
    </button>
  );
  const inviteCo =
    l.can_invite_co_tenant && responsible ? () => void run(async () => onInvite(await api.newInvite(l.id, "co_tenant"))) : undefined;
  // Змінити умови: власник — сам, орендар — пропозицією. Поки є пропозиція, спершу на неї відповідають.
  // Свою пропозицію орендар править далі: можна повернути й одну зміну, й усі.
  const myProposal = iAmResponsible && l.status === "awaiting_tenant" && l.proposal?.by === "responsible" ? l.proposal : null;
  const mine = myProposal ? toDraft(myProposal) : leaseDraft(l);
  const editTerms = myProposal ? () => setDraft(mine) : l.proposal ? undefined : l.can_edit ? () => onEdit(l) : needsMyAgreement ? () => setDraft(mine) : undefined;

  // Заявка, з якої виросла оренда: перший аркуш, телефон і огляд до підписання.
  const appId = path && l.my_role !== "co_tenant" ? l.application_id : null;
  const { data: app, set: setApp, reload: reloadApp } = useLiveData<ApplicationCard>(
    useMemo(() => (appId ? () => api.application(appId) : null), [appId]),
    (appId && seen?.card) || null,
  );
  // Під час підписання стан договору дає сам блок договору, після — питаємо раз.
  const askContract = (section === "contract" || (path && !beforeActive)) && l.my_role !== "co_tenant";
  useEffect(() => {
    if (askContract) api.contract(l.id).then(setContract).catch(() => undefined);
  }, [askContract, l.id, l.status]);

  const online = useOnline(useMemo(() => (path ? () => api.leaseOnline(l.id) : null), [path, l.id]));
  const others = useActiveApplications(l.my_role === "landlord" ? l.property_id : null, path && !!l.application_id && l.my_role !== "co_tenant");

  // ---------------------------------------------------------- шлях оренди (ADR 0043)
  // Чиєї дії чекаємо — у графах аркуша, відповіді — рядком дій (ADR 0045).
  const sides = leaseSides(l, {
    yes: proposalForMe
      ? async () => {
          await run(() => api.respondProposal(l.id, true));
          // Власник погодив зміни орендаря — чи лишити їх умовами квартири (ADR 0027).
          await offerToKeep(webApp, l);
        }
      : needsMyAgreement || (landlordMustAgree && responsible)
        ? () => void run(() => api.acceptTerms(l.id))
        : undefined,
    no: proposalForMe
      ? async () => {
          if (!(await confirm(webApp, t("ls_proposal_decline_confirm")))) return;
          await run(() => api.respondProposal(l.id, false));
        }
      : undefined,
    edit: editTerms,
    editing: draft
      ? {
          label: t("dp_send"),
          ready: canSend(draft, mine),
          save: () => void run(() => api.proposeChanges(l.id, draft)),
          cancel: () => {
            setDraft(null);
            setError(null);
          },
        }
      : undefined,
  });
  const cells = contactCells(app, { onShowing: () => setShowing(true), chat: { unread: l.unread, open: onChat } });
  const external = l.my_role === "co_tenant" ? { text: t("path_contract") } : externalState(contract);
  const pages: PathPage[] = [
    ...(l.application_id && l.my_role !== "co_tenant"
      ? [{ title: t("path_app"), kind: app ? applicationKind(app) : undefined, body: app ? <ApplicationPage card={app} sides={applicationSides(app)} /> : <div className="skeleton" /> }]
      : []),
    {
      title: t("path_terms"),
      kind: t("dp_terms"),
      mark: JSON.stringify([leaseDraft(l), l.proposal, l.agreement, l.members.length]),
      body: (
        <TermsPage
          now={(!l.proposal && l.before) || l}
          next={l.proposal ?? l}
          news={(l.my_role === "landlord" ? l.proposal : l.before) && `terms:${l.id}`}
          pay={pay}
          people={l.my_role === "landlord" ? null : <LeasePeople l={l} />}
          sides={sides}
          cells={cells}
          busy={busy}
          edit={draft && { draft, set: (patch) => setDraft({ ...draft, ...patch }) }}
          notes={[
            ...(l.members.some((m) => m.role === "co_tenant")
              ? [t("dp_co", { names: l.members.filter((m) => m.role === "co_tenant").map((m) => m.display_name).join(", ") })]
              : []),
            ...l.pending_invites.map((i) => t("ls_pending_invite", { role: k(`ls_member_${i.role}`), date: formatDate(i.expires_at) })),
          ]}
          onInviteCo={inviteCo}
        />
      ),
    },
    {
      title: t("path_contract"),
      mark: contract ? JSON.stringify([contract.contract?.id, contract.contract?.status, contract.stale, contract.parties.map((p) => [p.legal_name, p.signature?.state])]) : undefined,
      body: (
        <ContractPage
          l={l}
          contract={contract}
          cells={cells}
          busy={busy}
          acts={{
            sign: () => block.current?.show(),
            generate: async () => {
              setBusy(true);
              await block.current?.generate();
              setBusy(false);
            },
          }}
          onOpen={() => setSheet(true)}
        />
      ),
    },
    { title: t("path_keys"), body: <KeysPage l={l} cells={cells} /> },
  ];
  // Поки заявка вантажиться, шапка — з самої оренди: адреса та сама.
  const head = app ? applicationHead(app, onListing) : leaseHead(l);
  const at = pages.length - (l.status === "awaiting_signatures" ? 2 : beforeActive ? 3 : 1);

  const main = (
    <>
      {path && (
        <>
          {app && <ShowingAsk card={app} onCard={setApp} onReload={() => void reloadApp()} />}
          <DealPath
            key={l.id}
            id={l.application_id ?? l.id}
            head={onPerson && l.my_role === "landlord" ? { ...head, sub: null, onPic: { name: t("person_title"), go: onPerson } } : head}
            pages={pages}
            at={at}
            locked={!!draft}
            other={l.my_role === "landlord" ? "tenant" : "landlord"}
            online={online}
            all={l.application_id && <AllApplications items={others} current={l.application_id} onOpen={onApplication} />}
          >
            {l.status === "awaiting_signatures" ? (
              <>
                {external && <StateLine text={external.text} tone={"tone" in external ? external.tone : undefined} />}
                {l.my_role === "co_tenant" ? (
                  <p className="hint">{t("ls_wait_contract_tip")}</p>
                ) : (
                  <ContractBlock
                    key={`${l.id}:${l.status}`}
                    leaseId={l.id}
                    webApp={webApp}
                    heading={false}
                    handle={block}
                    onState={setContract}
                    initial={contract}
                    onActivated={() => onChange()}
                  />
                )}
              </>
            ) : beforeActive && !responsible && l.my_role === "landlord" ? (
              <button className="button secondary path-back" disabled={busy} onClick={inviteResponsible}>
                {t("ls_invite_again")}
              </button>
            ) : (
              landlordMustAgree && <p className="hint path-note">{t("ls_landlord_agree_tip")}</p>
            )}
          </DealPath>
          {app && showing && (
            <ShowingSheet
              card={app}
              webApp={webApp}
              onCard={setApp}
              onReload={() => void reloadApp()}
              onApplication={(x) => (x === app.id ? setShowing(false) : onApplication(x))}
              onClose={() => setShowing(false)}
            />
          )}
        </>
      )}
      {children}

      {l.my_role === "landlord" && l.can_edit && (
        <ScreenEnd>
          <button
            className="link danger"
            disabled={busy}
            onClick={async () => {
              if (!(await confirm(webApp, t("ls_cancel_confirm")))) return;
              await run(() => api.cancelLease(l.id));
            }}
          >
            {t("ls_cancel")}
          </button>
        </ScreenEnd>
      )}
      {l.my_role === "co_tenant" && beforeActive && (
        <ScreenEnd>
          {leave}
        </ScreenEnd>
      )}
      {iAmResponsible && ["awaiting_tenant", "awaiting_signatures"].includes(l.status) && (
        <ScreenEnd>
          <button
            className="link danger"
            disabled={busy}
            onClick={declineLease}
          >
            {t("ls_decline")}
          </button>
        </ScreenEnd>
      )}
      {!open && (
        <ScreenEnd>
          <button
            className="link danger"
            disabled={busy}
            onClick={async () => {
              if (!(await confirm(webApp, t("ls_delete_confirm")))) return;
              await run(async () => {
                await api.hideLease(l.id);
                onGone();
              });
            }}
          >
            {t("ls_delete")}
          </button>
        </ScreenEnd>
      )}
    </>
  );

  return (
    <>
      {error && <p className="error">{error}</p>}
      {section === "main" && main}
      {section === "payments" && <PaymentsPaper l={l} webApp={webApp} onMeters={onMeters} />}
      {section === "move-in" && <MoveInPaper l={l} webApp={webApp} />}
      {section === "contract" && (
        <LeaseContract
          l={l}
          contract={contract}
          webApp={webApp}
          busy={busy}
          run={run}
          onOpen={() => setSheet(true)}
          onInviteCo={inviteCo}
          onInviteAgain={l.my_role === "landlord" && open && !responsible ? () => void inviteResponsible() : undefined}
          leave={l.my_role === "co_tenant" && open ? leave : undefined}
        />
      )}
      {sheet && <AgreementSheet lease={l} contract={contract} termsLines={termsLines} webApp={webApp} onClose={() => setSheet(false)} />}
    </>
  );
}

// ------------------------------------------------------------ оренда очима орендаря

export type LeaseNav = {
  onLease: (leaseId: string) => void;
  onChat: (leaseId: string) => void;
  onMeters: (leaseId: string) => void;
  onSection: (leaseId: string, section: LeasePart) => void;
  onEdit: (lease: Lease) => void;
  onInvite: (leaseId: string, invite: Invite) => void;
  onListing: (listingId: string) => void;
  onApplication: (id: string) => void;
};

export function LeaseView({
  id,
  webApp,
  nav,
  onGone,
  onCancelled,
  initial = null,
}: {
  id: string;
  webApp: WebApp;
  nav: LeaseNav;
  onGone: () => void;
  /** Власник сам скасував оренду. */
  onCancelled?: () => void;
  initial?: Lease | null;
}) {
  const { data: l, error: failed, set: setL, reload: reloadLease } = useLiveData<Lease>(useCallback(() => api.lease(id), [id]), initial, `lease:${id}`);
  const { data: ov, error: noOv, reload: reloadOv } = useLiveData<LeaseOverview>(useCallback(() => api.leaseOverview(id), [id]), null, `lease-overview:${id}`);
  const [paying, setPaying] = useState<Charge | null>(null);
  const [person, setPerson] = useState(false);

  const reload = useCallback(
    (lease?: Lease) => {
      if (lease?.status === "cancelled" && onCancelled) return onCancelled();
      if (lease) setL(lease);
      else void reloadLease();
      void reloadOv();
    },
    [setL, reloadLease, reloadOv, onCancelled],
  );

  // Аркуш чекає огляду: інакше його рядки з'являлись би вже на очах. Не відповів — показуємо без них.
  if (!l || (!ov && !noOv && !onPath(l))) return failed ? <p className="error">{failed}</p> : <div className="skeleton" style={{ height: 200 }} />;

  const who = l.my_role === "landlord" ? "landlord" : "tenant";
  const live = l.status === "active" || l.status === "ending";
  const path = onPath(l);
  const life = ov?.life;
  const charge = who === "tenant" ? life?.next_charge : null;
  // Кружок: розділ з'явився або змінився, відколи його відкривали.
  const opens = (section: string, version: string, go: () => void) => ({
    mark: live && !!life && isFresh(`${id}:${section}`, version),
    onClick: () => {
      markSeen(`${id}:${section}`, version);
      go();
    },
  });
  const paid = life?.last_payment_at ?? "";
  const payRow = opens("payments", paid, () => nav.onSection(id, "payments"));

  return (
    <>
      {failed && <p className="error">{failed}</p>}
      {!path && <LeasePaper l={l} life={life} moveIn={ov?.move_in} guideAt={ov?.guide_at} onChat={() => nav.onChat(id)} onPay={setPaying} onSection={(section) => nav.onSection(id, section)} onMeters={() => nav.onMeters(id)} onPerson={() => setPerson(true)} />}
      {path && charge && (
        <Strip
          title={chargeTitle(charge)}
          sub={money(charge.remaining)}
          bad={charge.status === "overdue"}
          button={{ label: t("pay_pay"), onClick: () => setPaying(charge) }}
        />
      )}
      <LeaseBody
        l={l}
        onChange={reload}
        section="main"
        webApp={webApp}
        onGone={onGone}
        onEdit={nav.onEdit}
        onInvite={(i) => nav.onInvite(id, i)}
        onChat={() => nav.onChat(id)}
        onListing={nav.onListing}
        onApplication={nav.onApplication}
      >
        {/* Договір підписано, заїзд попереду: розділи — рядками під шляхом. Далі вони вже на аркуші. */}
        {path && live && (
          <Rows>
            <SectionRow icon="wallet" label={t("pay_section")} line={paymentsLine(life, who)} {...payRow} mark={!!paid && payRow.mark} />
            <SectionRow icon="doc" label={t("ls_tab_contract")} {...opens("contract", life?.contract_signed_at ?? "1", () => nav.onSection(id, "contract"))} />
            {ov?.move_in && (
              <SectionRow icon="photo" label={t("mi_title")} mark={l.my_role === "responsible" && ov.move_in.status === "sent"} onClick={() => nav.onSection(id, "move-in")} />
            )}
          </Rows>
        )}
      </LeaseBody>
      {paying && <PaySheet charge={paying} address={leaseAddress(l)} webApp={webApp} onClose={() => setPaying(null)} onDone={() => reload()} />}
      {person && <TenantSheet leaseId={id} onClose={() => setPerson(false)} />}
    </>
  );
}

/** Сторінка оренди: з квартири, зі списку, зі сповіщення чи з історії. До заїзду власникові її показує квартира. */
export function LeaseCard({
  id,
  webApp,
  nav,
  onBack,
  onLandlord,
}: {
  id: string;
  webApp: WebApp;
  nav: LeaseNav;
  onBack: () => void;
  /** До сторінки квартири: шлях до заїзду — там, і «Назад» із чинної оренди веде туди ж (ADR 0061). */
  onLandlord: (propertyId: string) => void;
}) {
  // Щойно були тут — сторінка одразу є.
  const [lease, setLease] = useState<Lease | null>(() => {
    const known = recall<Lease>(`lease:${id}`);
    return known && !onProperty(known) ? known : null;
  });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .lease(id)
      .then((l) => {
        if (onProperty(l)) onLandlord(l.property_id);
        else setLease(l);
      })
      .catch((e: unknown) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return (
    <Screen onBack={lease?.my_role === "landlord" && ["active", "ending"].includes(lease.status) ? () => onLandlord(lease.property_id) : onBack}>
      {error ? <p className="error">{error}</p> : lease ? <LeaseView id={id} webApp={webApp} nav={nav} onGone={onBack} /> : <div className="skeleton" style={{ height: 200 }} />}
    </Screen>
  );
}

/** Розділ оренди окремим екраном: «Платежі», «Договір» чи «Стан при заселенні» — і власнику, і орендарю. */
export function LeaseSectionScreen({
  id,
  section,
  webApp,
  nav,
  onBack,
}: {
  id: string;
  section: LeasePart;
  webApp: WebApp;
  nav: LeaseNav;
  onBack: () => void;
}) {
  const { data: l, error, set: setL, reload: read } = useLiveData<Lease>(useCallback(() => api.lease(id), [id]), null, `lease:${id}`);
  const reload = (lease?: Lease) => (lease ? setL(lease) : void read());
  return (
    // Розділ — аркуш: назва й адреса вже на ньому.
    <Screen onBack={onBack}>
      {error && <p className="error">{error}</p>}
      {l ? (
        <LeaseBody
          l={l}
          onChange={reload}
          section={section}
          webApp={webApp}
          onGone={onBack}
          onEdit={nav.onEdit}
          onInvite={(i) => nav.onInvite(id, i)}
          onChat={() => nav.onChat(id)}
          onListing={nav.onListing}
          onApplication={nav.onApplication}
          onMeters={() => nav.onMeters(id)}
        />
      ) : (
        !error && <div className="skeleton" style={{ height: 200 }} />
      )}
    </Screen>
  );
}

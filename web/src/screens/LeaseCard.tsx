// Оренда (BOT_FLOWS §7, ADR 0036). `LeaseView` — сама оренда очима орендаря: адреса, смуга оплати
// й рядки-розділи; вона ж — головна орендаря. `LeaseBody` — вміст: стан оформлення,
// оплати, договір з умовами й людьми; його ж показує об'єкт власника.

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { api, type ApplicationCard, type Charge, type ContractState, type Invite, type Lease, type LeaseOverview } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { confirm, type WebApp } from "../telegram";
import { chargeTitle, isFresh, markSeen, metersLine, money, paymentsLine, Rows, SectionRow, StateLine, Strip } from "../sections";
import { Avatar, Divider, errorText, formatDate, Screen } from "../ui";
import { AgreementSheet } from "./AgreementBar";
import { ContractBlock } from "./Contract";
import { ContactRow, WayRow } from "./Applications";
import { ApplicationPage, ContractPage, contractState, DealPath, KeysPage, leaseSides, payText, TermsPage, type PathPage } from "./DealPath";
import { leaseAddress, offerToKeep, TerminationBlock, termsLines } from "./Leases";
import { PaymentsBlock, PaySheet } from "./Payments";
import { dayOf } from "./ShowingDays";
import { ShowingOffer, ShowingRow } from "./Showings";

const k = (key: string) => t(key as TextKey);

// ------------------------------------------------------------ картка

export type LeaseSection = "main" | "payments" | "contract";

const SIGNING = ["draft", "awaiting_tenant", "awaiting_signatures"];

/** Шлях оренди ще триває: оформлюємо або договір підписано, а заїзд попереду (етап «Ключі»). */
export function onPath(l: Lease): boolean {
  return SIGNING.includes(l.status) || (l.status === "active" && l.start_date > dayOf(new Date()));
}

export function LeaseBody({
  l,
  onChange,
  section,
  webApp,
  onGone,
  onEdit,
  onInvite,
  onPropose,
  onApplication,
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
  onPropose: (lease: Lease) => void;
  /** Інша заявка — з календаря оглядів. */
  onApplication: (id: string) => void;
  /** Рядки розділів — між кроками й небезпечною кнопкою внизу. */
  children?: ReactNode;
}) {
  const [contract, setContract] = useState<ContractState | null>(null);
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<Lease | void>) {
    setBusy(true);
    setError(null);
    try {
      const r = await action();
      onChange(r ?? undefined);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const open = !["cancelled", "ended"].includes(l.status);
  const isLive = l.status === "active" || l.status === "ending";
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
  const editTerms = l.proposal ? undefined : l.can_edit ? () => onEdit(l) : needsMyAgreement ? () => onPropose(l) : undefined;

  // Заявка, з якої виросла оренда: перший аркуш, телефон і огляд до підписання.
  const appId = path && l.my_role !== "co_tenant" ? l.application_id : null;
  const { data: app, set: setApp, reload: reloadApp } = useLiveData<ApplicationCard>(
    useMemo(() => (appId ? () => api.application(appId) : null), [appId]),
  );
  // Під час підписання стан договору дає сам блок договору, після — питаємо раз.
  const keysOnly = path && !beforeActive && l.my_role !== "co_tenant";
  useEffect(() => {
    if (keysOnly) api.contract(l.id).then(setContract).catch(() => undefined);
  }, [keysOnly, l.id]);

  // ---------------------------------------------------------- шлях оренди (ADR 0043)
  // Одне речення — чиєї дії чекаємо; кнопки лише в того, чий зараз хід.
  const accept = (
    <button className="button" disabled={busy} onClick={() => run(() => api.acceptTerms(l.id))}>
      {t("ls_accept_terms")}
    </button>
  );

  const agreeing = !responsible ? (
    <>
      <StateLine text={t("ss_invite")}>{t("ss_invite_sub")}</StateLine>
      {l.my_role === "landlord" && (
        <button className="button secondary" disabled={busy} onClick={inviteResponsible}>
          {t("ls_invite_again")}
        </button>
      )}
    </>
  ) : needsMyAgreement ? (
    <>
      <StateLine text={t("ss_agree")} tone="action" />
      {accept}
    </>
  ) : proposalForMe ? (
    <>
      <StateLine text={t("ls_proposal_title")} tone="action" />
      <div className="buttons">
        <button
          className="button secondary"
          disabled={busy}
          onClick={async () => {
            if (!(await confirm(webApp, t("ls_proposal_decline_confirm")))) return;
            await run(() => api.respondProposal(l.id, false));
          }}
        >
          {t("ls_proposal_decline")}
        </button>
        <button
          className="button"
          disabled={busy}
          onClick={async () => {
            await run(() => api.respondProposal(l.id, true));
            // Власник погодив зміни орендаря — чи лишити їх умовами квартири (ADR 0027).
            await offerToKeep(webApp, l);
          }}
        >
          {t("ls_proposal_accept")}
        </button>
      </div>
    </>
  ) : landlordMustAgree ? (
    <>
      <StateLine text={t("ss_agree")} tone="action">
        {t("ls_landlord_agree_tip")}
      </StateLine>
      {accept}
    </>
  ) : (
    // Чекаємо на іншого: хто ще не відповів — видно на аркуші.
    <StateLine text={t(l.my_role === "landlord" ? "ss_wait_tenant" : l.my_role === "co_tenant" ? "ss_terms_co" : l.proposal ? "ss_wait_reply" : "ss_wait_landlord")} />
  );

  const signing = l.my_role === "co_tenant" ? { text: t("path_contract") } : contractState(contract);
  const pages: PathPage[] = [
    ...(l.application_id && l.my_role !== "co_tenant"
      ? [{ title: t("path_app"), body: app ? <ApplicationPage card={app} /> : <div className="skeleton" /> }]
      : []),
    {
      title: t("path_terms"),
      body: (
        <TermsPage
          now={l}
          next={l.proposal}
          pay={pay}
          sides={responsible ? leaseSides(l) : []}
          notes={[
            ...(l.members.some((m) => m.role === "co_tenant")
              ? [t("dp_co", { names: l.members.filter((m) => m.role === "co_tenant").map((m) => m.display_name).join(", ") })]
              : []),
            ...l.pending_invites.map((i) => t("ls_pending_invite", { role: k(`ls_member_${i.role}`), date: formatDate(i.expires_at) })),
          ]}
          onEdit={editTerms}
          onInviteCo={inviteCo}
        />
      ),
    },
    { title: t("path_contract"), body: <ContractPage l={l} contract={contract} onOpen={() => setSheet(true)} /> },
    { title: t("path_keys"), body: <KeysPage l={l} /> },
  ];
  const at = pages.length - (l.status === "awaiting_signatures" ? 2 : beforeActive ? 3 : 1);

  const main = (
    <>
      {path && (
        <>
          {app && <ShowingOffer card={app} onCard={setApp} onReload={() => void reloadApp()} />}
          <DealPath id={l.application_id ?? l.id} pages={pages} at={at}>
            {l.status === "awaiting_signatures" ? (
              <>
                <StateLine text={signing.text} tone={"tone" in signing ? signing.tone : undefined} />
                {l.my_role === "co_tenant" ? (
                  <p className="hint">{t("ls_wait_contract_tip")}</p>
                ) : (
                  <ContractBlock
                    key={`${l.id}:${l.status}`}
                    leaseId={l.id}
                    webApp={webApp}
                    heading={false}
                    onState={setContract}
                    onActivated={() => onChange()}
                  />
                )}
              </>
            ) : (
              beforeActive && <div className="path-act">{agreeing}</div>
            )}
          </DealPath>
          {app && (
            <Rows>
              <ShowingRow card={app} webApp={webApp} onCard={setApp} onReload={() => void reloadApp()} onApplication={(x) => x !== app.id && onApplication(x)} />
              <ContactRow card={app} />
              <WayRow card={app} />
            </Rows>
          )}
        </>
      )}
      {children}

      {l.my_role === "landlord" && l.can_edit && (
        <>
          <Divider />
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
        </>
      )}
      {l.my_role === "co_tenant" && beforeActive && (
        <>
          <Divider />
          {leave}
        </>
      )}
      {iAmResponsible && ["awaiting_tenant", "awaiting_signatures"].includes(l.status) && (
        <>
          <Divider />
          <button
            className="link danger"
            disabled={busy}
            onClick={declineLease}
          >
            {t("ls_decline")}
          </button>
        </>
      )}
      {!open && (
        <>
          <Divider />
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
        </>
      )}
    </>
  );

  // ---------------------------------------------------------- розділ «Договір»: умови
  const terms = (
    <>
      <section className="card">
        <h2>{t("ls_sec_money")}</h2>
        <dl className="facts-list">
          <div>
            <dt>{t("lf_rent")}</dt>
            <dd>{money(l.rent_amount)}</dd>
          </div>
          <div>
            <dt>{t("lf_due")}</dt>
            <dd>{t("lf_due_value", { day: String(l.rent_due_day) })}</dd>
          </div>
          {!!l.deposit_amount && (
            <div>
              <dt>{t("lf_deposit")}</dt>
              <dd>{money(l.deposit_amount)}</dd>
            </div>
          )}
          <div>
            <dt>{t("lf_pay")}</dt>
            <dd>{pay}</dd>
          </div>
          <div>
            <dt>{t("lf_period")}</dt>
            <dd>{t("ls_period", { from: formatDate(l.start_date), to: formatDate(l.end_date) })}</dd>
          </div>
        </dl>
      </section>
      <section className="card">
        <h2>{t("ls_terms_title")}</h2>
        <ul className="lines">
          {termsLines(l.terms).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>
      {responsible && (
        <button className="button secondary" onClick={() => setSheet(true)}>
          <Icon name="doc" size={20} />
          {t("ls_view_contract")}
        </button>
      )}
      {l.can_edit && (
        <button className="button secondary" onClick={() => onEdit(l)}>
          <Icon name="edit" size={20} />
          {t("ls_edit")}
        </button>
      )}
    </>
  );

  // ---------------------------------------------------------- розділ «Договір»: люди
  const people = (
    <>
      <section className="card">
        <h2>{t("ls_sec_people")}</h2>
        {l.members.map((m) => (
          <div key={m.user_id} className="person">
            <Avatar userId={m.user_id} name={m.display_name} size={40} />
            <span className="person-body">
              <b>{m.display_name}</b>
              <span className="hint small">{k(`ls_member_${m.role}`)}</span>
            </span>
          </div>
        ))}
        {l.pending_invites.map((i) => (
          <p key={i.role} className="hint small">
            {t("ls_pending_invite", { role: k(`ls_member_${i.role}`), date: formatDate(i.expires_at) })}
          </p>
        ))}
      </section>
      {l.my_role === "landlord" && open && !responsible && (
        <button className="button secondary" disabled={busy} onClick={inviteResponsible}>
          {t("ls_invite_again")}
        </button>
      )}
      {inviteCo && (
        <button
          className="button secondary"
          disabled={busy}
          onClick={inviteCo}
        >
          <Icon name="plus" size={20} />
          {t("ls_invite_co")}
        </button>
      )}
      {l.my_role === "co_tenant" && open && (
        <>
          <Divider />
          {leave}
        </>
      )}
    </>
  );

  return (
    <>
      {error && <p className="error">{error}</p>}
      {section === "main" && main}
      {section === "payments" && <PaymentsBlock leaseId={l.id} address={leaseAddress(l)} webApp={webApp} live={isLive} />}
      {section === "contract" && (
        <>
          {isLive && l.my_role !== "co_tenant" && (
            <ContractBlock key={`${l.id}:${l.status}`} leaseId={l.id} webApp={webApp} onState={setContract} onActivated={() => undefined} />
          )}
          {terms}
          {people}
          {isLive && l.my_role !== "co_tenant" && <TerminationBlock l={l} webApp={webApp} busy={busy} run={run} />}
        </>
      )}
      {sheet && <AgreementSheet lease={l} contract={contract} termsLines={termsLines} webApp={webApp} onClose={() => setSheet(false)} />}
    </>
  );
}

// ------------------------------------------------------------ оренда очима орендаря

export type LeaseNav = {
  onChat: (leaseId: string) => void;
  onMeters: (leaseId: string) => void;
  onSection: (leaseId: string, section: "payments" | "contract") => void;
  onEdit: (lease: Lease) => void;
  onInvite: (leaseId: string, invite: Invite) => void;
  onPropose: (lease: Lease) => void;
  onApplication: (id: string) => void;
};

/** Коротко під адресою: до якого дня оренда або на якому вона етапі. */
function leaseLead(l: Lease): string {
  const date = formatDate(l.termination?.date ?? l.end_date);
  const lead =
    l.status === "active"
      ? t("lv_until", { date })
      : l.status === "ending"
        ? t("lv_ending", { date })
        : l.status === "ended"
          ? t("lv_ended", { date })
          : l.status === "cancelled"
            ? t("lv_cancelled")
            : t("home_st_signing");
  return l.my_role === "co_tenant" ? t("lv_co_tenant", { lead }) : lead;
}

export function LeaseView({ id, webApp, nav, onGone }: { id: string; webApp: WebApp; nav: LeaseNav; onGone: () => void }) {
  const { data: l, error: failed, set: setL, reload: reloadLease } = useLiveData<Lease>(useCallback(() => api.lease(id), [id]));
  const { data: ov, reload: reloadOv } = useLiveData<LeaseOverview>(useCallback(() => api.leaseOverview(id), [id]));
  const [paying, setPaying] = useState<Charge | null>(null);

  const reload = useCallback(
    (lease?: Lease) => {
      if (lease) setL(lease);
      else void reloadLease();
      void reloadOv();
    },
    [setL, reloadLease, reloadOv],
  );

  if (!l) return failed ? <p className="error">{failed}</p> : <div className="skeleton" style={{ height: 200 }} />;

  const who = l.my_role === "landlord" ? "landlord" : "tenant";
  const live = l.status === "active" || l.status === "ending";
  const ended = l.status === "ended";
  // До активації розділів немає: усе — на аркушах шляху.
  const signing = SIGNING.includes(l.status);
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
  const metersRow = opens("meters", "1", () => nav.onMeters(id));

  return (
    <>
      <h1 className="page-title address">{leaseAddress(l)}</h1>
      {/* Поки оформлюємо — стан каже рядок під аркушем, двічі не пишемо. */}
      {(!signing || l.my_role === "co_tenant") && <p className="page-lead">{leaseLead(l)}</p>}
      {failed && <p className="error">{failed}</p>}
      {charge && (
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
        onPropose={nav.onPropose}
        onApplication={nav.onApplication}
      >
        <Rows>
            {(live || ended) && (
              <SectionRow
                icon="wallet"
                label={t("pay_section")}
                line={ended ? null : paymentsLine(life, who)}
                {...payRow}
                mark={!!paid && payRow.mark}
              />
            )}
            {l.status !== "cancelled" && (
              <SectionRow
                icon="chat"
                label={t(who === "tenant" ? "row_chat_landlord" : "ls_tab_chat")}
                mark={l.unread}
                onClick={() => nav.onChat(id)}
              />
            )}
            {(live || ended) && (
              <SectionRow
                icon="meter"
                label={t("mt_open")}
                line={ended ? null : metersLine(life)}
                {...metersRow}
                mark={metersRow.mark || !!life?.meters_due}
              />
            )}
            {!signing && (
              <SectionRow
                icon="doc"
                label={t("ls_tab_contract")}
                {...opens("contract", life?.contract_signed_at ?? "1", () => nav.onSection(id, "contract"))}
              />
            )}
        </Rows>
      </LeaseBody>
      {paying && <PaySheet charge={paying} address={leaseAddress(l)} webApp={webApp} onClose={() => setPaying(null)} onDone={() => reload()} />}
    </>
  );
}

/** Сторінка оренди: зі списку, зі сповіщення чи з історії. Живу оренду власника показує об'єкт. */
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
  /** Власник живої оренди бачить її на сторінці квартири (ADR 0023). */
  onLandlord: (propertyId: string) => void;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .lease(id)
      .then((l) => {
        if (l.my_role === "landlord" && !["cancelled", "ended"].includes(l.status)) onLandlord(l.property_id);
        else setReady(true);
      })
      .catch((e: unknown) => setError(errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return (
    <Screen onBack={onBack}>
      {error ? <p className="error">{error}</p> : ready ? <LeaseView id={id} webApp={webApp} nav={nav} onGone={onBack} /> : <div className="skeleton" style={{ height: 200 }} />}
    </Screen>
  );
}

/** Розділ оренди окремим екраном: «Оплати» чи «Договір» — і власнику, і орендарю. */
export function LeaseSectionScreen({
  id,
  section,
  webApp,
  nav,
  onBack,
}: {
  id: string;
  section: "payments" | "contract";
  webApp: WebApp;
  nav: LeaseNav;
  onBack: () => void;
}) {
  const { data: l, error, set: setL, reload: read } = useLiveData<Lease>(useCallback(() => api.lease(id), [id]));
  const reload = (lease?: Lease) => (lease ? setL(lease) : void read());
  const title = t(section === "payments" ? "pay_section" : "ls_tab_contract");
  return (
    <Screen onBack={onBack} title={title} subtitle={l ? leaseAddress(l) : undefined}>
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
          onPropose={nav.onPropose}
          onApplication={nav.onApplication}
        />
      ) : (
        !error && <div className="skeleton" style={{ height: 200 }} />
      )}
    </Screen>
  );
}

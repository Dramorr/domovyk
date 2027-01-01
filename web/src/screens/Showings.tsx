// Огляди (M6.5, BOT_FLOWS §6, FR-APP-4, FR-APP-5, ADR 0022, 0040, 0043). Власник відкриває години
// в календарі; погоджений орендар займає вільну або пропонує свою. Огляд не етап: він доступний від
// погодження заявки до підписання договору. Після огляду обидва кажуть, чи він відбувся.

import { useCallback, useEffect, useState } from "react";

import { api, type ApplicationCard, type ShowingAnswer, type ShowingCalendar, type ShowingsBoard } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { DualSlider, Slider } from "../range";
import { FoldRow, StateLine, type Line } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { errorReason, errorText, Sheet, SheetHead, toast } from "../ui";
import { canPick, DayGrid, type DayMark, dayOf, dayTitle, formatSlot, hourOf } from "./ShowingDays";

const k = (key: string, vars?: Record<string, string>) => t(key as TextKey, vars);

const ANSWERS: ShowingAnswer[] = ["done", "no_show", "moved"];

const ERRORS: Record<string, TextKey> = {
  too_soon: "sh_err_too_soon",
  too_far: "sh_err_too_far",
  full: "sh_err_full",
  proposal_changed: "sh_err_changed",
  past: "sh_err_started",
  started: "sh_err_started",
};

function slotError(e: unknown): string {
  const key = ERRORS[errorReason(e) ?? ""];
  return key ? t(key) : errorText(e);
}

function markDays(items: { starts_at: string; mark: DayMark }[]): Map<string, DayMark> {
  const days = new Map<string, DayMark>();
  for (const x of items) days.set(dayOf(x.starts_at), { ...days.get(dayOf(x.starts_at)), ...x.mark });
  return days;
}

const DAY_FROM = "10:00";
const DAY_TO = "18:00";

/** Де стоїть година на повзунку: вона сама або найближча пізніша. */
function indexOf(hours: string[], hour: string): number {
  const i = hours.findIndex((h) => h >= hour);
  return i < 0 ? hours.length - 1 : i;
}

/** Межі дня: від першої відкритої години до останньої; ще нічого не відкрито — 10:00–18:00. */
function dayRange(hours: string[], slots: { starts_at: string }[]): [number, number] {
  const open = slots.map((s) => hourOf(s.starts_at)).sort();
  return [indexOf(hours, open[0] ?? DAY_FROM), indexOf(hours, open[open.length - 1] ?? DAY_TO)];
}

// ---------------------------------------------------------------- власник: календар

type LandlordProps = {
  propertyId: string;
  webApp: WebApp;
  onApplication: (id: string) => void;
  /** Змінився запис чи пропозиція — решту екрана треба перечитати. */
  onChange: () => void;
};

type LiveBoard = { data: ShowingsBoard | null; set: (b: ShowingsBoard) => void; reload: () => Promise<void> };

function useBoard(propertyId: string): LiveBoard {
  return useLiveData<ShowingsBoard>(useCallback(() => api.showingsBoard(propertyId), [propertyId]), null, `board:${propertyId}`);
}

/** Рядок «Огляди» на сторінці квартири: календар розгортається тут же. Найближче каже згорнутий рядок. */
export function ShowingsRow({ next, proposals, ...props }: LandlordProps & { next?: string | null; proposals: number }) {
  // Вантажимо ще до дотику: календар розгортається одразу готовий, на всю свою висоту.
  const board = useBoard(props.propertyId);
  const line: Line | null =
    proposals > 0 ? { text: t("row_app_proposal"), tone: "action" } : next ? { text: k("row_app_showing", { when: formatSlot(next) }) } : null;
  return (
    <FoldRow icon="calendar" label={t("sh_section")} line={line}>
      <LandlordCalendar {...props} board={board} />
    </FoldRow>
  );
}

function OwnCalendar(props: LandlordProps) {
  return <LandlordCalendar {...props} board={useBoard(props.propertyId)} />;
}

function LandlordCalendar({ propertyId, webApp, onApplication, onChange, board: { data: board, set: setBoard, reload } }: LandlordProps & { board: LiveBoard }) {
  const [day, setDay] = useState<string | null>(null);

  if (!board) return <div className="skeleton" style={{ height: 210 }} />;
  if (!board.can_add) return null;

  const marks = markDays([
    ...board.slots.map((s) => ({ starts_at: s.starts_at, mark: s.booked.length > 0 ? { busy: true } : { open: true } })),
    ...board.proposals.map((p) => ({ starts_at: p.starts_at, mark: { offer: true } })),
  ]);

  async function setGroup(group: boolean) {
    if (board) setBoard({ ...board, group });
    try {
      setBoard(await api.setGroupShowings(propertyId, group));
    } catch (e) {
      toast(errorText(e));
      void reload();
    }
  }

  return (
    <>
      <DayGrid rules={board} marks={marks} onPick={setDay} />
      {board.slots.length === 0 && board.proposals.length === 0 && <p className="hint">{t("sh_empty_landlord")}</p>}
      <label className="switch-row cal-switch">
        <span>{t("sh_group")}</span>
        <input type="checkbox" checked={board.group} onChange={(e) => void setGroup(e.target.checked)} />
        <span className="switch" aria-hidden="true" />
      </label>
      {day && (
        <LandlordDay
          board={board}
          day={day}
          propertyId={propertyId}
          webApp={webApp}
          onBoard={setBoard}
          onReload={reload}
          onPeople={onChange}
          onApplication={onApplication}
          onClose={() => setDay(null)}
        />
      )}
    </>
  );
}

function LandlordDay({
  board,
  day,
  propertyId,
  webApp,
  onBoard,
  onReload,
  onPeople,
  onApplication,
  onClose,
}: {
  board: ShowingsBoard;
  day: string;
  propertyId: string;
  webApp: WebApp;
  onBoard: (b: ShowingsBoard) => void;
  onReload: () => Promise<void>;
  onPeople: () => void;
  onApplication: (id: string) => void;
  onClose: () => void;
}) {
  const slots = board.slots.filter((s) => dayOf(s.starts_at) === day);
  const proposals = board.proposals.filter((p) => dayOf(p.starts_at) === day);
  const hours = board.hours.filter((h) => canPick(board, day, h));
  const [range, setRange] = useState(() => dayRange(hours, slots));
  const [busy, setBusy] = useState(false);

  async function save(close: () => void, first: string | null, last: string | null) {
    // Час огляду могли відкрити й поза сіткою — межі порівнюємо як текст «18:00».
    const lost = slots.some((s) => s.booked.length > 0 && (!first || !last || hourOf(s.starts_at) < first || hourOf(s.starts_at) > last));
    if (lost && !(await confirm(webApp, t("sh_close_confirm")))) return;
    setBusy(true);
    try {
      onBoard(await api.setShowingDay(propertyId, { day, first, last }));
      if (lost) onPeople();
      close();
    } catch (e) {
      toast(slotError(e));
      await onReload();
      setBusy(false);
    }
  }

  async function answer(id: string, startsAt: string, accept: boolean) {
    setBusy(true);
    try {
      await api.answerProposal(id, startsAt, accept);
      onPeople();
    } catch (e) {
      toast(slotError(e));
    }
    await onReload();
    setBusy(false);
  }

  async function cancel(id: string) {
    if (!(await confirm(webApp, t("sh_cancel_confirm")))) return;
    setBusy(true);
    try {
      await api.cancelShowing(id);
      onPeople();
    } catch (e) {
      toast(slotError(e));
    }
    await onReload();
    setBusy(false);
  }

  return (
    <Sheet label={dayTitle(day)} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={dayTitle(day)} onClose={close} />
          {proposals.map((p) => (
            <div key={p.application_id} className="cal-offer">
              <PersonRow hour={hourOf(p.starts_at)} name={p.display_name} note={t("sh_proposes")} onClick={() => onApplication(p.application_id)} />
              <ProposalButtons busy={busy} onAnswer={(ok) => void answer(p.application_id, p.starts_at, ok)} />
            </div>
          ))}
          {slots.flatMap((s) =>
            s.booked.map((b) => (
              <div key={b.application_id} className="cal-booked">
                <PersonRow hour={hourOf(s.starts_at)} name={b.display_name} onClick={() => onApplication(b.application_id)} />
                {new Date(s.starts_at) > new Date() && (
                  <button
                    type="button"
                    className="link danger"
                    aria-label={t("sh_cancel_one")}
                    disabled={busy}
                    onClick={() => void cancel(b.application_id)}
                  >
                    {t("cancel")}
                  </button>
                )}
              </div>
            )),
          )}
          {hours.length > 0 && (
            <>
              <h3 className="hour-title range-title">
                {t("sh_hours")}
                <output>
                  {hours[range[0]]} – {hours[range[1]]}
                </output>
              </h3>
              <DualSlider min={0} max={hours.length - 1} value={range} labels={[t("sh_first"), t("sh_last")]} text={(i) => hours[i] ?? ""} onChange={setRange} />
            </>
          )}
          <div className="buttons">
            {slots.length > 0 && (
              <button type="button" className="button danger" disabled={busy} onClick={() => void save(close, null, null)}>
                {t("sh_close_day")}
              </button>
            )}
            {hours.length > 0 && (
              <button type="button" className="button" disabled={busy} onClick={() => void save(close, hours[range[0]] ?? null, hours[range[1]] ?? null)}>
                {t("save")}
              </button>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}

/** «18:00 Остап» — тап відкриває заявку. */
function PersonRow({ hour, name, note, onClick }: { hour: string; name: string; note?: string; onClick: () => void }) {
  return (
    <button type="button" className="sec-row" onClick={onClick}>
      <b className="cal-hour">{hour}</b>
      <span className="sec-body">
        <span className="sec-label">{name}</span>
        {note && <span className="sec-line tone-action">{note}</span>}
      </span>
      <span className="sec-chevron">
        <Icon name="chevron" size={18} />
      </span>
    </button>
  );
}

function ProposalButtons({ busy, onAnswer }: { busy: boolean; onAnswer: (accept: boolean) => void }) {
  return (
    <div className="buttons">
      <button type="button" className="button secondary" disabled={busy} onClick={() => onAnswer(false)}>
        {t("sh_reject")}
      </button>
      <button type="button" className="button" disabled={busy} onClick={() => onAnswer(true)}>
        {t("ap_approve")}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------- обидва: заявка

/** Дія з оглядом: оновлює картку, а помилку каже коротко й перечитує екран. */
function useShowingAction(onCard: (c: ApplicationCard) => void, onReload: () => void) {
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<ApplicationCard>): Promise<boolean> {
    setBusy(true);
    try {
      onCard(await action());
      return true;
    } catch (e) {
      toast(slotError(e));
      onReload();
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

type CardProps = { card: ApplicationCard; onCard: (c: ApplicationCard) => void; onReload: () => void };

/** Вгорі сторінки: орендар пропонує час або пора сказати, як пройшов огляд. */
export function ShowingAsk({ card, onCard, onReload }: CardProps) {
  const { busy, run } = useShowingAction(onCard, onReload);
  const offer = card.my_role === "landlord" ? card.proposed_at : null;
  if (!card.can_view) return null;
  if (offer)
    return (
      <section className="ask">
        <StateLine text={t("sh_offer_title")} tone="action">
          {formatSlot(offer)}
        </StateLine>
        <ProposalButtons busy={busy} onAnswer={(ok) => void run(() => api.answerProposal(card.id, offer, ok))} />
      </section>
    );
  if (!card.showing?.can_answer) return null;
  return (
    <section className="ask">
      <StateLine text={t("sh_how_was_it")} tone="action">
        {formatSlot(card.showing.starts_at)}
      </StateLine>
      <div className="answer-list">
        {ANSWERS.map((a) => (
          <button key={a} className={a === "done" ? "button" : "button secondary"} disabled={busy} onClick={() => void run(() => api.answerShowing(card.id, a))}>
            {k(`sh_answer_${a}`)}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Клітинка «Огляд» на аркуші: коли він призначений — дата й час. */
export function showingCell(card: ApplicationCard): { label: string; name?: string } | null {
  if (!card.can_view) return null;
  if (!card.showing) return { label: t("sh_card_title") };
  const at = card.showing.starts_at;
  const date = new Date(at).toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit" });
  return { label: `${date}, ${hourOf(at)}`, name: `${t("sh_card_title")}: ${formatSlot(at)}` };
}

/** Шторка «Огляд»: коли він і календар. */
export function ShowingSheet({ card, webApp, onCard, onReload, onApplication, onClose }: CardProps & { webApp: WebApp; onApplication: (id: string) => void; onClose: () => void }) {
  const { run } = useShowingAction(onCard, onReload);
  const landlord = card.my_role === "landlord";
  const sh = card.showing;
  const was = card.status === "showing_done";
  const line =
    !landlord && card.proposed_at
      ? `${formatSlot(card.proposed_at)}. ${t("ap_wait_landlord")}`
      : sh
        ? was
          ? k("sh_was", { when: formatSlot(sh.starts_at) })
          : formatSlot(sh.starts_at)
        : null;
  return (
    <Sheet label={t("sh_card_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("sh_card_title")} onClose={close} />
          {line && <p className="hint">{line}</p>}
          {sh?.my_answer && !was && <p className="hint small">{k("sh_answered", { answer: k(`sh_answer_${sh.my_answer}`) })}</p>}
          {landlord ? (
            <OwnCalendar propertyId={card.listing.property_id} webApp={webApp} onApplication={onApplication} onChange={onReload} />
          ) : (
            card.can_book && <TenantCalendar card={card} webApp={webApp} run={run} />
          )}
        </>
      )}
    </Sheet>
  );
}

function TenantCalendar({ card, webApp, run }: { card: ApplicationCard; webApp: WebApp; run: (action: () => Promise<ApplicationCard>) => Promise<boolean> }) {
  const [day, setDay] = useState<string | null>(null);
  const { data, error, reload } = useLiveData<ShowingCalendar>(useCallback(() => api.showingCalendar(card.id), [card.id]));

  // Запис чи пропозиція змінюють зайняті години.
  useEffect(() => void reload(), [reload, card.showing?.slot_id, card.proposed_at]);

  if (!data) return error ? <p className="error">{error}</p> : <div className="skeleton" style={{ height: 210 }} />;

  const marks = markDays([
    ...data.slots.filter((s) => s.free || s.mine).map((s) => ({ starts_at: s.starts_at, mark: s.mine ? { busy: true } : { open: true } })),
    ...(card.proposed_at ? [{ starts_at: card.proposed_at, mark: { asked: true } }] : []),
  ]);
  return (
    <>
      <DayGrid rules={data} marks={marks} onPick={setDay} />
      {!data.slots.some((s) => s.free) && <p className="hint">{t("sh_no_slots")}</p>}
      {day && <TenantDay data={data} card={card} day={day} webApp={webApp} run={run} onClose={() => setDay(null)} />}
    </>
  );
}

function TenantDay({
  data,
  card,
  day,
  webApp,
  run,
  onClose,
}: {
  data: ShowingCalendar;
  card: ApplicationCard;
  day: string;
  webApp: WebApp;
  run: (action: () => Promise<ApplicationCard>) => Promise<boolean>;
  onClose: () => void;
}) {
  const slots = data.slots.filter((s) => dayOf(s.starts_at) === day);
  const at = (hour: string | null) => slots.find((s) => hourOf(s.starts_at) === hour);
  const free = slots.filter((s) => s.free && !s.mine).map((s) => hourOf(s.starts_at));
  const hours = data.hours.filter((h) => canPick(data, day, h));
  const asked = card.proposed_at && dayOf(card.proposed_at) === day ? hourOf(card.proposed_at) : null;
  const start = hours[indexOf(hours, asked ?? DAY_TO)] ?? null;
  // Вільних годин немає — одразу повзунок зі своїм часом.
  const [other, setOther] = useState(free.length === 0);
  const [picked, setPicked] = useState<string | null>(free.length === 0 ? start : null);
  const [busy, setBusy] = useState(false);
  const slot = at(picked);
  const taken = !!slot && (slot.mine || !slot.free);
  const booked = card.can_cancel_showing && !!card.showing && dayOf(card.showing.starts_at) === day;

  async function act(close: () => void, action: () => Promise<ApplicationCard>) {
    setBusy(true);
    const ok = await run(action);
    setBusy(false);
    if (ok) close();
  }

  return (
    <Sheet label={dayTitle(day)} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={dayTitle(day)} onClose={close} />
          {free.length > 0 && (
            <>
              <h3 className="hour-title">{t("sh_free")}</h3>
              <div className="hour-grid">
                {free.map((hour) => (
                  <button key={hour} type="button" className={`hour${picked === hour ? " on" : ""}`} aria-pressed={picked === hour} onClick={() => setPicked(hour)}>
                    {hour}
                  </button>
                ))}
              </div>
            </>
          )}
          {hours.length > 0 &&
            (other ? (
              <>
                <h3 className="hour-title range-title">
                  {t("sh_other")}
                  <output>{picked ?? start}</output>
                </h3>
                <Slider min={0} max={hours.length - 1} value={indexOf(hours, picked ?? start ?? "")} label={t("sh_other")} text={(i) => hours[i] ?? ""} onChange={(i) => setPicked(hours[i] ?? null)} />
              </>
            ) : (
              <button
                type="button"
                className="link hour-other"
                onClick={() => {
                  setOther(true);
                  setPicked(start);
                }}
              >
                {t("sh_other")}
              </button>
            ))}
          <div className="buttons">
            {(asked || booked) && (
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={async () => {
                  if (asked) return act(close, () => api.withdrawProposal(card.id));
                  if (await confirm(webApp, t("sh_cancel_confirm"))) await act(close, () => api.cancelShowing(card.id));
                }}
              >
                {t(asked ? "sh_withdraw" : "sh_cant_come")}
              </button>
            )}
            {hours.length > 0 && (
              <button
                type="button"
                className="button"
                disabled={!picked || taken || busy || picked === asked}
                onClick={() => picked && void act(close, () => (slot ? api.bookShowing(card.id, slot.id) : api.proposeShowing(card.id, { day, start: picked })))}
              >
                {!picked ? t("sh_choose") : slot?.mine ? t("sh_yours") : taken ? t("sh_taken") : k(slot ? "sh_book" : "sh_propose", { time: picked })}
              </button>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}

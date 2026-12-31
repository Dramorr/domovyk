// Стопка нових заявок (FR-APP-2, ADR 0044, 0045): власник гортає аркуші й відповідає просто на заявці.
// Свайп лише гортає, рішення — тільки рядком дій. Погодив останню — далі її умови (ADR 0047).

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { api, type Application, type ApplicationCard, type DeclineReason } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useOnline } from "../live";
import { useStackHeight } from "../stackHeight";
import { pulled, useSwipe } from "../swipe";
import { errorText, Sheet, SheetHead } from "../ui";
import { writeSheet } from "../writing";
import { AllApplications } from "./AllApplications";
import { LIVE_APPLICATIONS } from "./applicationState";
import { applicationHead, applicationKind, ApplicationPage, applicationSides, useDeskTint } from "./DealPath";
import { INK_MS, OnlineContext, PaperHead } from "./Paper";

const REASONS: DeclineReason[] = ["rented", "terms", "other"];
const FLY_MS = 380;

const pause = (ms: number) => new Promise((done) => window.setTimeout(done, ms));

/** Причина стоїть і всередині речення, і окремою кнопкою. */
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Шторка «Причина відмови»: обрав — вона закривається, а відмова з'являється на аркуші. */
export function DeclineSheet({ onPick, onClose }: { onPick: (reason: DeclineReason) => void; onClose: () => void }) {
  const [picked, setPicked] = useState(false);
  return (
    <Sheet label={t("ap_decline_title")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("ap_decline_title")} onClose={close} />
          <p className="hint small">{t("ap_decline_hint")}</p>
          {REASONS.map((r) => (
            <button
              key={r}
              className="button secondary"
              disabled={picked}
              onClick={() => {
                setPicked(true);
                close();
                onPick(r);
              }}
            >
              {capitalize(t(`ap_reason_${r}` as TextKey))}
            </button>
          ))}
        </>
      )}
    </Sheet>
  );
}

/** Нові заявки: першими ті, на які раніше спливає час відповісти. */
export function freshApplications(items: Application[], held?: string): Application[] {
  return items
    .filter((x) => x.status === "pending" || x.id === held)
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at) || a.id.localeCompare(b.id));
}

export function ApplicationStack({
  items,
  onCard,
  onSeen,
  onOpen,
  onEmpty,
}: {
  /** Усі заявки квартири: нові відбираємо самі. */
  items: Application[];
  /** Відповіли — заявка вже не нова. */
  onCard: (card: ApplicationCard) => void;
  onSeen: (id: string) => void;
  /** Сторінка заявки: погодили останню нову — її умови; або обрали іншу у «Всіх заявках». */
  onOpen: (id: string) => void;
  /** Аркушів не лишилось. */
  onEmpty: () => void;
}) {
  // Заявка, на яку саме відповідають: лишається в стопці, доки аркуш не відлетить.
  const [held, setHeld] = useState<Application | null>(null);
  const people = freshApplications(items, held?.id);
  const latest = useRef(people);
  latest.current = people;
  const [cur, setCur] = useState<string | null>(null);
  const [fly, setFly] = useState<{ dir: 1 | -1; to: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const top = useRef<HTMLElement | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const empty = people.length === 0;
  const emptied = useRef(onEmpty);
  emptied.current = onEmpty;
  useEffect(() => {
    if (empty) emptied.current();
  }, [empty]);

  const at = Math.max(0, people.findIndex((x) => x.id === cur));
  const item = people[at];
  const locked = busy || !!fly;
  const turn = (dir: 1 | -1) => {
    const to = people[at + dir];
    if (to && !locked) void leave(dir, to.id);
  };
  const { dir, handlers } = useSwipe({ next: !locked && at < people.length - 1, prev: !locked && at > 0 }, () => ({ el: top.current, at: pulled }), turn);

  // Аркуш побачили — орендареві «Переглянув».
  const unseen = item && !item.viewed ? item.id : null;
  const seen = useRef(onSeen);
  seen.current = onSeen;
  useEffect(() => {
    const el = top.current;
    if (!unseen || !el) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        watch.disconnect();
        api
          .application(unseen)
          .then(() => seen.current(unseen))
          .catch(() => undefined);
      },
      { threshold: 0.5 },
    );
    watch.observe(el);
    return () => watch.disconnect();
  }, [unseen]);

  // Аркуш, що зверху (або вже відкривається під тим, що відлітає): уперше — пишеться на очах.
  const front = fly ? fly.to : item?.id;
  const stack = useStackHeight(front ?? "", FLY_MS);
  const written = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (!front || written.current.has(front)) return;
    // Перший аркуш стопки вже лежить написаний.
    const first = written.current.size === 0;
    written.current.add(front);
    const sheet = stack.current?.querySelector<HTMLElement>(`[data-id="${front}"]`);
    if (!first && sheet) writeSheet(sheet);
  }, [front, stack]);

  useDeskTint();
  const id = item?.id;
  const online = useOnline(useMemo(() => (id ? () => api.applicationOnline(id) : null), [id]));

  if (!item) return null;

  async function leave(dir: 1 | -1, to: string | null) {
    setError(null);
    setFly({ dir, to });
    await pause(FLY_MS);
    setCur(to);
    setFly(null);
  }

  async function decide(status: "approved" | "declined", action: () => Promise<ApplicationCard>) {
    if (!item) return;
    setBusy(true);
    setError(null);
    setHeld(item);
    try {
      const card = await action();
      setHeld({ ...item, status });
      await pause(INK_MS);
      if (!alive.current) return;
      if (status === "approved" && latest.current.every((x) => x.id === item.id)) return onOpen(item.id);
      await leave(1, (people[at + 1] ?? people[at - 1])?.id ?? null);
      onCard(card);
    } catch (e) {
      setError(errorText(e));
    }
    setHeld(null);
    setBusy(false);
  }

  // Під верхнім — той, до якого гортають: написаний, якщо його вже бачили, інакше чистий аркуш.
  const under = fly ? people.find((x) => x.id === fly.to) : people[dir === -1 ? at - 1 : at + 1];
  const sheet = (x: Application, onTop: boolean) => {
    const place = onTop ? (fly ? " off" : "") : fly ? "" : ` next${dir && written.current.has(x.id) ? " seen-under" : ""}`;
    const away = onTop && fly ? `translateX(calc(${-fly.dir * 100}% - ${fly.dir * 13}px)) rotate(${-fly.dir * 2}deg)` : undefined;
    const shown = held?.id === x.id ? held : x;
    return (
      <article
        key={x.id}
        data-id={x.id}
        ref={(el) => {
          if (onTop) top.current = el;
          if (el) el.inert = !onTop;
        }}
        className={`path-sheet heap${place}`}
        style={{ zIndex: onTop ? 2 : 1, transform: away }}
      >
        <PaperHead {...applicationHead(x, () => undefined)} kind={applicationKind(x)} />
        <ApplicationPage
          card={x}
          busy={locked}
          sides={applicationSides(shown, {
            approve: () => void decide("approved", () => api.approveApplication(x.id)),
            decline: () => setDeclining(true),
          })}
        />
      </article>
    );
  };

  return (
    <OnlineContext.Provider value={online ? "tenant" : null}>
      <section className="path-desk heap">
        <div ref={stack} className="path-stack" {...handlers}>
          {people.length > 2 && <span className="path-sheet far" aria-hidden />}
          {/* У мережі — той, чий аркуш зверху; про наступного ще не знаємо. */}
          {under && <OnlineContext.Provider value={null}>{sheet(under, false)}</OnlineContext.Provider>}
          {sheet(item, true)}
        </div>
        {people.length > 1 && (
          <div className="heap-count">
            <button type="button" className="prev" aria-label={t("ap_prev")} disabled={locked || at === 0} onClick={() => turn(-1)}>
              <Icon name="chevron" size={22} />
            </button>
            <span aria-live="polite">{t("ap_n_of", { n: String(at + 1), of: String(people.length) })}</span>
            <button type="button" aria-label={t("ap_next")} disabled={locked || at === people.length - 1} onClick={() => turn(1)}>
              <Icon name="chevron" size={22} />
            </button>
          </div>
        )}
      </section>
      <AllApplications
        items={items.filter((x) => LIVE_APPLICATIONS.has(x.status) || x.signing)}
        current={item.id}
        onOpen={(x) => (people.some((p) => p.id === x) ? setCur(x) : onOpen(x))}
      />
      {error && <p className="error">{error}</p>}
      {declining && (
        <DeclineSheet onPick={(reason) => void decide("declined", () => api.declineApplication(item.id, reason))} onClose={() => setDeclining(false)} />
      )}
    </OnlineContext.Provider>
  );
}

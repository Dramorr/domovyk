// «Як тут усе працює» (ADR 0062): Wi-Fi, смітники, домофон, котел. Власник заповнює на сторінці квартири,
// орендар читає на аркуші оренди й копіює коди тапом.

import { useCallback, useEffect, useRef, useState } from "react";

import { api, type Guide, type GuideItem, type GuideTopic } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLiveData } from "../live";
import { FoldRow } from "../sections";
import { confirm, type WebApp } from "../telegram";
import { errorText, Field, Sheet, SheetHead, toast } from "../ui";
import { copy } from "./Payments";

const k = (key: string) => t(key as TextKey);

// Теми, коди й межі — як у domain/guide.py.
const TOPICS: GuideTopic[] = ["wifi", "entrance", "trash", "water", "heating", "electricity", "appliances", "parking", "contacts", "other"];
const WITH_CODE: GuideTopic[] = ["wifi", "entrance", "trash", "parking", "other"];
const TEXT_MAX = 500;
const CODE_MAX = 64;
const TITLE_MAX = 60;
const ITEMS_MAX = 20;

/** Назви мереж і паролі телефон не виправляє й не пропонує зберегти як вхід. */
const RAW = { autoComplete: "off", autoCorrect: "off", autoCapitalize: "none", spellCheck: false } as const;

const nameOf = (x: GuideItem) => (x.topic === "other" && x.title) || k(`gd_topic_${x.topic}`);

const same = (a: GuideItem, b: GuideItem) =>
  a.topic === b.topic && (a.title ?? "") === (b.title ?? "") && (a.text ?? "") === (b.text ?? "") && (a.code ?? "") === (b.code ?? "");

/** Заповнені пункти: назва, текст, код окремою кнопкою — тап копіює. */
export function GuideFacts({ items }: { items: GuideItem[] }) {
  const copyCode = async (code: string) => {
    const ok = await copy(code);
    toast(t(ok ? "pay_copied" : "gd_copy_failed"), !ok);
  };
  return (
    <ul className="gd-list">
      {items.map((x, i) => (
        <li key={i} className="gd-item">
          <span className="gd-name">{nameOf(x)}</span>
          {x.text && <span className="gd-text">{x.text}</span>}
          {x.code && (
            <button type="button" className="gd-code" onClick={() => void copyCode(x.code!)}>
              <b>{x.code}</b>
              <span>{t("pay_copy")}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------ власник

/** Пункт у шторці: наявний або нова тема. */
type Editing = { topic: GuideTopic; item: GuideItem | null };

/** Що вже надсилали з цієї шторки: null — прибрати. Спроба могла дійти, хоч відповідь і загубилась. */
type Sent = (GuideItem | null)[];

/** Список із цією правкою: null — пункт прибрати. `items` — щойно із сервера: його могли змінити на іншому пристрої. */
function withItem(items: GuideItem[], { topic, item }: Editing, next: GuideItem | null, sent: Sent): GuideItem[] {
  const landed = [...sent].reverse().find((s) => s && items.some((x) => same(x, s)));
  const base = landed ?? item;
  let at = base ? items.findIndex((x) => same(x, base)) : -1;
  // Пункт змінили деінде — шукаємо за темою чи назвою. Повторне видалення — ні: зачепило б тезку.
  if (at < 0 && item && (next || !sent.includes(null))) at = items.findIndex((x) => x.topic === topic && (topic !== "other" || x.title === item.title));
  if (!next) return items.filter((_, n) => n !== at);
  if (at < 0 && items.some((x) => same(x, next))) return items;
  // Тему тим часом заповнили деінде, а вона одна: не губимо ні того, ні цього.
  const taken = topic !== "other" && items.some((x, n) => n !== at && x.topic === topic);
  const put: GuideItem = taken ? { ...next, topic: "other", title: k(`gd_topic_${topic}`) } : next;
  // Пункт тим часом прибрали — введене повертає його.
  return at < 0 ? [...items, put] : items.map((x, n) => (n === at ? put : x));
}

function GuideSheet({ editing, webApp, save, onClose }: { editing: Editing; webApp: WebApp; save: (next: GuideItem | null, sent: Sent) => Promise<void>; onClose: () => void }) {
  const { topic, item } = editing;
  const [title, setTitle] = useState(item?.title ?? "");
  const [text, setText] = useState(item?.text ?? "");
  const [code, setCode] = useState(item?.code ?? "");
  const [busy, setBusy] = useState(false);
  const sent = useRef<Sent>([]);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);
  const own = topic === "other";
  const coded = WITH_CODE.includes(topic);
  const heading = item ? nameOf(item) : k(`gd_topic_${topic}`);
  const ready = (!!text.trim() || !!code.trim()) && (!own || !!title.trim());

  const run = async (next: GuideItem | null, close: () => void) => {
    setBusy(true);
    try {
      await save(next, sent.current);
      // Шторку вже сховали — можливо, відкрита інша, її не чіпаємо.
      if (!gone.current) close();
    } catch (e) {
      // Тостом: шторку могли сховати, не дочекавшись відповіді.
      toast(errorText(e), true);
      setBusy(false);
    }
  };

  return (
    <Sheet label={heading} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={heading} onClose={close} />
          {own && (
            <Field label={t("gd_title")}>
              <input className="input" name="guide-title" autoComplete="off" maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
          )}
          <Field label={k(`gd_text_${topic}`)}>
            {topic === "wifi" ? (
              <input className="input" name="guide-text" {...RAW} maxLength={TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} />
            ) : (
              <textarea className="input" name="guide-text" autoComplete="off" rows={3} maxLength={TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)} />
            )}
          </Field>
          {coded && (
            <Field label={t(topic === "wifi" ? "gd_password" : "gd_code")}>
              <input className="input" type="text" name="guide-code" {...RAW} maxLength={CODE_MAX} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
          )}
          <div className="buttons">
            {item && (
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={() => void confirm(webApp, t("gd_delete_confirm", { name: heading })).then((ok) => (ok ? run(null, close) : undefined))}
              >
                {t("delete")}
              </button>
            )}
            <button
              type="button"
              className="button"
              disabled={busy || !ready}
              onClick={() =>
                void run({ topic, title: own ? title.trim() : null, text: text.trim() || null, code: (coded && code.trim()) || null }, close)
              }
            >
              {t("save")}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/** Рядок на сторінці квартири. `shared` — у квартирі є орендар, який це читає. */
export function GuideRow({ propertyId, shared, webApp }: { propertyId: string; shared: boolean; webApp: WebApp }) {
  const { data, error, set } = useLiveData<Guide>(useCallback(() => api.propertyGuide(propertyId), [propertyId]), null, `guide:${propertyId}`);
  const [editing, setEditing] = useState<Editing | null>(null);
  const items = data?.items ?? [];
  const free = TOPICS.filter((x) => x === "other" || !items.some((i) => i.topic === x));

  return (
    <>
      <FoldRow icon="key" label={t("gd_section")} line={shared && items.length ? { text: t("gd_shared") } : null}>
        {items.length > 0 && (
          <ul className="gd-list">
            {items.map((x, i) => (
              <li key={i}>
                <button type="button" className="gd-item gd-edit" onClick={() => setEditing({ topic: x.topic, item: x })}>
                  <span className="gd-name">{nameOf(x)}</span>
                  {x.text && <span className="gd-text">{x.text}</span>}
                  {x.code && <span className="gd-text">{x.code}</span>}
                  <Icon name="edit" size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {data && items.length < ITEMS_MAX && (
          <div className="chips gd-add">
            {free.map((x) => (
              <button key={x} type="button" className="chip" onClick={() => setEditing({ topic: x, item: null })}>
                <Icon name="plus" size={16} />
                {k(`gd_topic_${x}`)}
              </button>
            ))}
          </div>
        )}
        {!data && (error ? <p className="error">{error}</p> : <div className="skeleton" />)}
      </FoldRow>
      {editing && (
        <GuideSheet
          editing={editing}
          webApp={webApp}
          save={async (next, sent) => {
            const fresh = (await api.propertyGuide(propertyId)).items;
            const changed = withItem(fresh, editing, next, sent);
            sent.push(next && (changed.find((x) => !fresh.includes(x)) ?? next));
            set(await api.saveGuide(propertyId, changed));
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

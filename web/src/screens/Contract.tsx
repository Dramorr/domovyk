// Договір у картці оренди (M4, BOT_FLOWS §8): ПІБ сторін → PDF → підписи на порталі Дії.
// «Договір уже є» (CTR-EXT) — для оренди за запрошенням.

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type MutableRefObject } from "react";

import { api, ApiFailure, type ContractParty, type ContractState } from "../api/client";
import { botLink } from "../config";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { useLive } from "../live";
import { downloadFile, openLink, type WebApp, confirm } from "../telegram";
import { Field, errorCode, errorText, formatDate, Mascot } from "../ui";

const FRESH_SIGNED_MS = 7 * 24 * 60 * 60 * 1000;

const k = (key: string) => t(key as TextKey);

/** Спершу читаємо файл повністю: на телефонах потокове читання може обірватися. */
async function readFile(file: File, type: string): Promise<Blob | null> {
  try {
    const data = await file.arrayBuffer();
    return data.byteLength ? new Blob([data], { type }) : null;
  } catch {
    return null;
  }
}

function contractError(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.code === "invalid_input" && e.reason) return k(`ct_err_${e.reason}`);
    if (e.code === "conflict" && e.reason === "stale") return t("ct_err_stale");
    if (e.code === "banned") return t("ct_err_banned");
    if (e.code === "lease_limit") return t("ls_invite_lease_limit");
    if (e.code === "service_unavailable") return t("ct_err_unavailable");
    if (errorCode(e) === "invalid_input" && e.field === "full_name") return t("ct_err_name");
  }
  return errorText(e);
}

/** Завантажити договір на пристрій; старий Telegram без downloadFile — шлемо файл у чат.
 *  Повертає підказку для користувача або null, якщо Telegram показав своє вікно збереження. */
export async function downloadContract(webApp: WebApp | null, contractId: string, what: "pdf" | "package"): Promise<string | null> {
  const link = await api.contractDownloadLink(contractId, what);
  if (downloadFile(webApp, link.url, link.fileName)) return null;
  await api.sendContract(contractId, what);
  return t(what === "package" ? "ct_sent_package" : "ct_download_fallback");
}

function SignatureLine({ party }: { party: ContractParty }) {
  const sig = party.signature;
  const state = sig ? sig.state : "none";
  const icon = state === "accepted" ? "check" : state === "review" ? "clock" : state === "rejected" ? "close" : "pen";
  return (
    <div className="unit">
      <span className={`with-icon sig-${state}`}>
        <Icon name={icon} size={18} />
        {party.legal_name ?? party.display_name}
      </span>
      <span className="hint small">{k(`ct_sig_${state}`)}</span>
    </div>
  );
}

function NameForm({
  initial,
  fromDoc,
  busy,
  onSave,
}: {
  initial: string | null;
  /** ПІБ підставлено з довідки про власність. */
  fromDoc: boolean;
  busy: boolean;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(initial ?? "");
  return (
    <div className="field">
      <Field label={t("ct_name_label")}>
        <input
          className="input"
          value={name}
          maxLength={120}
          autoComplete="name"
          placeholder={t("ct_name_placeholder")}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {fromDoc && <p className="hint small">{t("ct_name_hint_doc")}</p>}
      <button className="button secondary" disabled={busy || name.trim().split(/\s+/).length < 2} onClick={() => onSave(name)}>
        {t("ct_name_save")}
      </button>
    </div>
  );
}

/** Те, що вміють дії аркуша «Договір»: показати цей блок і сформувати договір. */
export type ContractHandle = { show: () => void; generate: () => Promise<boolean> };

export function ContractBlock({
  leaseId,
  webApp,
  onActivated,
  onState,
  heading = true,
  handle,
}: {
  leaseId: string;
  webApp: WebApp;
  onActivated: () => void;
  onState?: (state: ContractState) => void;
  /** false — блок під аркушем «Договір»: заголовок і «Сформувати» — на самому аркуші. */
  heading?: boolean;
  handle?: MutableRefObject<ContractHandle | null>;
}) {
  const [s, setRaw] = useState<ContractState | null>(null);
  const setS = useCallback(
    (state: ContractState) => {
      setRaw(state);
      onState?.(state);
    },
    [onState],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editName, setEditName] = useState(false);

  const box = useRef<HTMLElement>(null);
  const runs = useRef(0);
  useEffect(() => {
    api.contract(leaseId).then(setS).catch((e: unknown) => setError(contractError(e)));
  }, [leaseId, setS]);

  // Друга сторона підписала чи вписала ПІБ. Поки йде дія людини, її відповідь головніша.
  useLive(() => {
    const mine = runs.current;
    api
      .contract(leaseId)
      .then((next) => {
        if (mine !== runs.current) return;
        setS(next);
        if (next.lease_status === "active" && s?.lease_status !== "active") onActivated();
      })
      .catch(() => undefined);
  });

  const run = useCallback(
    async (action: () => Promise<ContractState | void>, done?: string): Promise<boolean> => {
      runs.current += 1;
      setBusy(true);
      setError(null);
      setNote(null);
      try {
        const r = await action();
        if (r) {
          setS(r);
          if (r.lease_status === "active") onActivated();
        }
        if (done) setNote(done);
        return true;
      } catch (e) {
        setError(contractError(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onActivated, setS],
  );

  useImperativeHandle(handle, () => {
    const show = () => {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      box.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
      box.current?.querySelector<HTMLInputElement>("input.input")?.focus({ preventScroll: true });
    };
    return {
      show,
      generate: async () => {
        const ok = await run(() => api.generateContract(leaseId));
        if (!ok) show();
        return ok;
      },
    };
  }, [leaseId, run]);

  if (!s) {
    return error ? <p className="error">{error}</p> : <div className="skeleton" style={{ height: 120 }} />;
  }

  const c = s.contract;
  const me = s.parties.find((p) => p.is_me) ?? null;
  const live = c && ["sent", "partially_signed"].includes(c.status) && !s.stale;
  const signed = c?.status === "signed";
  const generated = c?.source === "generated";

  async function onSignature(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !c) return;
    if (file.size > 5 * 1024 * 1024) return setError(t("ct_err_too_big"));
    const blob = await readFile(file, "application/octet-stream");
    if (!blob) return setError(t("own_read_failed"));
    await run(() => api.uploadSignature(c.id, blob, file.name || "signature.p7s"));
  }

  async function onExternal(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return setError(t("ct_err_external"));
    const blob = await readFile(file, "application/pdf");
    if (!blob) return setError(t("own_read_failed"));
    await run(() => api.uploadExternal(leaseId, blob, file.name || "dogovir.pdf"));
  }

  const download = (what: "pdf" | "package") =>
    c &&
    run(async () => {
      const note = await downloadContract(webApp, c.id, what);
      if (note) setNote(note);
    });

  // ------------------------------------------------------ підписано
  if (signed && c) {
    // Перший тиждень після підписання Домовик радіє разом з усіма.
    const fresh = c.signed_at !== null && c.signed_at !== undefined && Date.now() - new Date(c.signed_at).getTime() < FRESH_SIGNED_MS;
    return (
      <section className="card">
        {fresh && <Mascot pose="celebrate" size="sm" />}
        {heading && <h2>{t("ct_title")}</h2>}
        <p>{c.signed_at ? t("ct_signed_on", { date: formatDate(c.signed_at) }) : t("ct_signed")}</p>
        {generated && s.parties.map((p) => <SignatureLine key={p.user_id} party={p} />)}
        {c.files_deleted ? (
          <p className="hint">{t("ct_files_deleted")}</p>
        ) : (
          <>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => download(generated ? "package" : "pdf")}
            >
              <Icon name="doc" size={20} />
              {generated ? t("ct_download_package") : t("ct_download_pdf")}
            </button>
            {c.kept_until && <p className="hint small">{t("ct_kept_until", { date: formatDate(c.kept_until) })}</p>}
          </>
        )}
        {note && <p className="hint small">{note}</p>}
        {error && <p className="error">{error}</p>}
      </section>
    );
  }

  if (s.lease_status !== "awaiting_signatures") return null;

  // ------------------------------------------- CTR-EXT: орендар підтверджує
  if (live && c && !generated) {
    return (
      <section className="card">
        {heading && <h2>{t("ct_title")}</h2>}
        {s.awaiting_my_confirmation ? (
          <>
            <p className="hint">{t("ct_ext_confirm_tip")}</p>
            <button className="button secondary" disabled={busy} onClick={() => download("pdf")}>
              <Icon name="doc" size={20} />
              {t("ct_download_pdf")}
            </button>
            <button className="button" disabled={busy} onClick={() => run(() => api.decideExternal(c.id, true))}>
              <Icon name="check" size={20} />
              {t("ct_ext_yes")}
            </button>
            <button
              className="button ghost"
              disabled={busy}
              onClick={async () => {
                if (!(await confirm(webApp, t("ct_ext_no_confirm")))) return;
                await run(() => api.decideExternal(c.id, false));
              }}
            >
              {t("ct_ext_no")}
            </button>
          </>
        ) : (
          <p className="hint">{t("ct_ext_wait")}</p>
        )}
        {note && <p className="hint small">{note}</p>}
        {error && <p className="error">{error}</p>}
      </section>
    );
  }

  const myName = me?.legal_name ?? null;
  const nameForm = (
    <NameForm
      initial={myName ?? s.landlord_name_hint}
      fromDoc={!myName && !!s.landlord_name_hint}
      busy={busy}
      onSave={(name) =>
        run(async () => {
          const r = await api.setLegalName(leaseId, name);
          setEditName(false);
          return r;
        })
      }
    />
  );
  const showNameForm = me && (!myName || editName) && !(live && me.signature);

  return (
    <section className="card" ref={box}>
      {heading && <h2>{t("ct_title")}</h2>}

      {s.stale && <p className="hint">{t("ct_stale")}</p>}

      {/* Крок 1: ПІБ сторін для тексту договору */}
      {!live && (
        <>
          <p className="hint">{t("ct_names_tip")}</p>
          {s.parties.map((p) => (
            <div key={p.user_id} className="unit">
              <span>{p.legal_name ?? (p.is_me ? t("ct_name_missing_me") : t("ct_name_missing", { name: p.display_name }))}</span>
              <span className="hint small">{k(`ct_party_${p.role}`)}</span>
            </div>
          ))}
          {showNameForm && nameForm}
          {me && myName && !editName && (
            <button className="link" onClick={() => setEditName(true)}>
              {t("ct_name_edit")}
            </button>
          )}
        </>
      )}

      {/* Крок 2: власник формує договір */}
      {s.can_generate && !live && (
        <>
          {s.needs_names ? (
            <p className="hint small">{t("ct_need_names")}</p>
          ) : (
            <p className="hint small">{t("ct_generate_tip")}</p>
          )}
          {heading ? (
            <button className="button" disabled={busy || s.needs_names} onClick={() => run(() => api.generateContract(leaseId))}>
              <Icon name="doc" size={20} />
              {busy ? t("ct_generating") : c ? t("ct_regenerate") : t("ct_generate")}
            </button>
          ) : (
            busy && <p className="hint small">{t("ct_generating")}</p>
          )}
          {s.can_upload_external && (
            <label className="button ghost file-button">
              {t("ct_have_contract")}
              <input type="file" accept="application/pdf,.pdf" hidden onChange={onExternal} />
            </label>
          )}
        </>
      )}

      {/* Крок 3: підписи на порталі Дії */}
      {live && c && (
        <>
          <ol className="steps">
            <li>{t("ct_step_1")}</li>
            <li>{t("ct_step_2")}</li>
            <li>{t("ct_step_3")}</li>
            <li>{t("ct_step_4")}</li>
          </ol>
          <p className="hint small">{t("ct_same_file")}</p>
          {me?.signature?.state === "rejected" && me.signature.review_reason && (
            <p className="error">{t("ct_rejected_reason", { reason: me.signature.review_reason })}</p>
          )}
          {me?.signature?.state === "review" && s.require_moderator && (
            <p className="hint small">{t("ct_review_tip")}</p>
          )}
          {/* Договір формується сам, щойно вписано обидва ПІБ: помилку виправляють, доки ніхто не підписав. */}
          {me && s.parties.every((p) => !p.signature) &&
            (editName ? (
              nameForm
            ) : (
              <button className="link" onClick={() => setEditName(true)}>
                {t("ct_name_edit")}
              </button>
            ))}
          {s.can_sign && (
            <>
              <button className="button secondary" disabled={busy} onClick={() => download("pdf")}>
                <Icon name="doc" size={20} />
                {t("ct_download_pdf")}
              </button>
              <button className="button diia" onClick={() => openLink(webApp, s.diia_sign_url)}>
                {t("ct_open_diia")}
              </button>
              <label className={`button file-button${busy ? " disabled" : ""}`}>
                <Icon name="send" size={20} />
                {t("ct_upload_signature")}
                <input type="file" accept=".p7s,.p7m,.asice,.sce,application/pkcs7-signature" hidden onChange={onSignature} />
              </label>
              {botLink(`sig_${c.id}`) && (
                <button className="link" onClick={() => openLink(webApp, botLink(`sig_${c.id}`))}>
                  {t("ct_via_bot")}
                </button>
              )}
            </>
          )}
          {/* Роздрукували й підписали ручкою: той самий PDF, уже з підписами. */}
          {s.can_upload_external && c.source === "generated" && (
            <label className={`button ghost file-button${busy ? " disabled" : ""}`}>
              {t("ct_have_contract")}
              <input type="file" accept="application/pdf,.pdf" hidden onChange={onExternal} />
            </label>
          )}
        </>
      )}

      {note && <p className="hint small">{note}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

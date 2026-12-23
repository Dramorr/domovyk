// Способи оплати (LSE-NEW / RO-EDIT, крок «Оплата»): рядок на спосіб, реквізити — у шторці.
//
// Тап по невибраному рядку відкриває шторку; спосіб стає обраним після «Готово», тож
// обраного без реквізитів не буває. Тап по обраному — та сама шторка, знімає лише квадратик:
// випадковий тап по рядку не має стирати вибір. Готівка реквізитів не має — просто перемикається.

import { useState } from "react";

import type { PayMethod } from "../api/client";
import { t, type TextKey } from "../i18n";
import { Icon } from "../icons";
import { OptionIcon } from "../optionIcons";
import { Field, Sheet, SheetHead } from "../ui";

export type Method = Exclude<PayMethod, "jar">;
/** Способи, що мають реквізити. */
export type DetailMethod = Exclude<Method, "cash">;

const LABEL: Record<DetailMethod, TextKey> = { card: "ls_card", iban: "ls_iban", fop: "ls_fop_iban" };

const name = (m: Method) => t(`ls_pay_${m}_short` as TextKey);

function luhnOk(digits: string): boolean {
  let sum = 0;
  [...digits].reverse().forEach((ch, i) => {
    const n = Number(ch) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  });
  return sum % 10 === 0;
}

/** Контрольна сума IBAN (mod 97), як domain/leases.py. */
function ibanOk(iban: string): boolean {
  if (!/^UA\d{27}$/.test(iban)) return false;
  const numeric = [...iban.slice(4), ...iban.slice(0, 4)].map((ch) => parseInt(ch, 36)).join("");
  return [...numeric].reduce((rest, ch) => (rest * 10 + Number(ch)) % 97, 0) === 1;
}

const clean = (m: DetailMethod, raw: string) => (m === "card" ? raw.replace(/\D/g, "") : raw.replace(/\s/g, "").toUpperCase());
const full = (m: DetailMethod, raw: string) => clean(m, raw).length >= (m === "card" ? 16 : 29);
const valid = (m: DetailMethod, raw: string) => {
  const v = clean(m, raw);
  return m === "card" ? v.length === 16 && luhnOk(v) : ibanOk(v);
};

/** Щойно введене — тією ж маскою, що й збережене. */
export function maskTyped(m: DetailMethod, raw: string): string | null {
  const v = clean(m, raw);
  return v ? `${m === "card" ? "****" : "UA** ****"} ${v.slice(-4)}` : null;
}

export function PayMethodRows({
  label,
  options,
  chosen,
  mask,
  onOpen,
  onToggle,
}: {
  label: string;
  options: readonly Method[];
  chosen: readonly Method[];
  mask: (m: DetailMethod) => string | null;
  onOpen: (m: DetailMethod) => void;
  onToggle: (m: Method) => void;
}) {
  return (
    <div className="pq-options" role="group" aria-label={label}>
      {options.map((m) => {
        const on = chosen.includes(m);
        const main = () => (m === "cash" ? onToggle(m) : onOpen(m));
        return (
          <div key={m} className={`pq-option pq-row-option method-row${on ? " on" : ""}`}>
            <button type="button" className="method-row-main" onClick={main}>
              <OptionIcon field="pay" option={m} />
              <span className="pq-option-text">{name(m)}</span>
              {on && m !== "cash" && <span className="method-row-mask">{mask(m)}</span>}
            </button>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={name(m)}
              className="method-row-check"
              onClick={() => (on ? onToggle(m) : main())}
            >
              <span className="pq-check" aria-hidden>
                {on && <Icon name="check" size={16} />}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Реквізити одного способу. Закрили без «Готово» — нічого не змінилось. */
export function PaySheet({
  method,
  value,
  recipient,
  storedMask,
  storedRecipient,
  onDone,
  onClose,
}: {
  method: DetailMethod;
  value: string;
  recipient: string;
  /** Збережене на сервері видно лише маскою; порожнє поле — «лишити як є». */
  storedMask: string | null;
  storedRecipient: string | null;
  onDone: (value: string, recipient: string) => void;
  onClose: () => void;
}) {
  const [v, setV] = useState(value);
  const [who, setWho] = useState(recipient);
  const [wrong, setWrong] = useState(false);
  const ready =
    (v.trim() ? full(method, v) : !!storedMask) && (who.trim() ? who.trim().length >= 3 : !!storedRecipient);
  return (
    <Sheet label={name(method)} onClose={onClose} className="pq-sheet">
      {(close) => (
        <form
          className="method-sheet"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready) return;
            if (v.trim() && !valid(method, v)) return setWrong(true);
            onDone(v, who);
            close();
          }}
        >
          <SheetHead title={name(method)} onClose={close} />
          <Field label={t(LABEL[method])} keep={!!storedMask}>
            <input
              className="input"
              inputMode={method === "card" ? "numeric" : undefined}
              autoComplete="off"
              autoFocus={!value && !storedMask}
              aria-invalid={wrong}
              value={v}
              placeholder={storedMask ?? (method === "card" ? "0000 0000 0000 0000" : "UA…")}
              onChange={(e) => {
                setV(e.target.value);
                setWrong(false);
              }}
            />
          </Field>
          {wrong && (
            <p className="error" role="alert">
              {t("prp_bad_field", { field: t(LABEL[method]) })}
            </p>
          )}
          <Field label={t("ls_recipient")} keep={!!storedRecipient}>
            <input className="input" value={who} placeholder={storedRecipient ?? ""} onChange={(e) => setWho(e.target.value)} />
          </Field>
          <button type="submit" className="button" disabled={!ready}>
            {t("pf_done")}
          </button>
        </form>
      )}
    </Sheet>
  );
}

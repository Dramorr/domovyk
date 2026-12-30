// «Написати нам» (FR-BETA-3): відгук про сам Домовик, з меню.

import { useState } from "react";

import { api } from "../api/client";
import { t } from "../i18n";
import { errorText, Sheet, SheetHead, toast } from "../ui";

const MAX = 2000; // як у FeedbackConfig на бекенді

// Закрив шторку випадково — написане чекає, доки застосунок відкритий.
let draft = "";

export function FeedbackSheet({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState(draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(close: () => void) {
    setBusy(true);
    setError(null);
    try {
      await api.sendFeedback(text);
      draft = "";
      toast(t("fb_sent"));
      close();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <Sheet label={t("menu_write_us")} onClose={onClose}>
      {(close) => (
        <>
          <SheetHead title={t("menu_write_us")} onClose={close} />
          <textarea
            className="input"
            rows={7}
            maxLength={MAX}
            value={text}
            readOnly={busy}
            aria-label={t("menu_write_us")}
            placeholder={t("fb_placeholder")}
            onChange={(e) => {
              draft = e.target.value;
              setText(e.target.value);
            }}
          />
          {error && <p className="error">{error}</p>}
          <button className="button" disabled={busy || !text.trim()} onClick={() => void send(close)}>
            {t("fb_send")}
          </button>
        </>
      )}
    </Sheet>
  );
}

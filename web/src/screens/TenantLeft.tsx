// Орендар закрив заявку, поки власник на неї дивився: пояснюємо, що сталося, і ведемо до об'єкта.

import { t } from "../i18n";
import { Mascot, Sheet } from "../ui";

export function TenantLeft({ name, onProperty, onClose }: { name: string; onProperty: () => void; onClose: () => void }) {
  return (
    <Sheet label={t("ap_left_title")} onClose={onClose}>
      {() => (
        <div className="tenant-left">
          <Mascot pose="lantern" size="md" />
          <h2>{t("ap_left_title")}</h2>
          <p>{t("ap_left_text", { name })}</p>
          <button type="button" className="button" onClick={onProperty}>
            {t("prp_open_property")}
          </button>
        </div>
      )}
    </Sheet>
  );
}

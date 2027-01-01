// Аркуш (ADR 0045): шапка з маркою, рядки бланка, графи сторін і два рядки внизу —
// «Огляд, Чат, Дзвінок» і дії. У графі лише стан: хід твій — вона порожня, а відповіді — в останньому рядку.

import { createContext, useContext, useRef, type ReactNode } from "react";

import { t } from "../i18n";
import { Icon, type IconName } from "../icons";
import { Avatar, type Person } from "../ui";

export type Role = "landlord" | "tenant";

export type Action = { label: string; icon: IconName; tone?: "no" | "quiet"; disabled?: boolean; onClick: () => void };

export type Side = {
  role: Role;
  /** Різниться лише кольором: wait — ще чекаємо (сірий), swap — пропонує інше, no — відмова. */
  kind: "wait" | "done" | "swap" | "no";
  text: string;
  /** Твій хід: графа порожня, відповіді (перша — головна) — у рядку дій. */
  acts?: Action[];
  /** Те, що можна зробити, поки ходить інший: стан у графі лишається. */
  also?: Action;
};

/** Клітинка рядка «Огляд, Чат, Дзвінок». */
export type Cell = { icon: IconName; label: string; name?: string; mark?: number | boolean; href?: string; onClick?: () => void };

/** Скільки тримаємо щойно написаний стан, перш ніж гортати далі. */
export const INK_MS = 800;

// ------------------------------------------------------------ шапка

export type Head = {
  title: string;
  sub?: string | null;
  /** Марка: фото квартири чи портрет орендаря. */
  pic?: ReactNode;
  /** На фото людина, а не квартира: кругле, з крапкою «у мережі». */
  face?: boolean;
  /** Куди веде марка: `name` — що там, для читача екрана. */
  onPic?: { name: string; go: () => void };
};

export function PaperHead({ kind, title, sub, pic, face, onPic }: Head & { kind: string }) {
  const online = useContext(OnlineContext);
  const picture = <span>{pic}</span>;
  return (
    <header className="deal-head">
      <div>
        <span className="deal-kind">{kind}</span>
        <h2>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {pic && (
        <span className={face ? "deal-portrait" : "deal-stamp"}>
          {onPic ? (
            <button type="button" aria-label={onPic.name} onClick={onPic.go}>
              {picture}
            </button>
          ) : (
            picture
          )}
          {face && online === "tenant" && <OnlineDot />}
        </span>
      )}
    </header>
  );
}

// ------------------------------------------------------------ рядки бланка

export function Big({ children, small, bad }: { children: ReactNode; small?: string; bad?: boolean }) {
  return (
    <span className={`deal-price${bad ? " bad" : ""}`}>
      <span>{children}</span> {small && <small>{small}</small>}
    </span>
  );
}

/** «Назва … значення». Рядок без назви каже все сам — на всю ширину. `edit` — значення є полем. */
export function Row({ label, edit, children }: { label?: string; edit?: boolean; children: ReactNode }) {
  // Тап будь-де в рядку — у його поле.
  const Tag = edit && label ? "label" : "span";
  return (
    <Tag className={`deal-row${edit ? " edit" : ""}`}>
      {label && (
        <>
          <span>{label}</span>
          <i aria-hidden="true" />
        </>
      )}
      <b>{children}</b>
    </Tag>
  );
}

/** Умова на папері; запропоновано іншу — стара закреслена, нова під нею. */
export function Value({ now, next }: { now: string; next?: string }) {
  if (next === undefined || next === now) return <>{now}</>;
  return (
    <span className="deal-was">
      <s>{now}</s> <ins>{next}</ins>
    </span>
  );
}

/** Чия роль зараз у застосунку (ADR 0048): на її аватарі — зелена крапка. */
export const OnlineContext = createContext<Role | null>(null);

const OnlineDot = () => <u role="img" aria-label={t("dp_online")} />;

/** Перші рядки аркуша: кого він стосується. */
export function People({ landlord, tenant }: Partial<Record<Role, Person | null>>) {
  const online = useContext(OnlineContext);
  return (
    <>
      {([["landlord", landlord], ["tenant", tenant]] as const).map(
        ([role, p]) =>
          p && (
            <Row key={role} label={t(role === "landlord" ? "dp_landlord" : "dp_tenant")}>
              <span className="deal-person">
                {p.legal_name ?? p.display_name}
                <span className="deal-face">
                  <Avatar userId={p.user_id} version={p.avatar_version} name={p.display_name} size={26} />
                  {/* Орендар у мережі — крапка на його фото в шапці. */}
                  {online === "landlord" && role === "landlord" && <OnlineDot />}
                </span>
              </span>
            </Row>
          ),
      )}
    </>
  );
}

// ------------------------------------------------------------ графи й низ аркуша

/** Графа: стан, що змінився на очах, з'являється зліва направо. */
function Slot({ side }: { side: Side }) {
  const now = side.acts ? "" : `${side.kind}:${side.text}`;
  const first = useRef(now);
  return (
    <span className={`deal-slot ${side.acts ? "mine" : side.kind}`}>
      {!side.acts && (
        <span key={now} className={`deal-ink${now === first.current ? "" : " fresh"}`}>
          {side.text}
        </span>
      )}
    </span>
  );
}

function FootCell({ icon, label, name, mark, href, onClick }: Cell) {
  const body = (
    <>
      <Icon name={icon} size={20} />
      <span>{label}</span>
      {!!mark && <u aria-label={typeof mark === "number" ? t("sec_new_n", { n: String(mark) }) : undefined}>{typeof mark === "number" ? mark : "!"}</u>}
    </>
  );
  return href ? (
    <a href={href} aria-label={name}>
      {body}
    </a>
  ) : (
    <button type="button" aria-label={name} onClick={onClick}>
      {body}
    </button>
  );
}

/** Низ аркуша: графи обох сторін, рядок людей і рядок дій. `acts` — дії без граф: підписувати нічого. */
export function Sides({ sides, cells = [], acts: own = [], busy = false }: { sides: Side[]; cells?: Cell[]; acts?: Action[]; busy?: boolean }) {
  // Головна дія — праворуч, під великим пальцем.
  const acts = [...own, ...sides.flatMap((s) => [...(s.acts ?? []), ...(s.also ? [s.also] : [])])].reverse();
  return (
    <>
      {sides.length > 0 && (
        <div className="deal-sides">
          {sides.map((s) => (
            <div key={s.role} className="deal-side">
              <span className="deal-role">{t(s.role === "landlord" ? "dp_landlord" : "dp_tenant")}</span>
              <Slot side={s} />
            </div>
          ))}
        </div>
      )}
      {cells.length > 0 && (
        <nav className="deal-foot">
          {cells.map((c) => (
            <FootCell key={c.icon} {...c} />
          ))}
        </nav>
      )}
      {acts.length > 0 && (
        <div className="deal-acts">
          {acts.map((a) => (
            <button key={a.label} type="button" className={a.tone ?? "main"} disabled={busy || a.disabled} onClick={a.onClick}>
              <Icon name={a.icon} size={20} />
              {a.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

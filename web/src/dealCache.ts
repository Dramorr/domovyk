// Те, що вже показували зі шляху оренди: заявка, оренда й договір. Сторінка відкривається одразу з ним,
// без порожнього кадру, і тихо перечитує свіже. Живе, доки відкритий застосунок.

import { api, type Application, type ApplicationCard, type ContractState, type Lease } from "./api/client";

export type Full = { card?: ApplicationCard; lease?: Lease; contract?: ContractState };

const known = new Map<string, Full>();
/** Квартира → заявка, за якою її оформлюють: зникла оренда — питаємо, чи не орендар її закрив. */
const signed = new Map<string, string>();

export const knownDeal = (applicationId: string | null | undefined): Full | undefined => (applicationId ? known.get(applicationId) : undefined);

function keep(id: string, next: Full): Full {
  const all = { ...known.get(id), ...next };
  known.set(id, all);
  return all;
}

export const keepCard = (card: ApplicationCard) => void keep(card.id, { card });

export function keepLease(lease: Lease, contract?: ContractState | null): void {
  if (!lease.application_id) return;
  keep(lease.application_id, contract ? { lease, contract } : { lease });
  if (lease.my_role === "landlord") signed.set(lease.property_id, lease.application_id);
}

/** Усе, з чого складається шлях після договору. */
export async function loadSigning(applicationId: string, leaseId: string): Promise<Full> {
  const [card, lease, contract] = await Promise.all([api.application(applicationId), api.lease(leaseId), api.contract(leaseId)]);
  return keep(applicationId, { card, lease, contract });
}

/** Нову не відкриваємо: повна заявка позначила б її переглянутою. */
export function fullLoader({ id, status, signing, lease_id }: Pick<Application, "id" | "status" | "signing" | "lease_id">): (() => Promise<Full>) | null {
  if (signing) return lease_id ? () => loadSigning(id, lease_id) : null;
  return status === "pending" ? null : () => api.application(id).then((card) => keep(id, { card }));
}

export function isKnown(x: Application): boolean {
  const full = known.get(x.id);
  return x.signing ? full?.lease?.id === x.lease_id && !!full?.contract : full?.card?.status === x.status;
}

/** Оренда з цієї квартири зникла. Ім'я орендаря, якщо закрив саме він. Питаємо раз. */
export async function whoLeft(propertyId: string): Promise<string | null> {
  const id = signed.get(propertyId);
  if (!id) return null;
  const card = await api.application(id);
  // Оренду вже скасовано, а заявку ще закривають — спитаємо наступного разу.
  if (card.status === "lease_created") return null;
  signed.delete(propertyId);
  keepCard(card);
  return card.status === "withdrawn" ? card.other.display_name : null;
}

/** Власникові вже пояснили. */
export const toldLeft = (propertyId: string) => void signed.delete(propertyId);

/** Вийшли з акаунта: чужі заявки не лишаємо. */
export function forgetDeals(): void {
  known.clear();
  signed.clear();
}

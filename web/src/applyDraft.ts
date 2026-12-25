// Ненадіслана заявка: текст лишається на пристрої, доки її не надіслали. Ключ — людина й оголошення:
// в одному Telegram буває кілька акаунтів, а сховище в них спільне.

const KEY = "domovyk.apply.drafts";
const MAX = 50;

// Немає сховища (приватний режим) — чернетки живуть, поки відкритий застосунок.
let memory: Record<string, string> | null = null;

function read(): Record<string, string> {
  if (memory) return memory;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function loadDraft(userId: string, listingId: string): string {
  const text: unknown = read()[`${userId}:${listingId}`];
  return typeof text === "string" ? text : "";
}

/** Порожній текст прибирає чернетку; найдавніші понад `MAX` забуваємо. */
export function saveDraft(userId: string, listingId: string, text: string): void {
  const id = `${userId}:${listingId}`;
  const rest = Object.entries(read()).filter(([key]) => key !== id);
  memory = Object.fromEntries((text.trim() ? [...rest, [id, text] as const] : rest).slice(-MAX));
  try {
    localStorage.setItem(KEY, JSON.stringify(memory));
  } catch {
    // Лишається memory.
  }
}

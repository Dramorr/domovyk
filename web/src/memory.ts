// Що вже показували на сторінках. Повернувся на сторінку — вона одразу така, як була, без порожніх
// смуг, і тихо перечитує свіже. Живе, доки відкритий застосунок. Лише для перегляду: форми беруть свіже.

const seen = new Map<string, unknown>();

export const recall = <T,>(key: string): T | null => (seen.get(key) as T | undefined) ?? null;

export const remember = (key: string, value: unknown): void => void seen.set(key, value);

let exits = 0;

/** Вийшли з акаунта: чужого не лишаємо. */
export const forgetAll = (): void => {
  exits += 1;
  seen.clear();
};

/** Змінилось — відповідь на запит, початий раніше, уже не для цієї людини. */
export const era = (): number => exits;

// Живе оновлення (FR-NTF-5, ADR 0043): поки застосунок на екрані, раз на кілька секунд питаємо
// легкий «пульс» — номер останньої події людини. Змінився — відкритий екран перечитує свої дані.

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

import { api } from "./api/client";
import { recall, remember } from "./memory";
import { errorText } from "./ui";

const PULSE_MS = 5_000;
/** Не все дає подію (відкриті години, вимкнені сповіщення), тож зрідка перечитуємо й без неї. */
const FULL_MS = 45_000;
const ONLINE_MS = 10_000;

const visible = () => document.visibilityState === "visible";

/** Лічильник оновлень: росте, коли є що перечитати. Один на застосунок. */
export function usePulse(on: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    let busy = false;
    let timer: number | undefined;
    let version: number | null = null;
    let full = Date.now();
    const beat = async () => {
      window.clearTimeout(timer);
      if (busy || !visible()) return;
      busy = true;
      let changed = false;
      try {
        const next = (await api.pulse()).version;
        changed = version !== null && next !== version;
        version = next;
      } catch {
        // Немає мережі — на екрані лишаються попередні дані, спробуємо за кілька секунд.
      }
      busy = false;
      if (!alive) return;
      if (changed || Date.now() - full >= FULL_MS) {
        full = Date.now();
        setTick((n) => n + 1);
      }
      timer = window.setTimeout(() => void beat(), PULSE_MS);
    };
    // Повернулись у застосунок — перечитуємо одразу.
    const wake = () => {
      if (!visible()) return;
      full = 0;
      void beat();
    };
    void beat();
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [on]);
  return tick;
}

export const LiveContext = createContext(0);

/** Перечитати дані екрана, коли щось змінилось. Помилок не показує: це робить перше завантаження. */
export function useLive(refresh: () => void): void {
  const tick = useContext(LiveContext);
  const seen = useRef(tick);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (seen.current === tick) return;
    seen.current = tick;
    latest.current();
  }, [tick]);
}

/** Дані екрана, які оновлюються самі. `load` — через useCallback; null — вантажити нічого.
 *  Відповідь, що спізнилась за дією людини (`set`), відкидаємо: вона старіша за побачене.
 *  `key` — екран повертається одразу з тим, що вже показував (memory.ts). Один на весь час життя екрана. */
export function useLiveData<T>(load: (() => Promise<T>) | null, initial: T | null = null, key?: string) {
  const [data, setData] = useState<T | null>(() => (key ? recall<T>(key) : null) ?? initial);
  const own = useRef(key).current;
  useEffect(() => {
    if (own && data !== null) remember(own, data);
  }, [own, data]);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const read = useCallback(
    async (quiet: boolean) => {
      if (!load) return;
      const mine = ++run.current;
      try {
        const next = await load();
        if (mine !== run.current) return;
        setData(next);
        setError(null);
      } catch (e) {
        if (!quiet && mine === run.current) setError(errorText(e));
      }
    },
    [load],
  );
  const set = useCallback((next: T | ((now: T | null) => T | null)) => {
    run.current += 1;
    setData(next);
  }, []);
  const reload = useCallback(() => read(false), [read]);
  useEffect(() => void reload(), [reload]);
  useLive(() => void read(true));
  return { data, error, set, reload };
}

/** «У мережі» (ADR 0048): чи інша сторона зараз у застосунку. `load` — через useCallback. */
export function useOnline(load: (() => Promise<{ online: boolean }>) | null): boolean {
  const [online, setOnline] = useState(false);
  useEffect(() => {
    setOnline(false);
    if (!load) return;
    let alive = true;
    const ask = () => {
      if (!visible()) return;
      load().then(
        (x) => alive && setOnline(x.online),
        () => alive && setOnline(false),
      );
    };
    ask();
    const timer = window.setInterval(ask, ONLINE_MS);
    document.addEventListener("visibilitychange", ask);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [load]);
  return online;
}

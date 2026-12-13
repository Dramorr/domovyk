import { useLayoutEffect, useRef, type InputHTMLAttributes } from "react";

/** Поле суми в гривнях: під час набору групує тисячі пробілами («12 500»).
 *  Наверх віддає «сирий» рядок без пробілів — лише цифри, а з `decimals` ще й «.» і до двох знаків
 *  після неї (кому користувача приймаємо й показуємо як кому). Курсор лишається після тієї
 *  самої цифри, тож правка всередині числа не стрибає в кінець. */

const GROUP = " "; // нерозривний пробіл: «12 500» не розірветься по рядку

export function formatMoneyInput(raw: string): string {
  const [int, frac] = raw.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
  return frac === undefined ? grouped : `${grouped},${frac}`;
}

function clean(text: string, decimals: boolean, maxDigits: number): string {
  if (!decimals) return text.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, maxDigits);
  const unified = text.replace(/,/g, ".").replace(/[^\d.]/g, "");
  const dot = unified.indexOf(".");
  const int = (dot < 0 ? unified : unified.slice(0, dot)).replace(/^0+(?=\d)/, "").slice(0, maxDigits);
  if (dot < 0) return int;
  return `${int || "0"}.${unified.slice(dot + 1).replace(/\./g, "").slice(0, 2)}`;
}

/** Скільки «значущих» символів (цифр і роздільника копійок) стоїть перед позицією. */
function significantBefore(text: string, pos: number): number {
  return text.slice(0, pos).replace(/[^\d.,]/g, "").length;
}

function positionAfter(text: string, count: number): number {
  if (count <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (/[\d.,]/.test(text[i]) && ++seen === count) return i + 1;
  }
  return text.length;
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "inputMode" | "type"> & {
  value: string;
  onChange: (raw: string) => void;
  /** Дозволити копійки (фактичні оплати). Ціни й оренда — цілі гривні. */
  decimals?: boolean;
  maxDigits?: number;
};

export function MoneyInput({ value, onChange, decimals = false, maxDigits = 8, className = "input", ...rest }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const shown = formatMoneyInput(value);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && caret.current !== null && document.activeElement === el) {
      const pos = positionAfter(shown, caret.current);
      el.setSelectionRange(pos, pos);
    }
    caret.current = null;
  });

  return (
    <input
      {...rest}
      ref={ref}
      className={className}
      type="text"
      inputMode={decimals ? "decimal" : "numeric"}
      autoComplete="off"
      value={shown}
      onChange={(e) => {
        const el = e.target;
        caret.current = significantBefore(el.value, el.selectionStart ?? el.value.length);
        onChange(clean(el.value, decimals, maxDigits));
      }}
    />
  );
}

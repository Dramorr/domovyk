// Намальований фасад замість фото об'єкта: у списку на головній, поки власник не додав своїх.
// Вигляд сталий для об'єкта (за id), кольори — спокійні, щоб не сперечатися з текстом.

const LOOKS = [
  { sky: "#DCE9F2", wall: "#F3E6CF", roof: "#4A78A3", glass: "#7FA3C2", top: "M18 36V30H34L50 14 66 30H82V36Z" },
  { sky: "#E9EEF1", wall: "#D9CFC3", roof: "#8A7A68", glass: "#86A9C4", top: "M16 26H84V34H16Z" },
  { sky: "#E4EFE8", wall: "#E7D5C9", roof: "#6E8F7C", glass: "#9CBDD2", top: "M18 34V24H82V34Z" },
];
const HOUSE = { sky: "#E4EFE8", wall: "#FFFFFF", roof: "#B3564E", glass: "#9CBDD2", top: "M12 38 50 10 88 38Z" };

export function Facade({ id, house }: { id: string; house: boolean }) {
  const look = house ? HOUSE : LOOKS[[...id].reduce((sum, c) => sum + c.charCodeAt(0), 0) % LOOKS.length]!;
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="100" height="100" fill={look.sky} />
      <circle cx="16" cy="90" r="16" fill="#8DB39B" />
      <circle cx="90" cy="92" r="14" fill="#A5C4AF" />
      <rect x="20" y="33" width="60" height="67" fill={look.wall} />
      <path d={look.top} fill={look.roof} />
      {[42, 65].map((y) => [26, 44, 62].map((x) => <rect key={`${x}:${y}`} x={x} y={y} width="11" height="15" rx="2" fill={look.glass} />))}
      <rect x="43" y="86" width="14" height="14" rx="2" fill={look.roof} />
    </svg>
  );
}

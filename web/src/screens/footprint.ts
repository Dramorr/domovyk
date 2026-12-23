// Контур одного будинку на карті. У тайлах будинки однакової висоти злиті в один MultiPolygon,
// тож підсвітити «об'єкт під точкою» не можна: позеленіло б пів кварталу. Шукаємо саме той полігон.

import type { GeoJSONFeature } from "maplibre-gl";

type Point = [number, number];
type Ring = Point[];
type Shape = { rings: Ring[]; height: number; base: number };

export type Footprint = {
  type: "Feature";
  properties: { height: number; base: number };
  geometry: { type: "Polygon"; coordinates: Ring[] };
};

/** Точка адреси буває біля під'їзду, а не всередині контуру. */
const NEAR_M = 12;
/** Трохи назовні, щоб стіни не мерехтіли крізь стіни того самого будинку під ними. */
const OUTSET_M = 0.4;
/** Ближче до стіни — це сусід зі спільною стіною, а не частина будинку. */
const INSIDE_M = 0.3;
const M_PER_DEG = 111_320;

function inRing([x, y]: Point, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const inShape = (p: Point, s: Shape) => inRing(p, s.rings[0]) && !s.rings.slice(1).some((hole) => inRing(p, hole));

function edgeDistance([x, y]: Point, s: Shape): number {
  let best = Infinity;
  for (const ring of s.rings)
    for (let i = 1; i < ring.length; i++) {
      const [ax, ay] = ring[i - 1];
      const dx = ring[i][0] - ax;
      const dy = ring[i][1] - ay;
      const len = dx * dx + dy * dy;
      const k = len ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
      best = Math.min(best, Math.hypot(x - ax - k * dx, y - ay - k * dy));
    }
  return best;
}

/** Шматок того самого будинку з сусіднього тайла (тайли ріжуть контури з запасом, тож шматки перекриваються). */
function overlaps(a: Shape, b: Shape): boolean {
  const samples = (s: Shape) => s.rings[0].slice(1).flatMap((p, i): Point[] => [p, [(p[0] + s.rings[0][i][0]) / 2, (p[1] + s.rings[0][i][1]) / 2]]);
  const within = (from: Shape, to: Shape) => samples(from).some((p) => inShape(p, to) && edgeDistance(p, to) > INSIDE_M);
  return within(a, b) || within(b, a);
}

function outset(ring: Ring, hole: boolean): Ring {
  const pts = ring.slice(0, -1).filter((p, i, all) => {
    const q = all[(i + all.length - 1) % all.length];
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.01;
  });
  if (pts.length < 3) return ring;
  const area = pts.reduce((sum, [x, y], i) => {
    const [nx, ny] = pts[(i + 1) % pts.length];
    return sum + x * ny - nx * y;
  }, 0);
  const d = OUTSET_M * Math.sign(area) * (hole ? -1 : 1);
  const normal = (a: Point, b: Point): Point => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
  };
  const out = pts.map((p, i): Point => {
    const n1 = normal(pts[(i + pts.length - 1) % pts.length], p);
    const n2 = normal(p, pts[(i + 1) % pts.length]);
    // Гострий кут не має вистрілити голкою.
    const k = d / Math.max(0.4, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
  });
  return [...out, out[0]];
}

/** Будинок, на який вказує точка [lon, lat]; порожньо — поруч будинку немає. */
export function footprint(features: GeoJSONFeature[], [lon, lat]: Point): Footprint[] {
  // Рахуємо в метрах від точки: на відстані кварталу Земля пласка.
  const kx = M_PER_DEG * Math.cos((lat * Math.PI) / 180);
  const local = (p: number[]): Point => [(p[0] - lon) * kx, (p[1] - lat) * M_PER_DEG];
  const shapes = features.flatMap((f): Shape[] => {
    const g = f.geometry;
    const polygons = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    const height = Number(f.properties.render_height ?? 6);
    const base = Number(f.properties.render_min_height ?? 0);
    return polygons.filter((rings) => rings[0]?.length > 3).map((rings) => ({ rings: rings.map((r) => r.map(local)), height, base }));
  });
  const here: Point = [0, 0];
  let found = shapes.filter((s) => inShape(here, s));
  if (!found.length) {
    const near = shapes.map((s) => ({ s, d: edgeDistance(here, s) })).sort((a, b) => a.d - b.d)[0];
    if (!near || near.d > NEAR_M) return [];
    found = [near.s];
  }
  const all = [...found, ...shapes.filter((s) => !found.includes(s) && found.some((f) => overlaps(f, s)))];
  return all.map((s) => ({
    type: "Feature",
    properties: { height: s.height, base: s.base },
    geometry: {
      type: "Polygon",
      coordinates: s.rings.map((r, i) => outset(r, i > 0).map(([x, y]): Point => [lon + x / kx, lat + y / M_PER_DEG])),
    },
  }));
}

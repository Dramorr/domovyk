// Карта міста з цінами (ADR 0038). Окремий шматок збірки: MapLibre важчий за весь застосунок,
// тож вантажиться після екрана (lazy в Explore.tsx). Дані карти — OpenStreetMap через OpenFreeMap.

import "maplibre-gl/dist/maplibre-gl.css";

import type { StyleSpecification } from "maplibre-gl";
// Воркер — окремим файлом: вбудований у звичайну збірку ламається, коли Vite знижує синтаксис.
import { AttributionControl, LngLatBounds, Map as MapLibre, Marker, setWorkerUrl } from "maplibre-gl/dist/maplibre-gl-csp";
import workerUrl from "maplibre-gl/dist/maplibre-gl-csp-worker.js?url";
import { useEffect, useRef } from "react";

import type { MapPin } from "../api/client";
import { MAP_STYLE_URL } from "../config";
import { t } from "../i18n";

setWorkerUrl(workerUrl);

export type Camera = { center: [number, number]; zoom: number };

type Props = {
  pins: MapPin[];
  /** Змінився — показати всі позначки; той самий — карта лишається там, де її поставила людина. */
  fitKey: string;
  /** Центр міста [lon, lat]: куди дивитись, поки позначок немає. */
  center: [number, number] | null;
  camera: Camera | null;
  picked: string[];
  /** Скільки пікселів знизу закриває шторка. */
  inset: number;
  onPick: (ids: string[]) => void;
  onClear: () => void;
  onCamera: (camera: Camera, fitKey: string) => void;
  onFail: () => void;
};

type Group = { ids: string[]; pins: MapPin[]; x: number; y: number };

// Ближче, ніж ширина цінника, — позначки злипаються в кружок із числом.
const NEAR_X = 68;
const NEAR_Y = 32;
// Далі наближати нема сенсу: це вже один будинок.
const ZOOM_MAX = 17;

/** Кольори Домовика на готовому стилі, назви українською, без напису самого міста. */
async function brandStyle(signal: AbortSignal): Promise<StyleSpecification> {
  const response = await fetch(MAP_STYLE_URL, { signal });
  if (!response.ok) throw new Error(`map style ${response.status}`);
  const style = (await response.json()) as StyleSpecification;
  style.layers = style.layers.filter((l) => !/city/.test(l.id));
  for (const layer of style.layers) {
    if (layer.type === "background") layer.paint = { "background-color": "#f4f5f1" };
    else if (layer.type === "fill" && /park|wood|green|grass/.test(layer.id)) layer.paint = { "fill-color": "#d8e8dc", "fill-opacity": 0.8 };
    else if (layer.type === "fill" && /water/.test(layer.id)) layer.paint = { "fill-color": "#cfe0ea" };
    else if (layer.type === "symbol" && layer.layout?.["text-field"] && !/shield|ref/.test(layer.id))
      layer.layout["text-field"] = ["coalesce", ["get", "name:uk"], ["get", "name"]];
  }
  return style;
}

function groups(map: MapLibre, pins: MapPin[]): Group[] {
  const out: Group[] = [];
  for (const pin of pins) {
    const { x, y } = map.project([pin.lon, pin.lat]);
    const near = out.find((g) => Math.abs(g.x - x) < NEAR_X && Math.abs(g.y - y) < NEAR_Y);
    if (near) {
      near.pins.push(pin);
      near.ids.push(pin.id);
    } else out.push({ ids: [pin.id], pins: [pin], x, y });
  }
  return out;
}

const boundsOf = (pins: MapPin[]) => pins.reduce((b, p) => b.extend([p.lon, p.lat]), new LngLatBounds());
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export default function CityMap(props: Props) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibre | null>(null);
  const markers = useRef(new Map<string, Marker>());
  const fitted = useRef<string | null>(null);
  // Обробники карти живуть довше за рендер — читають свіжі props звідси.
  const latest = useRef(props);
  latest.current = props;

  function draw() {
    const m = map.current;
    if (!m) return;
    const { pins, picked } = latest.current;
    const next = new Map<string, Marker>();
    for (const g of groups(m, pins)) {
      const key = [...g.ids].sort().join();
      let marker = markers.current.get(key);
      if (!marker) {
        const el = document.createElement("button");
        el.type = "button";
        el.textContent = g.pins.length > 1 ? String(g.pins.length) : t("map_price", { price: g.pins[0].price_amount.toLocaleString("uk-UA") });
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          const b = boundsOf(g.pins);
          const oneSpot = b.getNorthEast().distanceTo(b.getSouthWest()) < 15;
          if (g.pins.length === 1 || oneSpot || m.getZoom() >= ZOOM_MAX - 0.1) latest.current.onPick(g.ids);
          else m.fitBounds(b, { padding: 70, maxZoom: ZOOM_MAX, animate: !calm() });
        });
        const c = boundsOf(g.pins).getCenter();
        marker = new Marker({ element: el }).setLngLat(c).addTo(m);
      }
      const on = g.ids.some((id) => picked.includes(id));
      const el = marker.getElement();
      el.classList.add("map-pin");
      el.classList.toggle("many", g.pins.length > 1);
      el.classList.toggle("on", on);
      el.setAttribute("aria-pressed", String(on));
      next.set(key, marker);
    }
    for (const [key, marker] of markers.current) if (!next.has(key)) marker.remove();
    markers.current = next;
  }

  function fit() {
    const m = map.current;
    const { pins, fitKey } = latest.current;
    if (!m || !pins.length || fitted.current === fitKey) return;
    fitted.current = fitKey;
    m.fitBounds(boundsOf(pins), { padding: { top: 90, bottom: 40, left: 56, right: 56 }, maxZoom: 14.5, animate: false });
  }

  useEffect(() => {
    const abort = new AbortController();
    const drawn = markers.current;
    brandStyle(abort.signal)
      .then((style) => {
        if (abort.signal.aborted || !box.current) return;
        const { camera, center, fitKey, inset } = latest.current;
        const m = new MapLibre({
          container: box.current,
          style,
          center: camera?.center ?? center ?? [31, 49],
          zoom: camera?.zoom ?? (center ? 11.5 : 5),
          minZoom: 5,
          maxZoom: 18,
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        m.touchZoomRotate.disableRotation();
        m.setPadding({ top: 0, left: 0, right: 0, bottom: inset });
        m.addControl(new AttributionControl({ compact: false }), "bottom-left");
        m.on("click", () => latest.current.onClear());
        m.on("moveend", () => {
          const c = m.getCenter();
          latest.current.onCamera({ center: [c.lng, c.lat], zoom: m.getZoom() }, latest.current.fitKey);
        });
        m.on("zoomend", draw);
        map.current = m;
        if (camera) fitted.current = fitKey;
        fit();
        draw();
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted) {
          console.warn("map", e);
          latest.current.onFail();
        }
      });
    return () => {
      abort.abort();
      drawn.clear();
      markers.current.clear();
      map.current?.remove();
      map.current = null;
    };
    // Карта створюється один раз; далі її ведуть ефекти нижче.
     
  }, []);

  useEffect(() => {
    fit();
    draw();
     
  }, [props.pins, props.fitKey, props.picked]);

  useEffect(() => {
    map.current?.setPadding({ top: 0, left: 0, right: 0, bottom: props.inset });
  }, [props.inset]);

  // Центр міста приходить окремим запитом: порожня карта має куди дивитись.
  const { center } = props;
  useEffect(() => {
    if (center && !latest.current.camera && !latest.current.pins.length) map.current?.jumpTo({ center, zoom: 11.5 });
  }, [center]);

  return <div ref={box} className="city-map" />;
}

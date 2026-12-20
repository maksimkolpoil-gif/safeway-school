/** Маршруты: несколько пешеходных вариантов → выбор самого безопасного; машина отдельно */

import { analyzeRoute, haversine } from "./safety.js";

// Пешеходный профиль. router.project-osrm.org/foot считать нельзя:
// он отдаёт автомобильный маршрут (около 11 м/с вместо 1,3 м/с).
const FOOT_URL = "https://routing.openstreetmap.de/routed-foot/route/v1/foot";
const VALHALLA_URL = "https://valhalla1.openstreetmap.de/route";
const CAR_URLS = [
  "https://routing.openstreetmap.de/routed-car/route/v1/driving",
  "https://router.project-osrm.org/route/v1/driving",
];

const VALHALLA_TYPE = {
  1: ["depart", ""],
  2: ["depart", "right"],
  3: ["depart", "left"],
  4: ["arrive", ""],
  5: ["arrive", "right"],
  6: ["arrive", "left"],
  7: ["new name", "straight"],
  8: ["continue", "straight"],
  9: ["turn", "slight right"],
  10: ["turn", "right"],
  11: ["turn", "sharp right"],
  12: ["turn", "uturn"],
  13: ["turn", "uturn"],
  14: ["turn", "sharp left"],
  15: ["turn", "left"],
  16: ["turn", "slight left"],
  17: ["turn", "slight right"],
  18: ["turn", "slight right"],
  19: ["turn", "slight left"],
  20: ["turn", "slight right"],
  21: ["turn", "slight left"],
  22: ["fork", "slight left"],
  23: ["fork", "slight right"],
  24: ["roundabout", ""],
  25: ["roundabout", ""],
  26: ["notification", ""],
  27: ["notification", ""],
  40: ["notification", ""],
};

async function fetchJson(url, { ms = 9000, method = "GET", body } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      method,
      body,
      signal: ctrl.signal,
      headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function osrm(base, points, ms = 9000) {
  const coords = points.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const data = await fetchJson(`${base}/${coords}?overview=full&geometries=geojson&steps=true`, { ms });
  if (!data.routes?.length) throw new Error("Маршрут не найден");
  return data.routes[0];
}

function decodePolyline(str, precision) {
  const factor = 10 ** precision;
  let index = 0;
  let lat = 0;
  let lon = 0;
  const coordinates = [];
  while (index < str.length) {
    let shift = 0;
    let result = 0;
    let byte;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;
    coordinates.push([lon / factor, lat / factor]);
  }
  return coordinates;
}

function cleanInstruction(text) {
  return String(text || "")
    .replace(/\.\s*,/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Запасной пешеходный маршрутизатор, если OSRM не ответил */
async function valhallaFoot(points, ms = 8000) {
  const data = await fetchJson(VALHALLA_URL, {
    ms,
    method: "POST",
    body: JSON.stringify({
      locations: points.map((p) => ({ lat: p.lat, lon: p.lon })),
      costing: "pedestrian",
      directions_options: { language: "ru", units: "kilometers" },
    }),
  });
  const trip = data.trip;
  const legs = trip?.legs || [];
  if (!legs.length || !legs[0]?.shape) throw new Error(data.error || "Маршрут не найден");
  const coordinates = [];
  const steps = [];
  for (const leg of legs) {
    const part = decodePolyline(leg.shape, 6);
    coordinates.push(...part);
    for (const m of leg.maneuvers || []) {
      const [type, modifier] = VALHALLA_TYPE[m.type] || ["notification", ""];
      const at = part[Math.min(m.begin_shape_index || 0, Math.max(part.length - 1, 0))] || part[0];
      steps.push({
        distance: Math.round((m.length || 0) * 1000),
        name: "",
        instruction: cleanInstruction(m.instruction),
        maneuver: { type, modifier, location: at },
      });
    }
  }
  return {
    distance: Math.round((trip.summary?.length || 0) * 1000),
    duration: trip.summary?.time || 0,
    geometry: { coordinates },
    legs: [{ steps }],
  };
}

function isWalkPace(route) {
  return route?.distance > 20 && route.duration > 0 && route.distance / route.duration < 2.5;
}

function assertWalk(route) {
  if (!isWalkPace(route)) throw new Error("Это не пеший маршрут");
  return route;
}

/** Два пешеходных сервера сразу. Ответ со скоростью машины не принимается. */
async function footRoute(points, ms = 9000) {
  const once = (timeout) => Promise.any([
    osrm(FOOT_URL, points, timeout).then(assertWalk),
    valhallaFoot(points, timeout).then(assertWalk),
  ]);
  try {
    return await once(ms);
  } catch {
    try {
      return await once(12000);
    } catch {
      throw new Error("Пеший маршрут не построился. Нажмите «Построить» ещё раз.");
    }
  }
}

/** Промежуточные точки слева/справа от прямой — чтобы получить разные варианты пути */
function viaPoints(from, to) {
  const L = haversine(from, to);
  if (L < 350) return [];
  const kx = 111320 * Math.cos((from.lat * Math.PI) / 180);
  const ky = 110540;
  const dx = (to.lon - from.lon) * kx;
  const dy = (to.lat - from.lat) * ky;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const mid = { lat: (from.lat + to.lat) / 2, lon: (from.lon + to.lon) / 2 };
  return [0.22, -0.22, 0.4, -0.4].map((f) => {
    const off = Math.sign(f) * Math.min(900, Math.max(150, Math.abs(f) * L));
    return { lat: mid.lat + (ny * off) / ky, lon: mid.lon + (nx * off) / kx };
  });
}

function pack(route, mode) {
  const latlngs = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  return {
    mode,
    route,
    latlngs,
    distance: route.distance,
    duration: route.duration,
    steps: extractSteps(route, mode),
  };
}

function rankOptions(routes, ctx) {
  const minDist = Math.min(...routes.map((r) => r.distance));
  const unique = [];
  for (const r of routes.sort((a, b) => a.distance - b.distance)) {
    if (r.distance > minDist * 1.6 + 300) continue;
    if (unique.some((u) => Math.abs(u.distance - r.distance) / u.distance < 0.02)) continue;
    unique.push(r);
  }

  const options = unique.map((r) => {
    const opt = pack(r, "foot");
    opt.safety = analyzeRoute(opt, ctx);
    opt.extraPct = Math.round((r.distance / minDist - 1) * 100);
    opt.rank = opt.safety.score - 35 * (r.distance / minDist - 1) - (opt.safety.critical ? 30 : 0);
    return opt;
  });
  options.sort((a, b) => b.rank - a.rank);
  return { best: options[0], others: options.slice(1) };
}

/** Быстро: только прямой пешеходный путь (показываем сразу) */
export async function buildDirectWalk(from, to, ctx) {
  const route = await footRoute([from, to]);
  return { ...rankOptions([route], ctx), raw: route };
}

/** В фоне: обходные варианты через промежуточные точки, выбор самого безопасного */
export async function buildWalkAlternatives(from, to, ctx, directRaw) {
  const vias = viaPoints(from, to);
  if (!vias.length) return { best: null, others: [], tried: 0 };
  const settled = await Promise.allSettled(vias.map((v) => footRoute([from, v, to], 7000)));
  const extra = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
  if (!extra.length) return { best: null, others: [], tried: vias.length };
  return { ...rankOptions([directRaw, ...extra], ctx), tried: vias.length };
}

export function rescoreWalk(option, ctx) {
  option.safety = analyzeRoute(option, ctx);
  return option;
}

export async function buildWalkThrough(points, ctx) {
  const route = await footRoute(points);
  return { ...rankOptions([route], ctx), raw: route };
}

export async function buildDriveThrough(points) {
  try {
    const route = await Promise.any(CAR_URLS.map((u) => osrm(u, points, 8000)));
    return pack(route, "car");
  } catch {
    return null;
  }
}

export async function buildDrivingRoute(from, to) {
  try {
    const route = await Promise.any(CAR_URLS.map((u) => osrm(u, [from, to], 8000)));
    return pack(route, "car");
  } catch {
    return null;
  }
}

function extractSteps(route, mode) {
  const steps = [];
  const legs = route.legs || [];
  legs.forEach((leg, li) => {
    (leg.steps || []).forEach((step) => {
      const type = step.maneuver?.type || "continue";
      if (type === "arrive" && li < legs.length - 1) return;
      if (type === "depart" && li > 0) return;
      const name = step.name ? ` по «${step.name}»` : "";
      const modifier = step.maneuver?.modifier || "";
      steps.push({
        text: step.instruction || translateStep(type, modifier, name, mode),
        distance: step.distance || 0,
        location: step.maneuver?.location,
        name: step.name || "",
        type,
        modifier,
      });
    });
  });
  return steps;
}

function translateStep(type, modifier, roadName, mode) {
  const mod = {
    left: "налево",
    right: "направо",
    straight: "прямо",
    "slight left": "чуть левее",
    "slight right": "чуть правее",
    "sharp left": "резко налево",
    "sharp right": "резко направо",
    uturn: "разворот",
  };
  const start = mode === "car" ? "Начните движение" : "Начните движение пешком";
  if (type === "depart") return `${start}${roadName}`;
  if (type === "arrive") return "Вы на месте";
  if (type === "turn") return `Поверните ${mod[modifier] || modifier}${roadName}`;
  if (type === "new name") return `Продолжайте${roadName}`;
  if (type === "continue") return `Двигайтесь прямо${roadName}`;
  if (type === "roundabout" || type === "rotary") return `На круге: ${mod[modifier] || "нужный съезд"}${roadName}`;
  if (type === "end of road") return `В конце дороги ${mod[modifier] || "поверните"}${roadName}`;
  if (type === "merge") return `Перестройтесь${roadName}`;
  if (type === "fork") return `На развилке ${mod[modifier] || ""}${roadName}`;
  return `Далее${roadName || ": продолжайте путь"}`;
}

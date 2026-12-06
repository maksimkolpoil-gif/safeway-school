// Скачивает данные OpenStreetMap по Волгодонску и сохраняет в data/city-data.json.
// Запуск: node tools/build-city-data.mjs [готовый-ответ-overpass.json]
import { readFile, writeFile } from "node:fs/promises";

const BBOX = "47.47,42.03,47.58,42.33";
const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

export const QUERY = `
[out:json][timeout:170];
(
  node["highway"="crossing"](${BBOX});
  node["highway"="traffic_signals"](${BBOX});
  node["railway"~"^(level_crossing|crossing)$"](${BBOX});
  way["highway"]["bridge"](${BBOX});
  way["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link)$"](${BBOX});
  way["landuse"="construction"](${BBOX});
  way["highway"="construction"](${BBOX});
)->.a;
.a out tags geom;
(
  nwr["amenity"~"^(school|kindergarten|police|hospital|clinic|pharmacy|fire_station)$"](${BBOX});
  nwr["shop"~"^(supermarket|mall)$"](${BBOX});
);
out center tags;
`;

const r5 = (x) => Math.round(x * 1e5) / 1e5;

function haversine(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

async function fetchOverpass() {
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        body: `data=${encodeURIComponent(QUERY)}`,
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      });
      if (res.ok) return await res.json();
    } catch (e) {
      console.warn(url, e.message);
    }
  }
  throw new Error("Overpass недоступен");
}

function crossingKind(t) {
  const c = (t.crossing || "").toLowerCase();
  if (t.highway === "traffic_signals" || c === "traffic_signals") return "s";
  if (["zebra", "marked", "uncontrolled"].includes(c) || t.crossing_ref === "zebra") return "z";
  return "u";
}

const geom = (el) => (el.geometry || []).map((p) => [r5(p.lat), r5(p.lon)]);

function grid(points) {
  const g = new Map();
  for (const p of points) {
    const k = `${Math.floor(p[0] / 0.002)}:${Math.floor(p[1] / 0.002)}`;
    (g.get(k) || g.set(k, []).get(k)).push(p);
  }
  return (lat, lon) => {
    const i = Math.floor(lat / 0.002);
    const j = Math.floor(lon / 0.002);
    const out = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) out.push(...(g.get(`${i + di}:${j + dj}`) || []));
    return out;
  };
}

function resample(g, step) {
  const out = [g[0]];
  for (let i = 1; i < g.length; i++) {
    const d = haversine(g[i - 1], g[i]);
    const n = Math.floor(d / step);
    for (let k = 1; k <= n; k++) {
      const t = (k * step) / d;
      out.push([r5(g[i - 1][0] + (g[i][0] - g[i - 1][0]) * t), r5(g[i - 1][1] + (g[i][1] - g[i - 1][1]) * t)]);
    }
    out.push(g[i]);
  }
  return out;
}

const files = process.argv.slice(2);
const data = files.length
  ? { elements: (await Promise.all(files.map(async (f) => JSON.parse(await readFile(f, "utf8")).elements))).flat() }
  : await fetchOverpass();
const out = {
  meta: { city: "Волгодонск", bbox: BBOX, built: new Date().toISOString(), source: "OpenStreetMap" },
  crossings: [],
  railCrossings: [],
  majorRoads: [],
  bridges: [],
  construction: [],
  pois: [],
  noCross: [],
  junctions: [],
};

for (const el of data.elements) {
  const t = el.tags || {};
  if (el.type === "node" && /^(level_crossing|crossing)$/.test(t.railway || "")) {
    out.railCrossings.push([r5(el.lat), r5(el.lon)]);
  } else if (el.type === "node" && (t.highway === "crossing" || t.highway === "traffic_signals")) {
    out.crossings.push([r5(el.lat), r5(el.lon), crossingKind(t)]);
  } else if (t.amenity || t.shop) {
    const c = el.center || el;
    if (c.lat) out.pois.push({ type: t.amenity || "shop", name: t.name || "", lat: r5(c.lat), lon: r5(c.lon) });
  } else if (el.type === "way" && el.geometry) {
    const hw = t.highway || "";
    if (t.landuse === "construction" || hw === "construction") {
      const g = geom(el);
      const c = [g.reduce((s, p) => s + p[0], 0) / g.length, g.reduce((s, p) => s + p[1], 0) / g.length];
      const r = Math.max(...g.map((p) => haversine(c, p)));
      if (r < 500) out.construction.push([r5(c[0]), r5(c[1]), Math.round(Math.max(r, 20))]);
      continue;
    }
    if (t.bridge && t.bridge !== "no") {
      out.bridges.push({ n: t.name || "", hw, foot: t.foot || "", sw: t.sidewalk || "", g: geom(el) });
    }
    if (/^(motorway|trunk|primary|secondary)/.test(hw)) {
      out.majorRoads.push({ n: t.name || "", hw, sw: t.sidewalk || "", g: geom(el) });
    }
  }
}

// Участки крупных дорог, где рядом нет перехода — переходить нельзя
const nearCross = grid(out.crossings);
for (const road of out.majorRoads) {
  if (/_link$/.test(road.hw)) continue;
  let run = [];
  for (const p of resample(road.g, 20)) {
    const ok = nearCross(p[0], p[1]).some((c) => haversine(p, c) < 70);
    if (!ok) run.push(p);
    else {
      if (run.length >= 4) out.noCross.push(run);
      run = [];
    }
  }
  if (run.length >= 4) out.noCross.push(run);
}

// Перекрёстки крупных дорог: со светофором или без
const vertices = new Map();
out.majorRoads.forEach((road, wi) => {
  road.g.forEach((p, idx) => {
    const k = `${p[0]},${p[1]}`;
    const isEnd = idx === 0 || idx === road.g.length - 1;
    (vertices.get(k) || vertices.set(k, []).get(k)).push({ wi, n: road.n, isEnd });
  });
});
const signals = out.crossings.filter((c) => c[2] === "s");
const nearSignal = grid(signals);
for (const [k, list] of vertices) {
  const ways = new Set(list.map((x) => x.wi));
  const names = new Set(list.map((x) => x.n).filter(Boolean));
  if (ways.size < 2 || names.size < 2) continue;
  if (!(list.length >= 3 || list.some((x) => !x.isEnd))) continue;
  const p = k.split(",").map(Number);
  if (out.junctions.some((j) => haversine(j, p) < 80)) continue;
  const regulated = nearSignal(p[0], p[1]).some((c) => haversine(p, c) < 70);
  out.junctions.push([p[0], p[1], regulated ? "s" : "x", [...names].filter(Boolean).join(" / ")]);
}

await writeFile(new URL("../data/city-data.json", import.meta.url), JSON.stringify(out));
console.log({
  crossings: out.crossings.length,
  railCrossings: out.railCrossings.length,
  majorRoads: out.majorRoads.length,
  bridges: out.bridges.length,
  construction: out.construction.length,
  pois: out.pois.length,
  noCross: out.noCross.length,
  noCrossPoints: out.noCross.reduce((s, r) => s + r.length, 0),
  junctions: out.junctions.length,
  junctionsNoSignal: out.junctions.filter((j) => j[2] === "x").length,
});

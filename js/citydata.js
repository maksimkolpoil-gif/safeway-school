/** Данные OpenStreetMap по городу + быстрый пространственный индекс (сетка) */

export const CELL = 0.002; // ≈ 220 м по широте

const cellKey = (i, j) => `${i}:${j}`;
const cellOf = (lat, lon) => [Math.floor(lat / CELL), Math.floor(lon / CELL)];

function push(grid, k, item) {
  const list = grid.get(k);
  if (list) list.push(item);
  else grid.set(k, [item]);
}

function indexPoints(points, toLatLon) {
  const grid = new Map();
  for (const p of points) {
    const [lat, lon] = toLatLon(p);
    const [i, j] = cellOf(lat, lon);
    push(grid, cellKey(i, j), p);
  }
  return grid;
}

function indexLines(lines) {
  const grid = new Map();
  for (const line of lines) {
    const g = line.g;
    for (let n = 1; n < g.length; n++) {
      const a = g[n - 1];
      const b = g[n];
      const seg = { a, b, line };
      const steps = Math.max(
        1,
        Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / CELL)
      );
      const seen = new Set();
      for (let s = 0; s <= steps; s++) {
        const [i, j] = cellOf(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
        const k = cellKey(i, j);
        if (seen.has(k)) continue;
        seen.add(k);
        push(grid, k, seg);
      }
    }
  }
  return grid;
}

export function nearby(grid, lat, lon) {
  const [i, j] = cellOf(lat, lon);
  const out = [];
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      const c = grid.get(cellKey(i + di, j + dj));
      if (c) for (const x of c) out.push(x);
    }
  }
  return out;
}

export async function loadCityData(url) {
  const raw = await fetch(url).then((r) => r.json());
  const [s, w, n, e] = raw.meta.bbox.split(",").map(Number);
  const railCrossings = raw.railCrossings || [];
  const junctions = raw.junctions || [];
  const construction = raw.construction || [];
  return {
    meta: raw.meta,
    bbox: { s, w, n, e },
    raw,
    crossings: indexPoints(raw.crossings, (c) => [c[0], c[1]]),
    roads: indexLines(raw.majorRoads),
    bridges: indexLines(raw.bridges),
    pois: indexPoints(raw.pois, (p) => [p.lat, p.lon]),
    rail: indexPoints(railCrossings, (c) => [c[0], c[1]]),
    junctions: indexPoints(junctions, (j) => [j[0], j[1]]),
    construction: indexPoints(construction, (c) => [c[0], c[1]]),
  };
}

export function insideCity(city, lat, lon) {
  if (!city) return false;
  const b = city.bbox;
  return lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e;
}

import { haversine } from "./safety.js";

const SLUG = "safeway-marks-vdonsk-4587";
const TOKEN = "deed_tok_H3HieMvYQrk8zQWe-480vH4L8svqKjAi";
const API = `https://deed.page/v1/sites/${SLUG}`;
const NEAR_M = 40;
const MAX_ITEMS = 400;

export const HAZARD_TTL_DAYS = {
  dark: 30,
  sidewalk: 45,
  crossing: 30,
  dogs: 14,
  build: 21,
  people: 7,
};

const TYPES = new Set(Object.keys(HAZARD_TTL_DAYS));

export function hazardTtlMs(type) {
  return (HAZARD_TTL_DAYS[type] || 21) * 86400000;
}

export function normalizeMark(raw) {
  if (!raw || typeof raw !== "object") return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const type = String(raw.type || "");
  if (!TYPES.has(type)) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const ts = Number(raw.ts);
  const exp = Number(raw.exp);
  const id = String(raw.id || "");
  if (!id || id.length > 80) return null;
  if (!Number.isFinite(ts) || !Number.isFinite(exp)) return null;
  return {
    id,
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    type,
    ts,
    exp,
  };
}

export function activeMarks(items, now = Date.now()) {
  return items.filter((item) => item.exp > now);
}

export function duplicateMark(items, mark) {
  return items.find((item) => item.id !== mark.id && item.type === mark.type && haversine(item, mark) <= NEAR_M) || null;
}

function cap(items) {
  return items.sort((a, b) => b.ts - a.ts).slice(0, MAX_ITEMS);
}

function applyChanges(items, changes, now = Date.now()) {
  let next = activeMarks(items, now);
  for (const change of changes) {
    if (!change) continue;
    if (change.op === "remove") {
      next = next.filter((item) => item.id !== change.id);
      continue;
    }
    const mark = normalizeMark(change.item);
    if (!mark || mark.exp <= now) continue;
    if (next.some((item) => item.id === mark.id)) continue;
    if (duplicateMark(next, mark)) continue;
    next.push(mark);
  }
  return cap(next);
}

function versionNumber(etag) {
  const match = String(etag || "").match(/v(\d+)/i);
  return match ? Number(match[1]) : 0;
}

async function readBoard() {
  const meta = await fetch(API, { cache: "no-store" });
  if (!meta.ok) throw new Error("board-meta");
  const etag = meta.headers.get("etag") || "";
  const version = versionNumber(etag);
  if (!version) throw new Error("board-version");
  const file = await fetch(`https://v${version}--${SLUG}.deed.page/hazards.json`, { cache: "no-store" });
  if (!file.ok) throw new Error("board-file");
  const data = await file.json();
  const items = Array.isArray(data.items) ? data.items.map(normalizeMark).filter(Boolean) : [];
  return { etag, version, items };
}

async function writeBoard(items, etag) {
  const payload = JSON.stringify({ items: items.map(normalizeMark).filter(Boolean) });
  return fetch(API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
      "If-Match": etag,
      "X-Client": "safeway-school",
    },
    body: JSON.stringify({ files: { "hazards.json": payload } }),
  });
}

export async function fetchMarks() {
  const board = await readBoard();
  return activeMarks(board.items);
}

export async function changeMarks(changes) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    const board = await readBoard();
    const current = activeMarks(board.items);
    const next = applyChanges(board.items, changes);
    const same = next.length === current.length && next.every((item) => current.some((have) => have.id === item.id));
    if (same) return current;
    const res = await writeBoard(next, board.etag);
    lastStatus = res.status;
    if (res.ok) return activeMarks(next);
    if (res.status === 409 || res.status === 412 || res.status === 428) {
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
      continue;
    }
    break;
  }
  const error = new Error("board-write");
  error.status = lastStatus;
  throw error;
}

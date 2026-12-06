/** Навигационный движок: привязка к маршруту, следующий манёвр, остаток пути, переходы впереди */

import { haversine } from "./safety.js";

function project(nav, p, i0 = 0, i1 = nav.pts.length - 1) {
  const kx = 111320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110540;
  const from = Math.max(0, i0);
  const to = Math.min(i1, nav.pts.length - 1);
  let best = null;
  for (let i = from; i < to; i++) {
    const a = nav.pts[i];
    const b = nav.pts[i + 1];
    const ax = (a[1] - p.lon) * kx;
    const ay = (a[0] - p.lat) * ky;
    const dx = (b[1] - a[1]) * kx;
    const dy = (b[0] - a[0]) * ky;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || d < best.d) {
      best = {
        i,
        d,
        s: nav.cum[i] + t * (nav.cum[i + 1] - nav.cum[i]),
        lat: a[0] + (b[0] - a[0]) * t,
        lon: a[1] + (b[1] - a[1]) * t,
        bearing: len2 ? (Math.atan2(dx, dy) * 180) / Math.PI : 0,
      };
    }
  }
  return best || { i: 0, d: Infinity, s: 0, lat: nav.pts[0][0], lon: nav.pts[0][1], bearing: 0 };
}

export function prepareNavigation(route) {
  const pts = route.latlngs;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + haversine({ lat: pts[i - 1][0], lon: pts[i - 1][1] }, { lat: pts[i][0], lon: pts[i][1] }));
  }
  const nav = { pts, cum, total: cum[cum.length - 1] || 1, lastIdx: 0, mode: route.mode };
  nav.speed = route.duration ? nav.total / route.duration : 1.3;

  let from = 0;
  nav.steps = (route.steps || []).map((st, idx) => {
    let at = 0;
    if (st.location) {
      const r = project(nav, { lat: st.location[1], lon: st.location[0] }, from);
      at = r.s;
      from = r.i;
    }
    return { ...st, at, idx };
  });

  nav.crossings = (route.safety?.crossings || [])
    .map((c) => ({ ...c, at: project(nav, c).s }))
    .sort((a, b) => a.at - b.at);

  return nav;
}

/** Мелкие изломы линии — не повороты. Их не озвучиваем. */
function isManeuver(step) {
  if (!step) return false;
  if (step.type === "arrive" || step.type === "roundabout" || step.type === "rotary" || step.type === "notification") return true;
  if (step.type === "depart" || step.type === "continue" || step.type === "new name" || step.type === "merge") return false;
  if (step.type === "end of road" || step.type === "fork") return true;
  if ((step.distance || 0) < 18) return false;
  return true;
}

function upcoming(nav, s) {
  const steps = nav.steps || [];
  let next = null;
  let nextIdx = -1;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.at <= s + 8 || !isManeuver(step)) continue;
    if (step.type === "arrive" && step.at - s > 70) continue;
    next = step;
    nextIdx = i;
    break;
  }
  let after = null;
  for (let i = nextIdx + 1; i < steps.length; i++) {
    if (isManeuver(steps[i]) && steps[i].type !== "arrive") {
      after = steps[i];
      break;
    }
  }
  return { next, after };
}

/** Где мы на маршруте и что дальше */
export function trackPosition(nav, pos) {
  let r = project(nav, pos, nav.lastIdx - 3, nav.lastIdx + 80);
  if (r.d > 35) {
    const full = project(nav, pos);
    if (full.d < r.d) r = full;
  }
  nav.lastIdx = r.i;
  const s = r.s;

  const { next, after } = upcoming(nav, s);
  const crossing = nav.crossings.find((c) => c.at > s - 8 && c.at - s < 55) || null;
  const remaining = Math.max(0, nav.total - s);

  return {
    snapped: r,
    s,
    offRoute: r.d,
    remaining,
    remainingTime: remaining / nav.speed,
    progress: Math.min(1, s / nav.total),
    next,
    toNext: next ? Math.max(0, next.at - s) : 0,
    after,
    crossing,
    toCrossing: crossing ? Math.max(0, crossing.at - s) : null,
  };
}

/** Точка на маршруте на расстоянии s от начала (для демо-прохода) */
export function pointAt(nav, s) {
  const target = Math.max(0, Math.min(nav.total, s));
  let i = 1;
  while (i < nav.cum.length - 1 && nav.cum[i] < target) i++;
  const a = nav.pts[i - 1];
  const b = nav.pts[i];
  const seg = nav.cum[i] - nav.cum[i - 1] || 1;
  const t = (target - nav.cum[i - 1]) / seg;
  return { lat: a[0] + (b[0] - a[0]) * t, lon: a[1] + (b[1] - a[1]) * t };
}

/** Пройденная часть маршрута — чтобы закрасить её серым */
export function passedLine(nav, track) {
  const out = nav.pts.slice(0, track.snapped.i + 1);
  out.push([track.snapped.lat, track.snapped.lon]);
  return out;
}

const TURN_ANGLE = {
  straight: 0,
  "slight right": 40,
  right: 90,
  "sharp right": 135,
  uturn: 180,
  "sharp left": -135,
  left: -90,
  "slight left": -40,
};

/** Иконка манёвра — своя SVG-стрелка */
export function maneuverSvg(step, size = 44) {
  if (!step) return "";
  if (step.type === "arrive") {
    return `<svg width="${size}" height="${size}" viewBox="0 0 48 48"><path d="M14 42V8" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M14 9h22l-5 7 5 7H14z" fill="currentColor"/></svg>`;
  }
  if (step.type === "roundabout" || step.type === "rotary") {
    return `<svg width="${size}" height="${size}" viewBox="0 0 48 48"><circle cx="24" cy="26" r="9" fill="none" stroke="currentColor" stroke-width="4"/><path d="M24 44V35M33 26h9M38 21l5 5-5 5" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
  const angle = TURN_ANGLE[step.modifier] ?? 0;
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" style="transform:rotate(${angle}deg)"><path d="M24 42V12" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><path d="M13 21 24 9l11 12" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

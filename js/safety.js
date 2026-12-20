/** Оценка безопасности пешеходного маршрута по реальным данным OpenStreetMap */

import { nearby, insideCity } from "./citydata.js";

export function haversine(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Тёмное время суток (упрощённо по месяцу) */
export function isNight(date = new Date()) {
  const m = date.getMonth();
  const h = date.getHours() + date.getMinutes() / 60;
  const winter = m <= 1 || m >= 9;
  const dusk = winter ? 17 : 20.5;
  const dawn = winter ? 7.5 : 5.5;
  return h >= dusk || h < dawn;
}

const CROSSING_RANK = { s: 0, z: 1, u: 2 };

function resample(latlngs, stepM) {
  const out = [latlngs[0]];
  let carry = 0;
  for (let i = 1; i < latlngs.length; i++) {
    const a = latlngs[i - 1];
    const b = latlngs[i];
    const d = haversine({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    if (d === 0) continue;
    let pos = stepM - carry;
    while (pos <= d) {
      const t = pos / d;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      pos += stepM;
    }
    carry = d - (pos - stepM);
  }
  const last = latlngs[latlngs.length - 1];
  out.push(last);
  return out;
}

export function analyzeRoute(route, ctx) {
  const { latlngs, distance } = route;
  const { city, zones = [], hazards = [], night = isNight() } = ctx;

  const midLat = latlngs[Math.floor(latlngs.length / 2)][0];
  const kx = 111320 * Math.cos((midLat * Math.PI) / 180);
  const ky = 110540;
  const P = (ll) => [ll[1] * kx, ll[0] * ky];

  const distToSeg = (p, a, b) => {
    const [px, py] = P(p);
    const [ax, ay] = P(a);
    const [bx, by] = P(b);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  };

  const intersect = (p1, p2, p3, p4) => {
    const [x1, y1] = P(p1);
    const [x2, y2] = P(p2);
    const [x3, y3] = P(p3);
    const [x4, y4] = P(p4);
    const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
    if (Math.abs(den) < 1e-9) return null;
    const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
    const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
    if (t < 0 || t > 1 || u < 0 || u > 1) return null;
    return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
  };

  const STEP = 15;
  const samples = resample(latlngs, STEP);
  const level = new Array(samples.length).fill(0); // 0 ok · 1 осторожно · 2 опасно
  const raise = (i, v) => {
    if (i >= 0 && i < level.length && level[i] < v) level[i] = v;
  };
  const raiseAround = (lat, lon, radius, v) => {
    for (let i = 0; i < samples.length; i++) {
      const d = haversine({ lat, lon }, { lat: samples[i][0], lon: samples[i][1] });
      if (d <= radius) raise(i, v);
    }
  };

  const hasCity = insideCity(city, latlngs[0][0], latlngs[0][1]) ||
    insideCity(city, latlngs[latlngs.length - 1][0], latlngs[latlngs.length - 1][1]);

  let score = 100;
  let critical = false;
  const plus = [];
  const minus = [];
  const markers = [];
  const stats = {
    crossings: { s: 0, z: 0, u: 0, none: 0 },
    alongMajorM: 0,
    noSidewalkM: 0,
    bridgeM: 0,
    farRatio: 0,
    pois: 0,
    hazards: 0,
  };

  const events = [];
  if (hasCity) {
    // 1. Переходы через крупные дороги
    for (let k = 1; k < samples.length; k++) {
      const a = samples[k - 1];
      const b = samples[k];
      const cand = nearby(city.roads, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      for (const seg of cand) {
        const x = intersect(a, b, seg.a, seg.b);
        if (!x) continue;
        const dup = events.some(
          (e) => haversine({ lat: e.lat, lon: e.lon }, { lat: x[0], lon: x[1] }) < 45
        );
        if (dup) continue;

        let best = null;
        for (const c of nearby(city.crossings, x[0], x[1])) {
          const d = haversine({ lat: x[0], lon: x[1] }, { lat: c[0], lon: c[1] });
          if (d > 30) continue;
          const r = CROSSING_RANK[c[2]];
          if (!best || r < best.r || (r === best.r && d < best.d)) best = { c, r, d };
        }
        const kind = best ? best.c[2] : "none";
        events.push({ lat: x[0], lon: x[1], kind, road: seg.line.n, hw: seg.line.hw, k });
      }
    }

    for (const e of events) {
      stats.crossings[e.kind] += 1;
      const roadName = e.road ? ` (${e.road})` : "";
      if (e.kind === "s") {
        score -= 1;
      } else if (e.kind === "z") {
        score -= 4;
        raise(e.k, 1);
      } else if (e.kind === "u") {
        score -= 9;
        raise(e.k, 1);
        raise(e.k - 1, 1);
        markers.push({ lat: e.lat, lon: e.lon, level: 1, text: `Нерегулируемый переход${roadName}: посмотрите по сторонам` });
      } else {
        score -= 20;
        if (/^(trunk|primary|motorway)/.test(e.hw)) critical = true;
        for (let d = -2; d <= 2; d++) raise(e.k + d, 2);
        markers.push({ lat: e.lat, lon: e.lon, level: 2, text: `На карте рядом нет отмеченного перехода${roadName}` });
      }
    }

    const c = stats.crossings;
    if (c.s) plus.push(`Переходов со светофором: ${c.s}`);
    if (c.z) plus.push(`Переходов по зебре: ${c.z}`);
    if (c.u) minus.push(`Нерегулируемых переходов: ${c.u} — нужно быть внимательным`);
    if (c.none) minus.push(`Крупная дорога, а перехода на карте рядом нет: ${c.none}`);
    if (!events.length) plus.push("Маршрут не пересекает крупные дороги");

    // 2. Вдоль оживлённых дорог, мосты
    const bridgeNames = new Set();
    let farSamples = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      let nearMajor = null;
      let minD = Infinity;
      for (const seg of nearby(city.roads, s[0], s[1])) {
        const d = distToSeg(s, seg.a, seg.b);
        if (d < minD) minD = d;
        if (d <= 14) {
          nearMajor = seg.line;
          if (seg.line.sw === "no") break;
        }
      }
      if (minD > 120) farSamples += 1;
      if (nearMajor) {
        stats.alongMajorM += STEP;
        raise(i, 1);
        if (nearMajor.sw === "no") {
          stats.noSidewalkM += STEP;
          raise(i, 2);
        }
      }

      for (const seg of nearby(city.bridges, s[0], s[1])) {
        const hw = seg.line.hw;
        if (/^(footway|path|pedestrian|cycleway|steps)$/.test(hw)) continue;
        if (distToSeg(s, seg.a, seg.b) <= 16) {
          stats.bridgeM += STEP;
          raise(i, seg.line.foot === "no" ? 2 : 1);
          if (seg.line.foot === "no") critical = true;
          bridgeNames.add(seg.line.n || "мост / путепровод");
          break;
        }
      }
    }

    const total = Math.max(distance, 1);
    stats.farRatio = farSamples / samples.length;
    if (night && stats.farRatio > 0.3) {
      score -= Math.round(15 * stats.farRatio);
      minus.push(
        `${Math.round(stats.farRatio * 100)}% пути далеко от крупных дорог. Фонари на карте не отмечены, ночью там может быть темнее`
      );
    }
    const majorRatio = stats.alongMajorM / total;
    if (majorRatio > 0.05) {
      score -= Math.round(22 * majorRatio);
      minus.push(`Вдоль крупных дорог по карте: ${Math.round(majorRatio * 100)}% пути`);
    } else {
      plus.push("По карте путь в основном не вдоль крупных дорог");
    }
    if (stats.noSidewalkM > 0) {
      score -= Math.min(30, Math.round((stats.noSidewalkM / total) * 60) + 10);
      minus.push(`На карте отмечен участок без тротуара: ~${Math.round(stats.noSidewalkM)} м`);
    }
    if (stats.bridgeM > 0) {
      score -= 10;
      minus.push(`Мост/путепровод (${[...bridgeNames].slice(0, 2).join(", ")}): идти только по тротуару`);
    }

    // 3. Железнодорожные переезды, опасные перекрёстки, стройки
    const seenRail = new Set();
    const seenJunction = new Set();
    const seenBuild = new Set();
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const here = { lat: s[0], lon: s[1] };
      for (const r of nearby(city.rail, s[0], s[1])) {
        if (seenRail.has(r) || haversine(here, { lat: r[0], lon: r[1] }) > 25) continue;
        seenRail.add(r);
        events.push({ lat: r[0], lon: r[1], kind: "rail", road: "", k: i });
        for (let d = -2; d <= 2; d++) raise(i + d, 2);
      }
      for (const j of nearby(city.junctions, s[0], s[1])) {
        if (j[2] !== "x" || seenJunction.has(j) || haversine(here, { lat: j[0], lon: j[1] }) > 30) continue;
        seenJunction.add(j);
        for (let d = -2; d <= 2; d++) raise(i + d, 1);
        markers.push({ lat: j[0], lon: j[1], level: 1, text: `Крупный перекрёсток${j[3] ? ` (${j[3]})` : ""}: переходи только по переходу` });
      }
      for (const c of nearby(city.construction, s[0], s[1])) {
        if (seenBuild.has(c) || haversine(here, { lat: c[0], lon: c[1] }) > c[2] + 20) continue;
        seenBuild.add(c);
        raise(i, 1);
      }
    }
    if (seenRail.size) {
      score -= 8 * seenRail.size;
      minus.push(`Железнодорожный переезд: ${seenRail.size} — остановись и посмотри в обе стороны`);
    }
    if (seenJunction.size) {
      score -= 5 * seenJunction.size;
      minus.push(`Крупных перекрёстков на пути: ${seenJunction.size}`);
    }
    if (seenBuild.size) {
      score -= 5;
      minus.push("Рядом стройка — смотри под ноги и не заходи за ограждение");
    }

    // 4. Людные и охраняемые места рядом
    const seenPoi = new Set();
    for (let i = 0; i < samples.length; i += 4) {
      for (const p of nearby(city.pois, samples[i][0], samples[i][1])) {
        if (seenPoi.has(p)) continue;
        if (haversine({ lat: p.lat, lon: p.lon }, { lat: samples[i][0], lon: samples[i][1] }) <= 80) {
          seenPoi.add(p);
        }
      }
    }
    stats.pois = seenPoi.size;
    if (seenPoi.size) {
      score += Math.min(8, seenPoi.size * 2);
      const kinds = new Set([...seenPoi].map((p) => p.type));
      const names = {
        school: "школы",
        kindergarten: "детсады",
        police: "полиция",
        hospital: "больница",
        clinic: "поликлиника",
        pharmacy: "аптеки",
        fire_station: "пожарная часть",
        shop: "магазины",
      };
      plus.push(`Рядом людные места: ${[...kinds].map((k) => names[k] || k).join(", ")}`);
    }
  } else {
    minus.push("Подробные данные о переходах есть только по Волгодонску — оценка приблизительная");
    score -= 10;
  }

  // 4. Известные безопасные зоны и отметки пользователей
  for (const z of zones) {
    if (samples.some((s) => haversine({ lat: z.lat, lon: z.lon }, { lat: s[0], lon: s[1] }) <= z.radiusM)) {
      score += z.score;
      (z.score >= 0 ? plus : minus).push(z.name);
    }
  }

  for (const h of hazards) {
    const hit = samples.some((s) => haversine({ lat: h.lat, lon: h.lon }, { lat: s[0], lon: s[1] }) <= 35);
    if (hit) {
      stats.hazards += 1;
      score -= 12;
      raiseAround(h.lat, h.lon, 40, 2);
      minus.push(h.label ? `Отмечено опасное место: ${h.label}` : "Рядом отметка опасного места");
    }
  }

  if (night) minus.push("Сейчас тёмное время суток. Фонари в данных карты не отмечены");

  score = Math.max(0, Math.min(100, Math.round(score)));
  let lvl = score >= 75 ? "ok" : score >= 50 ? "warn" : "bad";
  if (critical) lvl = "bad";

  // Цветные участки линии
  const segments = [];
  let cur = { level: level[0], latlngs: [samples[0]] };
  for (let i = 1; i < samples.length; i++) {
    cur.latlngs.push(samples[i]);
    if (level[i] !== cur.level) {
      segments.push(cur);
      cur = { level: level[i], latlngs: [samples[i]] };
    }
  }
  segments.push(cur);

  const title =
    lvl === "ok"
      ? "По карте путь спокойный"
      : lvl === "warn"
        ? "По карте есть места, где нужно внимание"
        : "По карте на пути есть опасные участки";

  const crossings = events.map((e) => ({ lat: e.lat, lon: e.lon, kind: e.kind, road: e.road || "" }));

  return { score, level: lvl, critical, title, plus, minus, markers, segments, crossings, stats, night, hasCity };
}

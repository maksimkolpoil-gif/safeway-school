// Проверка оценки безопасности на сохранённом ответе маршрутизатора.
// Запуск: node tools/test-route.mjs route.json
import { readFile } from "node:fs/promises";

globalThis.fetch = async (url) => ({
  json: async () => JSON.parse(await readFile(new URL(`../${url}`, import.meta.url), "utf8")),
});

const { loadCityData } = await import("../js/citydata.js");
const { analyzeRoute } = await import("../js/safety.js");

const city = await loadCityData("data/city-data.json");
const osrm = JSON.parse(await readFile(process.argv[2], "utf8"));
const r = osrm.routes[0];
const route = {
  latlngs: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
  distance: r.distance,
  steps: r.legs.flatMap((l) => l.steps.map((s) => ({ name: s.name, distance: s.distance }))),
};

const t0 = performance.now();
const res = analyzeRoute(route, { city, zones: [], hazards: [], night: process.argv[3] === "night" });
console.log("time ms:", Math.round(performance.now() - t0));
console.log({ score: res.score, level: res.level, critical: res.critical });
console.log("stats:", JSON.stringify(res.stats));
console.log("plus:", res.plus);
console.log("minus:", res.minus);
console.log("segments:", res.segments.length, "markers:", res.markers.length);

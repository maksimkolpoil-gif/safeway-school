import { createGeoTracker, createCompass, accuracyLabel } from "./geo.js";
import { loadCityData } from "./citydata.js";
import { buildDirectWalk, buildWalkAlternatives, buildDrivingRoute, rescoreWalk } from "./routing.js";
import { haversine, isNight } from "./safety.js";
import { hazardTtlMs, normalizeMark, duplicateMark, fetchMarks, changeMarks } from "./hazard-board.js";
import { readParentPhone, writeParentPhone } from "./family-db.js";
import { prepareNavigation, trackPosition, pointAt, passedLine, maneuverSvg } from "./nav.js";

const NOMINATIM = "https://nominatim.openstreetmap.org";
const PHOTON = "https://photon.komoot.io/api/";

const COLORS = { ok: "#2fd38a", warn: "#ffb83d", bad: "#ff4d5e", car: "#4b9bff", passed: "#9aa7b8" };
const LEVEL_NAME = ["ok", "warn", "bad"];

const HAZARD_TYPES = [
  { id: "dark", label: "Темно, нет фонарей", icon: "🌑" },
  { id: "sidewalk", label: "Нет тротуара", icon: "🚧" },
  { id: "crossing", label: "Опасный переход", icon: "🚸" },
  { id: "dogs", label: "Бездомные собаки", icon: "🐕" },
  { id: "build", label: "Стройка / яма", icon: "🏗" },
  { id: "people", label: "Подозрительные люди", icon: "⚠" },
];

const CROSSING_INFO = {
  s: {
    icon: "🚦",
    pin: "🚦",
    title: "Переход со светофором",
    text: "Дождись зелёного. Даже на зелёный посмотри налево и направо.",
    voice: "Впереди светофор. Дождись зелёного и посмотри по сторонам.",
  },
  z: {
    icon: "🚸",
    pin: "▤",
    title: "Пешеходный переход",
    text: "Остановись у края. Убедись, что машины остановились. Переходи шагом, телефон убери.",
    voice: "Впереди пешеходный переход. Остановись и убедись, что машины остановились.",
  },
  u: {
    icon: "⚠️",
    pin: "!",
    title: "Нерегулируемый переход",
    text: "Машины могут не остановиться. Посмотри налево, потом направо. Иди, только когда дорога пустая.",
    voice: "Внимание, переход без светофора. Посмотри налево, потом направо.",
  },
  none: {
    icon: "⛔",
    pin: "✕",
    title: "Здесь нет перехода!",
    text: "Не перебегай дорогу. Найди ближайший переход или светофор.",
    voice: "Внимание! Здесь нет перехода. Не перебегай дорогу.",
  },
  rail: {
    icon: "🚆",
    pin: "🚆",
    title: "Железнодорожный переезд",
    text: "Остановись. Сними наушники, посмотри в обе стороны и прислушайся. Иди, только если поезда нет.",
    voice: "Впереди железная дорога. Остановись, сними наушники и посмотри в обе стороны.",
  },
};

const SAFE_PLACES = {
  police: { icon: "👮", name: "Полиция" },
  hospital: { icon: "🏥", name: "Больница" },
  clinic: { icon: "🏥", name: "Поликлиника" },
  pharmacy: { icon: "💊", name: "Аптека" },
  fire_station: { icon: "🚒", name: "Пожарная часть" },
  shop: { icon: "🛒", name: "Магазин" },
  school: { icon: "🏫", name: "Школа" },
  kindergarten: { icon: "🧸", name: "Детский сад" },
};

const $ = (id) => document.getElementById(id);
const els = {};
[
  "currentAddress", "gpsMeta", "destination", "suggestions", "quick", "btnRoute", "btnNav", "btnLocate",
  "btnDemo", "btnSos", "btnReport", "btnInstall", "status", "result", "modeWalk", "modeCar", "walkTime",
  "walkDist", "walkSafety", "carTime", "carDist", "scoreRing", "safetyTitle", "safetySub", "reasons",
  "safetyBox", "btnSaveHome", "btnShare", "btnVoice", "btnSteps", "stepsList", "destConfirm", "sheet",
  "sheetCard", "sheetGrip", "peek", "peekMain", "peekText", "peekGo", "brandSub", "leaveCard", "leaveTitle",
  "leaveSub", "btnLessons", "navTop", "navIcon", "navDist", "navText", "navThen", "coach", "coachIcon",
  "coachTitle", "coachText", "navBottom", "navProgress", "etaTime", "etaSub", "navVoice", "navOverview",
  "navTell", "navStop", "demoBadge", "sosModal", "sosCallParent", "sosSend", "hazardModal", "hazardTypes",
  "settingsModal", "lessonTime", "lessonBuffer", "parentPhone", "sosParentPhone", "settingsSave", "arriveModal", "arriveText",
  "arriveTell", "toast", "btnLayer", "layerLegend", "btnFolk", "folkLegend", "folkModal", "safePlaces",
].forEach((id) => (els[id] = $(id)));

const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : d;
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* приватный режим */
    }
  },
};

const state = {
  places: null,
  zones: [],
  city: null,
  map: null,
  userMarker: null,
  destMarker: null,
  accuracyCircle: null,
  routeGroup: null,
  hazardLayer: null,
  passedLayer: null,
  userPos: null,
  destPos: null,
  walkRoute: null,
  walkOthers: [],
  carRoute: null,
  activeMode: "foot",
  route: null,
  building: false,
  buildId: 0,
  followUser: true,
  demo: false,
  searchTimer: null,
  addressTimer: null,
  geo: null,
  home: store.get("sw_home", null),
  parentPhone: store.get("sw_parent", ""),
  settings: store.get("sw_settings", { lessonTime: "", buffer: 5 }),
  stars: store.get("sw_stars", 0),
  hazards: store.get("sw_hazards", []),
  unsynced: new Set(),
  hazardSig: "",
  voiceOn: store.get("sw_voice", true),
  reportMode: false,
  pendingHazard: null,
  pendingAutoRoute: false,
  installEvent: null,
  // навигация
  navigating: false,
  nav: null,
  track: null,
  spoken: new Set(),
  offCount: 0,
  lastReroute: 0,
  maxProgress: 0,
  simTimer: null,
  wakeLock: null,
  // GPS и слой безопасности
  compass: null,
  heading: null,
  layerOn: store.get("sw_layer", true),
  safetyLayer: null,
  folkOn: store.get("sw_folk", true),
  folkPlaces: [],
  folkLayer: null,
};

/* ================= утилиты ================= */

function setStatus(text, type = "") {
  els.status.textContent = text || "";
  els.status.className = `status ${type}`.trim();
}

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3500);
}

function formatDistance(m) {
  if (!Number.isFinite(m)) return "—";
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} м`;
  return `${(m / 1000).toFixed(1).replace(".", ",")} км`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec)) return "—";
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} ч ${m % 60} мин` : `${h} ч`;
}

const clock = (date) => date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function appUrl(params) {
  const url = new URL(location.href);
  url.search = "";
  url.hash = "";
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  return url.toString();
}

const hasBuiltRoute = () => !!(state.walkRoute || state.carRoute);
const safetyCtx = () => ({ city: state.city, zones: state.zones, hazards: state.hazards, night: isNight() });

function updateRouteButton() {
  const hasText = els.destination.value.trim().length >= 2;
  els.btnRoute.disabled = state.building || !state.userPos || (!state.destPos && !hasText);
  els.btnNav.disabled = !hasBuiltRoute() || state.building;
}

const openModal = (el) => el.classList.remove("hidden");
const closeModal = (el) => el.classList.add("hidden");

function speak(text) {
  if (!state.voiceOn || !("speechSynthesis" in window) || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "ru-RU";
  u.rate = 1.02;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

function renderStars() {
  els.brandSub.textContent = `⭐ ${state.stars} · ${isNight() ? "🌙 вечер, учитываю темноту" : "безопасный путь"}`;
}

/* ================= панель ================= */

function openSheet() {
  els.sheet.classList.add("open");
  document.body.classList.add("sheet-open");
}

function closeSheet() {
  els.sheet.classList.remove("open");
  document.body.classList.remove("sheet-open");
  els.suggestions.classList.remove("open");
  els.destination.blur();
  updatePeek();
  if (state.route && !state.navigating) setTimeout(() => fitRoute(state.route.latlngs), 300);
}

function updatePeek() {
  const w = state.activeMode === "car" ? state.carRoute : state.walkRoute;
  if (w) {
    const icon = state.activeMode === "car" ? "🚗" : "🚶";
    const safety = state.activeMode === "foot" && w.safety ? ` · 🛡 ${w.safety.score}` : "";
    els.peekText.textContent = `${icon} ${formatDuration(w.duration)} · ${formatDistance(w.distance)}${safety}`;
    els.peekGo.classList.remove("hidden");
  } else {
    els.peekText.textContent = "Куда идём?";
    els.peekGo.classList.add("hidden");
  }
}

function setupSheetDrag() {
  let startY = null;
  let dy = 0;
  const grip = els.sheetGrip;
  grip.addEventListener("pointerdown", (e) => {
    startY = e.clientY;
    dy = 0;
    els.sheet.style.transition = "none";
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      /* синтетическое событие без указателя */
    }
  });
  grip.addEventListener("pointermove", (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.clientY - startY);
    els.sheet.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (startY === null) return;
    els.sheet.style.transition = "";
    els.sheet.style.transform = "";
    if (dy > 60 || dy < 6) closeSheet();
    startY = null;
  };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
}

/* ================= данные и карта ================= */

async function loadData() {
  const [places, safety, city, folk] = await Promise.all([
    fetch("data/places.json").then((r) => r.json()),
    fetch("data/safety-zones.json").then((r) => r.json()),
    loadCityData("data/city-data.json").catch(() => null),
    fetch("data/folk-places.json").then((r) => r.json()).catch(() => ({ places: [] })),
  ]);
  state.places = places;
  state.zones = safety.zones || [];
  state.city = city;
  state.folkPlaces = Array.isArray(folk.places) ? folk.places : [];
}

const USER_DOT = '<div class="user-dot"><div class="user-cone"></div><span class="user-core"></span></div>';
const USER_ARROW =
  '<div class="user-arrow"><svg width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" fill="#4b9bff" stroke="#fff" stroke-width="3"/><path d="M20 8 29 28 20 23 11 28z" fill="#fff"/></svg></div>';

function setUserIcon(arrow) {
  state.userMarker.setIcon(
    L.divIcon({
      className: "",
      html: arrow ? USER_ARROW : USER_DOT,
      iconSize: arrow ? [40, 40] : [64, 64],
      iconAnchor: arrow ? [20, 20] : [32, 32],
    })
  );
  if (!arrow) showHeading(state.heading);
}

function rotateUser(deg) {
  const el = state.userMarker.getElement()?.querySelector(".user-arrow");
  if (el) el.style.transform = `rotate(${deg}deg)`;
}

function showHeading(deg) {
  const cone = state.userMarker.getElement()?.querySelector(".user-cone");
  if (!cone) return;
  cone.style.opacity = deg == null ? "0" : "1";
  if (deg != null) cone.style.transform = `rotate(${deg}deg)`;
}

function initMap() {
  const center = state.places.city.center;
  state.map = L.map("map", { zoomControl: false }).setView(center, state.places.city.defaultZoom);

  // Сначала серверы не на Fastly: tile.openstreetmap.org из России часто не открывается без VPN.
  const tileSources = [
    "https://tile.openstreetmap.de/{z}/{x}/{y}.png",
    "https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png",
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  ];
  const useTiles = (index) => {
    if (index >= tileSources.length) return;
    const layer = L.tileLayer(tileSources[index], {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    });
    let ok = 0;
    let errors = 0;
    let switched = false;
    layer.on("tileload", () => {
      ok += 1;
    });
    layer.on("tileerror", () => {
      errors += 1;
      if (!switched && ok === 0 && errors >= 4) {
        switched = true;
        state.map.removeLayer(layer);
        useTiles(index + 1);
      }
    });
    layer.addTo(state.map);
  };
  useTiles(0);

  state.map.createPane("safety").style.zIndex = 390;
  state.map.createPane("safetyPins").style.zIndex = 580;
  state.safetyRenderer = L.canvas({ pane: "safety" });
  state.safetyLayer = L.layerGroup();

  state.routeGroup = L.layerGroup().addTo(state.map);
  state.hazardLayer = L.layerGroup().addTo(state.map);
  state.folkLayer = L.layerGroup();

  state.userMarker = L.marker(center, { zIndexOffset: 1000 }).addTo(state.map);
  setUserIcon(false);

  state.destMarker = L.marker(center, {
    icon: L.divIcon({ className: "", html: '<div class="dest-marker"></div>', iconSize: [26, 26], iconAnchor: [13, 26] }),
    opacity: 0,
  }).addTo(state.map);

  state.map.on("dragstart", () => {
    state.followUser = false;
    if (state.navigating) els.navOverview.textContent = "◎";
  });
  state.map.on("click", (e) => {
    if (state.reportMode) {
      state.pendingHazard = { lat: e.latlng.lat, lon: e.latlng.lng };
      toggleReportMode(false);
      openModal(els.hazardModal);
    } else if (els.sheet.classList.contains("open") && !state.navigating) {
      closeSheet();
    }
  });

  let redraw = null;
  state.map.on("moveend zoomend", () => {
    clearTimeout(redraw);
    redraw = setTimeout(drawSafetyLayer, state.navigating ? 1500 : 160);
  });

  drawHazards();
}

/* ================= слой безопасности ================= */

function pinIcon(cls, html, size = 24) {
  return L.divIcon({ className: "", html: `<div class="${cls}">${html}</div>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

function drawSafetyLayer() {
  const layer = state.safetyLayer;
  layer.clearLayers();
  updateLegend();
  if (!state.layerOn || !state.city) {
    layer.remove();
    return;
  }
  layer.addTo(state.map);

  const raw = state.city.raw;
  const z = state.map.getZoom();
  const view = state.map.getBounds().pad(0.25);
  const inView = (lat, lon) => view.contains([lat, lon]);
  const renderer = state.safetyRenderer;

  if (z >= 13) {
    for (const line of raw.noCross || []) {
      if (!line.some((p) => inView(p[0], p[1]))) continue;
      L.polyline(line, {
        renderer,
        color: "#ff4d5e",
        weight: z >= 16 ? 7 : 4,
        opacity: 0.55,
        dashArray: "1 9",
        lineCap: "round",
      })
        .bindTooltip("Не переходи здесь: рядом нет отмеченного перехода. Дойди до перехода или светофора")
        .addTo(layer);
    }
  }

  if (z >= 14) {
    for (const j of raw.junctions || []) {
      if (j[2] !== "x" || !inView(j[0], j[1])) continue;
      L.marker([j[0], j[1]], { pane: "safetyPins", icon: pinIcon("danger-pin", "⚠", 26) })
        .bindTooltip(`Крупный перекрёсток${j[3] ? `: ${escapeHtml(j[3])}` : ""}. Светофор на карте не отмечен — переходи только по переходу`)
        .addTo(layer);
    }
  }

  if (z >= 15) {
    for (const r of raw.railCrossings || []) {
      if (!inView(r[0], r[1])) continue;
      L.marker([r[0], r[1]], { pane: "safetyPins", icon: pinIcon("rail-pin", "🚆", 26) })
        .bindTooltip("Железнодорожный переезд: остановись, сними наушники, посмотри в обе стороны")
        .addTo(layer);
    }
    for (const c of raw.construction || []) {
      if (!inView(c[0], c[1])) continue;
      L.circle([c[0], c[1]], {
        renderer,
        radius: c[2],
        color: "#ffb83d",
        weight: 2,
        dashArray: "6 6",
        fillColor: "#ffb83d",
        fillOpacity: 0.12,
      })
        .bindTooltip("Стройка: не заходи за ограждение, смотри под ноги")
        .addTo(layer);
    }
  }

  if (z >= 16) {
    const color = { s: "#2fd38a", z: "#ffffff", u: "#ffb83d" };
    for (const c of raw.crossings || []) {
      if (!inView(c[0], c[1])) continue;
      const info = CROSSING_INFO[c[2]];
      if (!info) continue;
      L.circleMarker([c[0], c[1]], {
        renderer,
        radius: 6,
        color: "#0f1b2d",
        weight: 2,
        fillColor: color[c[2]],
        fillOpacity: 1,
      })
        .bindTooltip(CROSSING_INFO[c[2]].title)
        .addTo(layer);
    }
  }

  if (z >= 15) {
    const major = new Set(["police", "hospital", "fire_station", "school"]);
    for (const p of raw.pois || []) {
      const info = SAFE_PLACES[p.type];
      if (!info || !inView(p.lat, p.lon)) continue;
      if (!major.has(p.type) && z < 17) continue;
      L.marker([p.lat, p.lon], { pane: "safetyPins", icon: pinIcon("safe-pin", info.icon, 28) })
        .bindTooltip(`${info.name}${p.name ? ` «${escapeHtml(p.name)}»` : ""} — безопасное место: зайди сюда, если страшно или потерялся`)
        .addTo(layer);
    }
  }
}

function drawFolkLayer() {
  const layer = state.folkLayer;
  if (!layer) return;
  layer.clearLayers();
  if (!state.folkOn) {
    if (state.map.hasLayer(layer)) state.map.removeLayer(layer);
    return;
  }
  if (!state.map.hasLayer(layer)) layer.addTo(state.map);
  for (const place of state.folkPlaces) {
    const [lat, lon] = place.coords || [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const accent = place.accent || "#efc56a";
    const marker = L.marker([lat, lon], {
      pane: "safetyPins",
      zIndexOffset: 700,
      icon: L.divIcon({
        className: "folk-icon",
        html: `<div class="folk-mark" style="--folk:${accent};--d:${(state.folkPlaces.indexOf(place) % 8) * 0.18}s"><span class="folk-ring"></span><span class="folk-ring late"></span><span class="folk-dot"></span><span class="folk-name">${escapeHtml(place.local)}</span></div>`,
        iconSize: [180, 32],
        iconAnchor: [8, 16],
      }),
    });
    marker.on("click", (event) => {
      L.DomEvent.stopPropagation(event);
      openFolkPlace(place);
    });
    marker.addTo(layer);
  }
}

function openFolkPlace(place) {
  const photo = $("folkPhoto");
  const frame = $("folkPhotoFrame");
  const fallback = $("folkFallback");
  frame.style.background = place.accent || "#efc56a";
  if (place.photo) {
    photo.hidden = false;
    photo.src = place.photo;
    photo.alt = place.local;
    fallback.hidden = true;
  } else {
    photo.hidden = true;
    photo.removeAttribute("src");
    fallback.hidden = false;
    fallback.textContent = place.local;
  }
  $("folkLocal").textContent = place.local;
  $("folkOfficial").textContent = place.official || "";
  $("folkAddress").textContent = place.address || "";
  const story = place.story && place.story.trim() !== "1" ? place.story : "";
  const storyEl = $("folkStory");
  storyEl.hidden = !story;
  storyEl.textContent = story;
  $("folkCredit").textContent = place.credit ? `Фото: ${place.credit}` : "";
  $("folkGo").onclick = () => {
    closeModal(els.folkModal);
    goTo({ lat: place.coords[0], lon: place.coords[1], label: `${place.local}, ${place.address}` });
  };
  openModal(els.folkModal);
}

function updateFolkLegend() {
  const show = state.folkOn && !store.get("sw_folk_legend_hidden", false);
  els.folkLegend.classList.toggle("hidden", !show);
  els.folkLegend.classList.toggle("lower", state.layerOn && !els.layerLegend.classList.contains("hidden"));
  els.btnFolk.classList.toggle("on", state.folkOn);
}

function toggleFolkLayer() {
  if (state.folkOn && store.get("sw_folk_legend_hidden", false)) {
    store.set("sw_folk_legend_hidden", false);
    updateFolkLegend();
    return;
  }
  state.folkOn = !state.folkOn;
  store.set("sw_folk", state.folkOn);
  if (state.folkOn) store.set("sw_folk_legend_hidden", false);
  drawFolkLayer();
  updateFolkLegend();
}

function searchFolk(query) {
  const q = query.toLowerCase().replace(/ё/g, "е").trim();
  if (q.length < 3) return [];
  return (state.folkPlaces || [])
    .filter((place) => [place.local, place.official, place.address].join(" ").toLowerCase().replace(/ё/g, "е").includes(q))
    .slice(0, 5)
    .map((place) => ({
      display_name: `${place.local} — ${place.address}`,
      lat: String(place.coords[0]),
      lon: String(place.coords[1]),
    }));
}

function updateLegend() {
  const show = state.layerOn && !store.get("sw_legend_hidden", false);
  els.layerLegend.classList.toggle("hidden", !show);
  els.btnLayer.classList.toggle("on", state.layerOn);
}

function toggleSafetyLayer() {
  if (state.layerOn && store.get("sw_legend_hidden", false)) {
    store.set("sw_legend_hidden", false);
    updateLegend();
    updateFolkLegend();
    return;
  }
  state.layerOn = !state.layerOn;
  store.set("sw_layer", state.layerOn);
  if (state.layerOn) {
    store.set("sw_legend_hidden", false);
    if (state.map.getZoom() < 15) toast("Приблизьте карту, чтобы увидеть переходы и безопасные места");
  }
  drawSafetyLayer();
  updateFolkLegend();
}

function nearestSafePlaces(limit = 3) {
  if (!state.userPos || !state.city) return [];
  const kinds = ["police", "hospital", "clinic", "pharmacy", "fire_station", "shop"];
  return (state.city.raw.pois || [])
    .filter((p) => kinds.includes(p.type))
    .map((p) => ({ ...p, d: haversine(state.userPos, p) }))
    .filter((p) => p.d < 3000)
    .sort((a, b) => a.d - b.d)
    .slice(0, limit);
}

function renderSafePlaces() {
  const list = nearestSafePlaces();
  if (!list.length) {
    els.safePlaces.innerHTML = "";
    return;
  }
  els.safePlaces.innerHTML = '<div class="safe-title">Ближайшие безопасные места</div>';
  list.forEach((p) => {
    const info = SAFE_PLACES[p.type];
    const row = document.createElement("div");
    row.className = "safe-row";
    row.innerHTML = `<span class="safe-icon">${info.icon}</span><span class="safe-name">${escapeHtml(p.name || info.name)}<small>${p.name ? `${info.name} · ` : ""}${formatDistance(p.d)}</small></span>`;
    const go = document.createElement("button");
    go.type = "button";
    go.className = "safe-go";
    go.textContent = "Идти";
    go.addEventListener("click", () => {
      closeModal(els.sosModal);
      goTo({ lat: p.lat, lon: p.lon, label: `${info.name}${p.name ? ` «${p.name}»` : ""}` });
    });
    row.appendChild(go);
    els.safePlaces.appendChild(row);
  });
}

/* ================= быстрые кнопки ================= */

function renderQuick() {
  els.quick.innerHTML = "";
  const add = (text, cls, onClick) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `chip ${cls || ""}`;
    b.textContent = text;
    b.addEventListener("click", onClick);
    els.quick.appendChild(b);
  };

  add(state.home ? "🏠 Домой" : "🏠 Дом не задан", "home", () => {
    if (!state.home) {
      toast("Постройте маршрут до дома и нажмите «Мой дом»");
      els.destination.focus();
      return;
    }
    goTo(state.home);
  });
  state.places.destinations.forEach((d) => {
    add(`${d.type === "school" ? "🏫" : "🎓"} ${d.name}`, "", () =>
      goTo({ lat: d.lat, lon: d.lon, label: `${d.name}, ${d.address}` })
    );
  });
}

function goTo(place) {
  searchGen += 1;
  clearTimeout(state.searchTimer);
  els.destination.value = place.label;
  els.suggestions.classList.remove("open");
  setDestination(place);
  buildRoute();
}

/* ================= поиск адреса ================= */

let searchGen = 0;

async function fetchJsonTimeout(url, ms = 4500) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: ctrl.signal });
    if (!res.ok) throw new Error("Ошибка поиска");
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function shortenAddress(data) {
  const a = data.address || {};
  const parts = [
    [a.road || a.pedestrian || a.footway || a.path, a.house_number].filter(Boolean).join(", "),
    a.suburb || a.neighbourhood || a.city_district,
    a.city || a.town || a.village,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : data.display_name || "Адрес рядом";
}

async function reversePhoton(lat, lon) {
  const url = new URL("https://photon.komoot.io/reverse");
  url.searchParams.set("lat", lat);
  url.searchParams.set("lon", lon);
  url.searchParams.set("lang", "ru");
  const data = await fetchJsonTimeout(url.toString(), 3500);
  const p = data.features?.[0]?.properties || {};
  const line = [p.street || p.name, p.housenumber, p.city || p.town || p.county].filter(Boolean).join(", ");
  if (!line) throw new Error("нет адреса");
  return line;
}

async function reverseGeocode(lat, lon) {
  const nominatim = (async () => {
    const url = new URL(`${NOMINATIM}/reverse`);
    url.searchParams.set("lat", lat);
    url.searchParams.set("lon", lon);
    url.searchParams.set("format", "json");
    url.searchParams.set("accept-language", "ru");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("zoom", "18");
    return shortenAddress(await fetchJsonTimeout(url.toString(), 3500));
  })();
  try {
    return await Promise.any([reversePhoton(lat, lon), nominatim]);
  } catch {
    return "Адрес рядом";
  }
}

function aliasPlaces(query) {
  const q = query.toLowerCase().replace(/ё/g, "е").trim();
  const pick = (id) => {
    const d = state.places.destinations.find((x) => x.id === id);
    return d ? [{ display_name: `${d.name}, ${d.address}`, lat: String(d.lat), lon: String(d.lon) }] : null;
  };
  if (/втит|техникум|vtit/.test(q)) return pick("vtitbid");
  if (/школа\s*№?\s*1\b|school 1/.test(q)) return pick("school-1");
  if (state.home && /^(дом|домой)$/.test(q)) {
    return [{ display_name: state.home.label, lat: String(state.home.lat), lon: String(state.home.lon) }];
  }
  return null;
}

async function searchNominatim(query, { forceCity = true } = {}) {
  const url = new URL(`${NOMINATIM}/search`);
  url.searchParams.set("q", forceCity ? `${query}, Волгодонск` : query);
  url.searchParams.set("format", "json");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "5");
  url.searchParams.set("accept-language", "ru");
  url.searchParams.set("countrycodes", "ru");
  if (state.userPos) {
    url.searchParams.set(
      "viewbox",
      [state.userPos.lon - 0.25, state.userPos.lat + 0.18, state.userPos.lon + 0.25, state.userPos.lat - 0.18].join(",")
    );
  }
  return fetchJsonTimeout(url.toString(), 4500);
}

async function searchPhoton(query) {
  const url = new URL(PHOTON);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "5");
  if (state.userPos) {
    url.searchParams.set("lat", state.userPos.lat);
    url.searchParams.set("lon", state.userPos.lon);
  }
  try {
    const data = await fetchJsonTimeout(url.toString(), 3500);
    return (data.features || []).map((f) => {
      const p = f.properties || {};
      const [lon, lat] = f.geometry.coordinates;
      const label = [p.name, p.street, p.housenumber, p.city || p.town || p.county].filter(Boolean).join(", ");
      return { display_name: label || query, lat: String(lat), lon: String(lon) };
    });
  } catch {
    return [];
  }
}

function firstHits(jobs) {
  return new Promise((resolve) => {
    let pending = jobs.length;
    let done = false;
    if (!pending) {
      resolve([]);
      return;
    }
    for (const job of jobs) {
      Promise.resolve(job)
        .then((items) => {
          if (!done && items?.length) {
            done = true;
            resolve(items);
          }
        })
        .catch(() => {})
        .finally(() => {
          pending -= 1;
          if (!pending && !done) resolve([]);
        });
    }
  });
}

async function searchAddress(query) {
  const alias = aliasPlaces(query);
  if (alias) return alias;
  const folk = searchFolk(query);
  if (folk.length) return folk;
  const found = await firstHits([
    searchPhoton(`${query}, Волгодонск`),
    searchNominatim(query, { forceCity: true }).catch(() => []),
  ]);
  if (found.length) return found;
  let items = await searchNominatim(query, { forceCity: false }).catch(() => []);
  if (!items.length) items = await searchPhoton(query);
  return items || [];
}

function showSuggestions(items) {
  els.suggestions.innerHTML = "";
  if (!items.length) {
    els.suggestions.classList.remove("open");
    return;
  }
  items.forEach((item) => {
    const li = document.createElement("li");
    const parts = item.display_name.split(",").map((s) => s.trim()).filter(Boolean);
    const head = parts[0] && parts[0].length < 5 && parts[1] ? `${parts[1]}, ${parts[0]}` : parts[0] || item.display_name;
    li.innerHTML = `<div>${escapeHtml(head)}</div><small>${escapeHtml(item.display_name)}</small>`;
    li.addEventListener("click", () => goTo({ lat: Number(item.lat), lon: Number(item.lon), label: item.display_name }));
    els.suggestions.appendChild(li);
  });
  els.suggestions.classList.add("open");
}

async function ensureDestinationFromInput() {
  const text = els.destination.value.trim();
  if (!text) throw new Error("Введите адрес, куда нужно построить путь");
  if (state.destPos?.label && state.destPos.label.toLowerCase() === text.toLowerCase()) return state.destPos;

  setStatus("Ищу адрес на карте…");
  const items = await searchAddress(text);
  if (!items.length) throw new Error("Адрес не найден. Уточните улицу и номер дома.");
  const best = items[0];
  setDestination({ lat: Number(best.lat), lon: Number(best.lon), label: best.display_name });
  els.destination.value = best.display_name;
  els.suggestions.classList.remove("open");
  return state.destPos;
}

/* ================= позиция ================= */

function updateGpsMeta(accuracy) {
  if (state.demo) {
    els.gpsMeta.textContent = "демо-режим";
    els.gpsMeta.className = "gps-meta";
    return;
  }
  const l = accuracyLabel(accuracy);
  els.gpsMeta.textContent = `📡 ${l.text}`;
  els.gpsMeta.className = `gps-meta ${l.level}`;
}

function setUserPosition(lat, lon, accuracy, { moved = true } = {}) {
  state.userPos = { lat, lon, accuracy };
  clearTimeout(state.gpsWatchdog);

  if (accuracy) {
    if (!state.accuracyCircle) {
      state.accuracyCircle = L.circle([lat, lon], {
        radius: accuracy,
        color: COLORS.car,
        weight: 1,
        fillOpacity: 0.07,
        interactive: false,
      }).addTo(state.map);
    } else {
      state.accuracyCircle.setLatLng([lat, lon]).setRadius(Math.max(accuracy, 8));
    }
  }
  updateGpsMeta(accuracy);
  updateRouteButton();

  if (state.navigating) {
    onNavPosition(state.userPos);
    return;
  }

  state.userMarker.setLatLng([lat, lon]);
  if (state.followUser && !hasBuiltRoute() && moved) {
    state.map.setView([lat, lon], Math.max(state.map.getZoom(), 15), { animate: true });
  }

  if (state.pendingAutoRoute && state.destPos) {
    state.pendingAutoRoute = false;
    buildRoute();
  }
}

function setDestination({ lat, lon, label }) {
  state.destPos = { lat, lon, label };
  state.destMarker.setLatLng([lat, lon]).setOpacity(1);
  updateRouteButton();
}

async function refreshCurrentAddress() {
  if (!state.userPos) return;
  try {
    els.currentAddress.textContent = await reverseGeocode(state.userPos.lat, state.userPos.lon);
  } catch {
    els.currentAddress.textContent = `${state.userPos.lat.toFixed(5)}, ${state.userPos.lon.toFixed(5)}`;
  }
}

/* ================= отрисовка маршрута ================= */

function fitRoute(latlngs) {
  const mobile = window.innerWidth < 820;
  const sheetH = els.sheet.classList.contains("open") && mobile ? els.sheetCard.offsetHeight : 90;
  state.map.fitBounds(L.latLngBounds(latlngs), {
    paddingTopLeft: [30, 80],
    paddingBottomRight: [mobile ? 30 : 470, Math.min(sheetH + 20, window.innerHeight * 0.6)],
  });
}

function paintRoutes({ fit = true } = {}) {
  state.routeGroup.clearLayers();
  const walk = state.walkRoute;
  const car = state.carRoute;
  const active = state.activeMode === "car" ? car : walk;
  if (!active) return;

  if (state.activeMode === "foot") {
    state.walkOthers.forEach((o) => {
      L.polyline(o.latlngs, { color: "#64748b", weight: 4, opacity: 0.5, dashArray: "6 10" })
        .bindTooltip(`Другой вариант: безопасность ${o.safety.score}/100, ${formatDistance(o.distance)}`)
        .addTo(state.routeGroup);
    });

    L.polyline(walk.latlngs, { color: "#ffffff", weight: 12, opacity: 0.95 }).addTo(state.routeGroup);
    walk.safety.segments.forEach((seg) => {
      L.polyline(seg.latlngs, {
        color: COLORS[LEVEL_NAME[seg.level]],
        weight: 7,
        opacity: 1,
        lineJoin: "round",
        lineCap: "round",
      }).addTo(state.routeGroup);
    });

    (walk.safety.crossings || []).forEach((c) => {
      const info = CROSSING_INFO[c.kind] || CROSSING_INFO.u;
      L.marker([c.lat, c.lon], {
        icon: L.divIcon({
          className: "",
          html: `<div class="crossing-pin ${c.kind}">${info.pin}</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
      })
        .bindTooltip(`${info.title}${c.road ? ` · ${escapeHtml(c.road)}` : ""}`)
        .addTo(state.routeGroup);
    });
  } else {
    if (walk) L.polyline(walk.latlngs, { color: COLORS.ok, weight: 4, opacity: 0.35, dashArray: "8 10" }).addTo(state.routeGroup);
    L.polyline(car.latlngs, { color: "#ffffff", weight: 12, opacity: 0.95 }).addTo(state.routeGroup);
    L.polyline(car.latlngs, { color: COLORS.car, weight: 7, opacity: 1 }).addTo(state.routeGroup);
  }

  state.route = active;
  renderPanel();
  if (fit) fitRoute(active.latlngs);
}

function renderPanel() {
  const walk = state.walkRoute;
  const car = state.carRoute;
  const active = state.route;

  els.result.classList.toggle("hidden", !(walk || car));
  els.modeWalk.classList.toggle("active", state.activeMode === "foot");
  els.modeCar.classList.toggle("active", state.activeMode === "car");
  els.modeWalk.disabled = !walk;
  els.modeCar.disabled = !car;

  if (walk) {
    els.walkTime.textContent = formatDuration(walk.duration);
    els.walkDist.textContent = formatDistance(walk.distance);
    els.walkSafety.textContent = `🛡 Безопасность ${walk.safety.score}/100`;
    els.walkSafety.className = `mode-safety ${walk.safety.level}`;

    const s = walk.safety;
    els.scoreRing.textContent = s.score;
    els.scoreRing.className = `score-ring ${s.level}`;
    els.safetyTitle.textContent = s.title;
    const alt = state.walkOthers.length
      ? `Сравнил ${state.walkOthers.length + 1} варианта пути и выбрал самый безопасный`
      : "Проверил переходы, дороги и мосты на пути";
    els.safetySub.textContent = walk.extraPct > 0 ? `${alt} (+${walk.extraPct}% к длине)` : alt;
    els.reasons.innerHTML = [
      ...s.plus.map((t) => `<li class="plus">${escapeHtml(t)}</li>`),
      ...s.minus.map((t) => `<li class="minus">${escapeHtml(t)}</li>`),
    ].join("");
  } else {
    els.walkTime.textContent = "—";
    els.walkDist.textContent = "сейчас недоступно";
    els.walkSafety.textContent = "";
  }
  els.carTime.textContent = car ? formatDuration(car.duration) : state.carFailed ? "нет сети" : "считаю…";
  els.carDist.textContent = car ? formatDistance(car.distance) : "—";
  els.safetyBox.classList.toggle("dim", state.activeMode === "car");

  els.stepsList.innerHTML = (active?.steps || [])
    .map((s) => `<li>${escapeHtml(s.text)}${s.distance ? ` <small>${formatDistance(s.distance)}</small>` : ""}</li>`)
    .join("");
  els.destConfirm.textContent = state.destPos ? `📍 ${state.destPos.label}` : "";
  els.btnVoice.classList.toggle("on", state.voiceOn);
  els.btnVoice.innerHTML = `<b>${state.voiceOn ? "🔊" : "🔈"}</b>Голос`;
  renderLeaveCard();
  updatePeek();
}

/* ================= «Во сколько выходить» ================= */

function isSchoolDest() {
  const l = (state.destPos?.label || "").toLowerCase();
  return /школ|лице|гимназ|техникум|колледж|втитбид|училищ/.test(l);
}

function renderLeaveCard() {
  const walk = state.walkRoute;
  const card = els.leaveCard;
  if (!walk || !isSchoolDest()) {
    card.classList.add("hidden");
    return;
  }
  card.classList.remove("hidden", "late");

  const { lessonTime, buffer = 5 } = state.settings;
  if (!lessonTime) {
    els.leaveTitle.textContent = "Во сколько начинаются уроки?";
    els.leaveSub.textContent = "Подскажу, когда выходить, чтобы не опоздать и не бежать через дорогу";
    els.btnLessons.textContent = "указать";
    return;
  }
  els.btnLessons.textContent = "изменить";

  const [h, m] = lessonTime.split(":").map(Number);
  const now = new Date();
  const lesson = new Date(now);
  lesson.setHours(h, m, 0, 0);
  const arriveBy = new Date(lesson.getTime() - buffer * 60000);
  const leave = new Date(arriveBy.getTime() - walk.duration * 1000);

  if (now > lesson) {
    els.leaveTitle.textContent = `Уроки начались в ${lessonTime}`;
    els.leaveSub.textContent = `Не беги — дорога займёт ${formatDuration(walk.duration)}. Завтра выходи в ${clock(leave)}`;
  } else if (now >= leave) {
    card.classList.add("late");
    els.leaveTitle.textContent = "Пора выходить!";
    els.leaveSub.textContent = `До урока ${formatDuration((lesson - now) / 1000)}, дорога ${formatDuration(walk.duration)}. Не перебегай дорогу, даже если опаздываешь`;
  } else {
    els.leaveTitle.textContent = `Выходи в ${clock(leave)}`;
    els.leaveSub.textContent = `через ${formatDuration((leave - now) / 1000)} · придёшь к ${clock(arriveBy)}, за ${buffer} мин до урока`;
  }
}

/* ================= построение ================= */

function showRouteStatus(extra) {
  const s = state.walkRoute?.safety;
  if (!s) return;
  let text = "Готово: это самый безопасный найденный путь.";
  let type = "ok";
  if (s.level === "bad") {
    text = "Есть опасные участки — они красные на карте.";
    type = "error";
  } else if (s.level === "warn") {
    text = "На жёлтых участках будь внимателен.";
    type = "warn";
  }
  setStatus(extra ? `${text} ${extra}` : text, type);
}

async function buildRoute({ reroute = false } = {}) {
  if (!state.userPos) {
    setStatus("Сначала нужна геопозиция (GPS или демо ▶)", "error");
    openSheet();
    return;
  }
  if (state.building) return;
  state.building = true;
  updateRouteButton();
  const buildId = ++state.buildId;

  try {
    await ensureDestinationFromInput();
    if (!reroute) setStatus("Строю путь и проверяю переходы…");

    const from = { lat: state.userPos.lat, lon: state.userPos.lon };
    const to = state.destPos;
    state.carFailed = false;
    const carPromise = buildDrivingRoute(from, to).catch(() => null);
    let direct;
    try {
      direct = await buildDirectWalk(from, to, safetyCtx());
    } catch (err) {
      const car = await carPromise;
      state.carFailed = !car;
      if (car && !reroute) {
        state.walkRoute = null;
        state.walkOthers = [];
        state.carRoute = car;
        state.activeMode = "car";
        state.followUser = false;
        openSheet();
        paintRoutes();
        setStatus("Пеший сервер не ответил. Показан путь на машине — пешком попробуйте ещё раз.", "warn");
        return;
      }
      throw err;
    }

    state.walkRoute = direct.best;
    state.walkOthers = [];
    if (!reroute) {
      state.carRoute = null;
      state.activeMode = "foot";
    }

    if (reroute) {
      if (state.activeMode === "car") state.carRoute = (await carPromise) || state.carRoute;
      paintRoutes({ fit: false });
      restartNavigation();
      return;
    }

    state.followUser = false;
    openSheet();
    paintRoutes();
    showRouteStatus("Ищу ещё более безопасные варианты…");

    carPromise.then((car) => {
      if (buildId !== state.buildId) return;
      state.carFailed = !car;
      if (car) state.carRoute = car;
      renderPanel();
    });

    buildWalkAlternatives(from, to, safetyCtx(), direct.raw)
      .then((alt) => {
        if (buildId !== state.buildId || state.navigating) return;
        if (!alt) return showRouteStatus();
        const improved = alt.best.route !== direct.raw && alt.best.safety.score > direct.best.safety.score;
        state.walkRoute = alt.best;
        state.walkOthers = alt.others;
        if (state.activeMode === "foot") paintRoutes({ fit: false });
        else renderPanel();
        showRouteStatus(improved ? `Нашёл путь безопаснее: ${alt.best.safety.score}/100 вместо ${direct.best.safety.score}.` : null);
        if (improved) toast("Маршрут заменён на более безопасный");
      })
      .catch(() => showRouteStatus());
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Не удалось построить маршрут", "error");
    openSheet();
  } finally {
    state.building = false;
    updateRouteButton();
  }
}

function setActiveMode(mode) {
  if (mode === "car" && !state.carRoute) return;
  if (mode === "foot" && !state.walkRoute) return;
  if (mode === state.activeMode) return;
  state.activeMode = mode;
  paintRoutes({ fit: !state.navigating });
  if (state.navigating) restartNavigation({ announce: true });
}

/* ================= навигатор ================= */

async function requestWakeLock() {
  try {
    state.wakeLock = await navigator.wakeLock?.request("screen");
  } catch {
    state.wakeLock = null;
  }
}

function startNavigation() {
  if (!state.route) return;
  state.navigating = true;
  state.navStartedAt = Date.now();
  state.followUser = true;
  state.spoken = new Set();
  state.maxProgress = 0;
  state.offCount = 0;
  document.body.classList.add("navigating");
  closeSheet();
  els.navTop.classList.remove("hidden");
  els.navBottom.classList.remove("hidden");
  els.demoBadge.classList.toggle("hidden", !state.demo);
  els.navVoice.classList.toggle("on", state.voiceOn);
  els.navOverview.textContent = "⤢";
  setUserIcon(true);
  requestWakeLock();
  restartNavigation({ announce: true });
}

function restartNavigation({ announce = false } = {}) {
  if (!state.navigating) return;
  state.nav = prepareNavigation(state.route);
  state.track = null;
  state.spoken = new Set();
  if (state.passedLayer) state.passedLayer.remove();
  state.passedLayer = L.polyline([], { color: COLORS.passed, weight: 8, opacity: 1, lineCap: "round" }).addTo(state.map);

  if (announce) {
    const first = state.nav.steps[0]?.text || "Поехали";
    speak(state.route.mode === "car" ? `Маршрут начат. ${first}` : `Идём. ${first}. Переходи дорогу только по переходам.`);
  }

  if (state.userPos) onNavPosition(state.userPos);
  if (state.demo && state.navigating) startSimulation();
}

function onNavPosition(pos) {
  const nav = state.nav;
  if (!nav) return;
  const t = trackPosition(nav, pos);
  state.track = t;
  state.maxProgress = Math.max(state.maxProgress, t.progress);

  const onRoute = t.offRoute < 25;
  const shown = onRoute ? [t.snapped.lat, t.snapped.lon] : [pos.lat, pos.lon];
  state.userMarker.setLatLng(shown);
  rotateUser(t.snapped.bearing);
  if (state.followUser) state.map.setView(shown, Math.max(state.map.getZoom(), 17), { animate: false });
  state.passedLayer?.setLatLngs(passedLine(nav, t));

  // Манёвр
  const next = t.next;
  els.navIcon.innerHTML = maneuverSvg(next, 42);
  els.navDist.textContent = !next || next.type === "arrive" ? formatDistance(t.remaining) : formatDistance(t.toNext);
  els.navText.textContent = next?.text || "Двигайтесь по маршруту";
  if (t.after && t.toNext < 200) {
    els.navThen.textContent = `затем: ${lowerFirst(t.after.text)}`;
    els.navThen.classList.remove("hidden");
  } else {
    els.navThen.classList.add("hidden");
  }

  // Время и остаток
  els.etaTime.textContent = formatDuration(t.remainingTime);
  els.etaSub.textContent = `${formatDistance(t.remaining)} · прибытие в ${clock(new Date(Date.now() + t.remainingTime * 1000))}`;
  els.navProgress.style.width = `${Math.round(t.progress * 100)}%`;

  // Голос
  if (next && next.type !== "arrive") {
    const far = `${next.idx}-far`;
    const near = `${next.idx}-near`;
    if (t.toNext <= 120 && t.toNext > 40 && !state.spoken.has(far)) {
      state.spoken.add(far);
      speak(`Через ${Math.round(t.toNext / 10) * 10} метров ${lowerFirst(next.text)}`);
    } else if (t.toNext <= 30 && !state.spoken.has(near)) {
      state.spoken.add(near);
      speak(next.text);
    }
  }

  // Помощник на переходах
  if (state.route?.mode === "foot" && t.crossing && CROSSING_INFO[t.crossing.kind] && t.toCrossing <= 45) {
    const info = CROSSING_INFO[t.crossing.kind];
    els.coach.classList.remove("hidden");
    els.coach.classList.toggle("danger", t.crossing.kind === "none");
    els.coachIcon.textContent = info.icon;
    els.coachTitle.textContent = `${info.title}${t.toCrossing > 8 ? ` · ${formatDistance(t.toCrossing)}` : ""}`;
    els.coachText.textContent = info.text;
    const key = `c-${Math.round(t.crossing.at)}`;
    if (!state.spoken.has(key)) {
      state.spoken.add(key);
      speak(info.voice);
      if (navigator.vibrate) navigator.vibrate(t.crossing.kind === "none" ? [200, 100, 200] : 120);
    }
  } else {
    els.coach.classList.add("hidden");
  }

  const atDest = state.destPos && haversine(pos, state.destPos) < 22 && t.progress > 0.5;
  if (t.remaining < 20 || atDest) {
    arrive();
    return;
  }

  // Сошёл с маршрута. При плохом GPS и в демо не перестраиваем — иначе маршрут прыгает.
  const acc = pos.accuracy || 0;
  const tooSoon = Date.now() - (state.navStartedAt || 0) < 4000;
  if (state.demo || acc > 45 || tooSoon) {
    state.offCount = 0;
  } else {
    const limit = Math.max(60, acc * 2);
    state.offCount = t.offRoute > limit ? state.offCount + 1 : 0;
    if (state.offCount >= 3 && Date.now() - state.lastReroute > 20000 && !state.building) {
      state.lastReroute = Date.now();
      state.offCount = 0;
      toast("Вы ушли с маршрута — перестраиваю");
      speak("Вы ушли с маршрута. Перестраиваю.");
      buildRoute({ reroute: true });
    }
  }
}

function startSimulation() {
  stopSimulation();
  const nav = state.nav;
  let s = state.track ? state.track.s : 0;
  const speed = Math.max(nav.mode === "car" ? 40 : 10, nav.total / 90);
  state.simTimer = setInterval(() => {
    if (!state.navigating || state.nav !== nav) return stopSimulation();
    s = Math.min(nav.total, s + speed * 0.5);
    const p = pointAt(nav, s);
    setUserPosition(p.lat, p.lon, 6);
  }, 500);
}

function stopSimulation() {
  clearInterval(state.simTimer);
  state.simTimer = null;
}

function stopNavigation() {
  if (!state.navigating) return;
  state.navigating = false;
  stopSimulation();
  state.wakeLock?.release?.().catch(() => {});
  state.wakeLock = null;
  document.body.classList.remove("navigating");
  els.navTop.classList.add("hidden");
  els.navBottom.classList.add("hidden");
  els.coach.classList.add("hidden");
  state.passedLayer?.remove();
  state.passedLayer = null;
  setUserIcon(false);
  if (state.userPos) state.userMarker.setLatLng([state.userPos.lat, state.userPos.lon]);
  updatePeek();
}

function arrive() {
  const fair = state.maxProgress > 0.6;
  stopNavigation();
  speak("Ты на месте. Молодец!");
  if (navigator.vibrate) navigator.vibrate([100, 60, 100, 60, 250]);
  if (fair) {
    state.stars += 1;
    store.set("sw_stars", state.stars);
    renderStars();
  }
  els.arriveText.textContent = fair
    ? `+1 звезда безопасности. У тебя уже ${state.stars} ⭐`
    : "Маршрут завершён.";
  openModal(els.arriveModal);
}

function toggleOverview() {
  if (state.followUser) {
    state.followUser = false;
    fitRoute(state.route.latlngs);
    els.navOverview.textContent = "◎";
  } else {
    state.followUser = true;
    els.navOverview.textContent = "⤢";
    if (state.track) state.map.setView([state.track.snapped.lat, state.track.snapped.lon], 17);
  }
}

/* ================= опасные места ================= */

function ruDays(n) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return `${n} день`;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${n} дня`;
  return `${n} дней`;
}

function markId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function rememberHazards(next, { announce = true } = {}) {
  const list = Array.isArray(next) ? next : [];
  const sig = list.map((item) => item.id).sort().join("|");
  const changed = sig !== state.hazardSig;
  if (announce && state.hazardSig && changed) {
    const known = new Set(state.hazardSig.split("|").filter(Boolean));
    if (list.some((item) => !known.has(item.id) && !state.unsynced.has(item.id))) {
      toast("На общей карте новая отметка");
    }
  }
  state.hazardSig = sig;
  state.hazards = list;
  store.set("sw_hazards", list);
  drawHazards();
  if (changed) rescoreAfterHazards();
}

function queueMarkChange(change) {
  const outbox = store.get("sw_mark_outbox", []);
  outbox.push(change);
  store.set("sw_mark_outbox", outbox);
}

let hazardSync = null;
let hazardEpoch = 0;

async function refreshSharedHazards() {
  if (state.savingHazard || hazardSync) return hazardSync;
  const epoch = hazardEpoch;
  hazardSync = (async () => {
    try {
      let items = await fetchMarks();
      const outbox = store.get("sw_mark_outbox", []);
      if (outbox.length) {
        items = await changeMarks(outbox);
        store.set("sw_mark_outbox", []);
        outbox.forEach((change) => state.unsynced.delete(change.id || change.item?.id));
      }
      if (!store.get("sw_marks_shared", false)) {
        const legacy = store.get("sw_hazards", []).map((raw) => {
          const ts = Number(raw.ts) || Date.now();
          return normalizeMark({
            id: String(raw.id || markId()),
            lat: raw.lat,
            lon: raw.lon,
            type: raw.type,
            ts,
            exp: Number(raw.exp) || ts + hazardTtlMs(raw.type),
          });
        }).filter(Boolean);
        const changes = legacy
          .filter((item) => !items.some((have) => have.id === item.id) && !duplicateMark(items, item))
          .map((item) => ({ op: "add", item }));
        if (changes.length) items = await changeMarks(changes);
        store.set("sw_marks_shared", true);
      }
      if (epoch !== hazardEpoch) return;
      rememberHazards(items);
    } catch {
      /* остаётся последний сохранённый список */
    } finally {
      hazardSync = null;
    }
  })();
  return hazardSync;
}

function drawHazards() {
  if (!state.hazardLayer) return;
  state.hazardLayer.clearLayers();
  state.hazards.forEach((h) => {
    const type = HAZARD_TYPES.find((t) => t.id === h.type) || HAZARD_TYPES[5];
    const marker = L.marker([h.lat, h.lon], {
      icon: L.divIcon({ className: "", html: `<div class="hazard-marker">${type.icon}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
    });
    const exp = Number(h.exp) || Number(h.ts) + hazardTtlMs(h.type);
    const left = Math.max(1, Math.ceil((exp - Date.now()) / 86400000));
    const box = document.createElement("div");
    const note = state.unsynced.has(h.id)
      ? "пока только на этом телефоне"
      : `видно всем · пропадёт через ${ruDays(left)}`;
    box.innerHTML = `<b>${escapeHtml(type.label)}</b><br><small>${note}</small><br>`;
    const del = document.createElement("button");
    del.className = "popup-btn";
    del.textContent = "Убрать с общей карты";
    del.addEventListener("click", () => removeSharedHazard(h.id));
    box.appendChild(del);
    marker.bindPopup(box).addTo(state.hazardLayer);
  });
}

async function removeSharedHazard(id) {
  state.unsynced.add(id);
  hazardEpoch += 1;
  rememberHazards(state.hazards.filter((item) => item.id !== id), { announce: false });
  try {
    const next = await changeMarks([{ op: "remove", id }]);
    hazardEpoch += 1;
    state.unsynced.delete(id);
    rememberHazards(next, { announce: false });
    toast("Отметку убрали у всех");
  } catch {
    queueMarkChange({ op: "remove", id });
    toast("Уберу с общей карты, когда появится связь");
  }
}

function rescoreAfterHazards() {
  if (!state.walkRoute || state.navigating) return;
  if (state.destPos && state.userPos) buildRoute();
  else {
    rescoreWalk(state.walkRoute, safetyCtx());
    paintRoutes({ fit: false });
  }
}

function toggleReportMode(on = !state.reportMode) {
  state.reportMode = on;
  els.btnReport.classList.toggle("active", on);
  document.body.classList.toggle("reporting", on);
  if (on) {
    closeSheet();
    toast("Нажмите на карту. Отметку увидят все");
  }
}

function renderHazardTypes() {
  els.hazardTypes.innerHTML = "";
  HAZARD_TYPES.forEach((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "hazard-type";
    b.textContent = `${t.icon} ${t.label}`;
    b.addEventListener("click", () => saveSharedHazard(t));
    els.hazardTypes.appendChild(b);
  });
}

async function saveSharedHazard(type) {
  if (!state.pendingHazard || state.savingHazard) return;
  const ts = Date.now();
  const draft = normalizeMark({
    id: markId(),
    lat: state.pendingHazard.lat,
    lon: state.pendingHazard.lon,
    type: type.id,
    ts,
    exp: ts + hazardTtlMs(type.id),
  });
  state.pendingHazard = null;
  closeModal(els.hazardModal);
  if (!draft) return;
  if (duplicateMark(state.hazards, draft)) {
    toast("Рядом уже есть такая отметка");
    return;
  }
  state.savingHazard = true;
  hazardEpoch += 1;
  state.unsynced.add(draft.id);
  rememberHazards([...state.hazards, draft], { announce: false });
  try {
    const next = await changeMarks([{ op: "add", item: draft }]);
    hazardEpoch += 1;
    state.unsynced.delete(draft.id);
    rememberHazards(next, { announce: false });
    toast(next.some((item) => item.id === draft.id) ? "Отметка на общей карте. Её увидят и другие" : "Рядом уже есть такая отметка");
  } catch (err) {
    queueMarkChange({ op: "add", item: draft });
    toast(err.status === 429 ? "Слишком много отметок за час. Эта отправится чуть позже" : "Сохранил на этом телефоне. На общую карту уйдёт, когда появится связь");
  } finally {
    state.savingHazard = false;
  }
}

/* ================= родителям и SOS ================= */

async function shareText(title, text, url) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch {
      /* отменено */
    }
  }
  const full = url ? `${text}\n${url}` : text;
  if (state.parentPhone) {
    location.href = `sms:${state.parentPhone}?body=${encodeURIComponent(full)}`;
    return;
  }
  try {
    await navigator.clipboard.writeText(full);
    toast("Текст скопирован — отправьте его родителю");
  } catch {
    prompt("Скопируйте и отправьте родителю:", full);
  }
}

function shareRoute() {
  if (!state.destPos || !state.walkRoute) return;
  const w = state.walkRoute;
  const url = appUrl({ to: `${state.destPos.lat.toFixed(6)},${state.destPos.lon.toFixed(6)}`, name: state.destPos.label });
  shareText(
    "Мой маршрут",
    `Иду: ${state.destPos.label}. Пешком ${formatDuration(w.duration)}, безопасность маршрута ${w.safety.score}/100.`,
    url
  );
}

function tellLeft() {
  const t = state.track;
  const eta = t ? clock(new Date(Date.now() + t.remainingTime * 1000)) : "скоро";
  shareText("Я вышел", `Я вышел(а). Иду: ${state.destPos?.label || "по маршруту"}. Буду примерно в ${eta}.`);
}

function tellArrived() {
  shareText("Я дошёл", `Я дошёл(а): ${state.destPos?.label || "на место"} в ${clock(new Date())} ✅`);
}

function sendSos() {
  if (!state.userPos) {
    toast("Нет координат — включите геолокацию");
    return;
  }
  const { lat, lon } = state.userPos;
  const url = appUrl({ child: `${lat.toFixed(6)},${lon.toFixed(6)}` });
  shareText(
    "SOS",
    `SOS! Мне нужна помощь. Я здесь: ${els.currentAddress.textContent}. Карта: https://yandex.ru/maps/?pt=${lon.toFixed(6)},${lat.toFixed(6)}&z=17`,
    url
  );
}

function tidyPhone(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const digits = text.replace(/\D/g, "");
  if (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")) return `+7${digits.slice(1)}`;
  if (digits.length === 10) return `+7${digits}`;
  if (text.startsWith("+") && digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return "";
}

function fillParentFields() {
  const phone = state.parentPhone || "";
  if (els.parentPhone && document.activeElement !== els.parentPhone) els.parentPhone.value = phone;
  if (els.sosParentPhone && document.activeElement !== els.sosParentPhone) els.sosParentPhone.value = phone;
}

function rememberParent(raw, options = {}) {
  const text = String(raw || "").trim();
  const phone = tidyPhone(text);
  if (text && !phone) {
    if (!options.silent) toast("Номер нужен целиком, например +7 900 000-00-00");
    return false;
  }
  state.parentPhone = phone;
  store.set("sw_parent", phone);
  writeParentPhone(phone).catch(() => {});
  fillParentFields();
  updateParentUi();
  return true;
}

function updateParentUi() {
  if (state.parentPhone) {
    els.sosCallParent.href = `tel:${state.parentPhone}`;
    els.sosCallParent.classList.remove("disabled");
  } else {
    els.sosCallParent.href = "#";
    els.sosCallParent.classList.add("disabled");
  }
}

function openSettings() {
  els.lessonTime.value = state.settings.lessonTime || "";
  els.lessonBuffer.value = String(state.settings.buffer || 5);
  fillParentFields();
  openModal(els.settingsModal);
}

function saveSettings() {
  if (!rememberParent(els.parentPhone.value)) return;
  state.settings = { lessonTime: els.lessonTime.value, buffer: Number(els.lessonBuffer.value) || 5 };
  store.set("sw_settings", state.settings);
  renderLeaveCard();
  closeModal(els.settingsModal);
  toast(state.parentPhone ? "Номер родителя сохранён на этом телефоне" : "Сохранено");
}

/* ================= геолокация и демо ================= */

function showGpsHelp() {
  if (state.demo || state.userPos) return;
  els.currentAddress.textContent = "Геолокация недоступна";
  els.gpsMeta.textContent = "нажмите ▶ — демо Старого города";
}

function armGpsWatchdog() {
  clearTimeout(state.gpsWatchdog);
  state.gpsWatchdog = setTimeout(() => {
    if (state.demo || state.userPos) return;
    showGpsHelp();
    setStatus("GPS не ответил. Для показа нажмите ▶ вверху справа — откроется Старый город.", "warn");
  }, 14000);
}

function startGeo() {
  const fromDemo = state.demo;
  state.demo = false;
  if (!state.compass) {
    state.compass = createCompass((h) => {
      state.heading = h;
      if (!state.navigating) showHeading(h);
    });
    state.compass.start();
  }
  if (!state.geo) {
    state.geo = createGeoTracker({
      onAccuracy: (p) => {
        if (state.demo) return;
        if (state.userPos) {
          state.userPos.accuracy = p.accuracy;
          state.accuracyCircle?.setRadius(Math.max(p.accuracy, 3));
        }
        updateGpsMeta(p.accuracy);
      },
      onUpdate: (p) => {
        if (state.demo) return;
        if (p.heading != null) {
          state.heading = p.heading;
          if (!state.navigating) showHeading(p.heading);
        }
        setUserPosition(p.lat, p.lon, p.accuracy, { moved: p.moved !== false });
        if (state.navigating) return;
        const last = state.lastGeoPos;
        if (!last || haversine(last, p) > 45) {
          state.lastGeoPos = { lat: p.lat, lon: p.lon };
          clearTimeout(state.addressTimer);
          state.addressTimer = setTimeout(refreshCurrentAddress, 700);
        }
      },
      onStatus: (text, type) => {
        if (state.demo) return;
        if (type === "error") showGpsHelp();
        if (hasBuiltRoute() && type !== "error") return;
        setStatus(text, type || "");
      },
    });
  }
  if (fromDemo) state.geo.reset();
  state.geo.start();
  if (!state.userPos) armGpsWatchdog();
}

async function useDemoPosition() {
  if (state.navigating) stopNavigation();
  clearTimeout(state.gpsWatchdog);
  state.demo = true;
  state.geo?.stop();
  state.followUser = true;
  const lat = 47.5268;
  const lon = 42.1445;
  setUserPosition(lat, lon, 12);
  state.map.setView([lat, lon], 16);
  toast("Демо: вы в Старом городе. В навигаторе точка поедет по маршруту сама");
  if (!hasBuiltRoute()) {
    setStatus("Демо-режим. Выберите куда идти — в навигаторе точка пойдёт по маршруту сама.", "ok");
    openSheet();
  }
  await refreshCurrentAddress();
}

/* ================= ссылки от родителей ================= */

function applyUrlParams() {
  const p = new URLSearchParams(location.search);
  const parse = (v) => {
    const [lat, lon] = (v || "").split(",").map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  };

  const child = parse(p.get("child"));
  if (child) {
    L.marker([child.lat, child.lon], {
      icon: L.divIcon({ className: "", html: '<div class="child-marker">SOS</div>', iconSize: [46, 46], iconAnchor: [23, 23] }),
      zIndexOffset: 2000,
    })
      .bindPopup("Ребёнок отправил SOS отсюда")
      .addTo(state.map)
      .openPopup();
    state.map.setView([child.lat, child.lon], 17);
    const label = "Место, откуда ребёнок отправил SOS";
    els.destination.value = label;
    setDestination({ ...child, label });
    state.pendingAutoRoute = true;
    setStatus("Ребёнок отправил SOS. Построю путь к нему, как только определится ваше местоположение.", "error");
    return;
  }

  const to = parse(p.get("to"));
  if (to) {
    const label = p.get("name") || "Точка из ссылки";
    els.destination.value = label;
    setDestination({ ...to, label });
    state.pendingAutoRoute = true;
    setStatus("Маршрут из ссылки — построю, как только определится ваше местоположение.");
  }
}

/* ================= установка ================= */

function setupPwa() {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    state.installEvent = e;
    els.btnInstall.classList.remove("hidden");
  });
  els.btnInstall.addEventListener("click", async () => {
    if (!state.installEvent) return;
    state.installEvent.prompt();
    await state.installEvent.userChoice.catch(() => null);
    state.installEvent = null;
    els.btnInstall.classList.add("hidden");
  });
}

/* ================= события ================= */

function bindEvents() {
  els.destination.addEventListener("focus", openSheet);
  els.destination.addEventListener("input", () => {
    const q = els.destination.value.trim();
    const same = state.destPos?.label && q.toLowerCase() === String(state.destPos.label).toLowerCase();
    if (!same) {
      state.destPos = null;
      state.destMarker.setOpacity(0);
      if (hasBuiltRoute()) {
        state.walkRoute = null;
        state.walkOthers = [];
        state.carRoute = null;
        state.route = null;
        state.routeGroup.clearLayers();
        renderPanel();
      }
    }
    updateRouteButton();
    clearTimeout(state.searchTimer);
    if (q.length < 2) {
      els.suggestions.classList.remove("open");
      return;
    }
    state.searchTimer = setTimeout(async () => {
      const gen = ++searchGen;
      try {
        const items = await searchAddress(q);
        if (gen !== searchGen) return;
        showSuggestions(items);
      } catch (err) {
        if (gen !== searchGen) return;
        setStatus(err.message, "error");
      }
    }, 350);
  });
  els.destination.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      els.suggestions.classList.remove("open");
      buildRoute();
    }
  });

  els.peekMain.addEventListener("click", () => {
    openSheet();
    if (!hasBuiltRoute()) setTimeout(() => els.destination.focus(), 250);
  });
  els.peekGo.addEventListener("click", startNavigation);
  setupSheetDrag();

  els.btnRoute.addEventListener("click", () => buildRoute());
  els.btnNav.addEventListener("click", startNavigation);
  els.modeWalk.addEventListener("click", () => setActiveMode("foot"));
  els.modeCar.addEventListener("click", () => setActiveMode("car"));

  els.btnLocate.addEventListener("click", () => {
    state.followUser = true;
    state.compass?.start();
    startGeo();
    state.geo.refresh();
    if (state.userPos) {
      state.map.setView([state.userPos.lat, state.userPos.lon], 17);
      refreshCurrentAddress();
    }
  });
  els.btnDemo.addEventListener("click", useDemoPosition);
  els.btnReport.addEventListener("click", () => toggleReportMode());
  els.btnSos.addEventListener("click", () => {
    fillParentFields();
    updateParentUi();
    renderSafePlaces();
    openModal(els.sosModal);
  });
  els.btnLayer.addEventListener("click", toggleSafetyLayer);
  els.btnFolk.addEventListener("click", toggleFolkLayer);
  $("legendClose").addEventListener("click", () => {
    store.set("sw_legend_hidden", true);
    updateLegend();
    updateFolkLegend();
  });
  $("folkLegendClose").addEventListener("click", () => {
    store.set("sw_folk_legend_hidden", true);
    updateFolkLegend();
  });
  document.addEventListener("click", () => state.compass?.start(), { once: true });
  els.sosParentPhone.addEventListener("change", () => {
    if (rememberParent(els.sosParentPhone.value)) {
      toast(state.parentPhone ? "Номер родителя сохранён на этом телефоне" : "Номер родителя убран");
    }
  });
  els.sosSend.addEventListener("click", () => {
    if (els.sosParentPhone.value.trim()) rememberParent(els.sosParentPhone.value);
    sendSos();
  });
  els.sosCallParent.addEventListener("click", (e) => {
    if (els.sosParentPhone.value.trim()) rememberParent(els.sosParentPhone.value, { silent: true });
    if (!state.parentPhone) {
      e.preventDefault();
      els.sosParentPhone.focus();
      toast("Впишите телефон родителя. Он сохранится, пока не удалите приложение");
    }
  });

  els.btnLessons.addEventListener("click", openSettings);
  els.settingsSave.addEventListener("click", saveSettings);

  els.btnSaveHome.addEventListener("click", () => {
    if (!state.destPos) return;
    state.home = { ...state.destPos };
    store.set("sw_home", state.home);
    renderQuick();
    toast("Дом сохранён — теперь хватит кнопки «Домой»");
  });
  els.btnShare.addEventListener("click", shareRoute);
  const toggleVoice = () => {
    state.voiceOn = !state.voiceOn;
    store.set("sw_voice", state.voiceOn);
    els.navVoice.classList.toggle("on", state.voiceOn);
    renderPanel();
    if (state.voiceOn) speak("Голосовые подсказки включены");
    else window.speechSynthesis?.cancel();
  };
  els.btnVoice.addEventListener("click", toggleVoice);
  els.navVoice.addEventListener("click", toggleVoice);
  els.btnSteps.addEventListener("click", () => els.stepsList.classList.toggle("hidden"));

  els.navStop.addEventListener("click", () => {
    stopNavigation();
    window.speechSynthesis?.cancel();
    toast("Навигация завершена");
  });
  els.navOverview.addEventListener("click", toggleOverview);
  els.navTell.addEventListener("click", tellLeft);
  els.arriveTell.addEventListener("click", tellArrived);

  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => closeModal($(b.dataset.close))));
  document.querySelectorAll(".modal").forEach((m) =>
    m.addEventListener("click", (e) => {
      if (e.target === m) closeModal(m);
    })
  );
  document.addEventListener("click", (e) => {
    if (!els.suggestions.contains(e.target) && e.target !== els.destination) els.suggestions.classList.remove("open");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      refreshSharedHazards();
      if (state.navigating) requestWakeLock();
    }
  });
  window.addEventListener("offline", () => toast("Нет интернета. Пока сеть не вернётся, новый маршрут не построится."));
  window.addEventListener("online", () => {
    toast("Сеть снова есть");
    refreshSharedHazards();
  });
}

async function boot() {
  if (location.hostname.endsWith("deed.page")) document.body.classList.add("hosted");
  document.body.classList.add("sheet-open");
  try {
    const savedPhone = await readParentPhone();
    if (savedPhone) state.parentPhone = savedPhone;
    else if (state.parentPhone) writeParentPhone(state.parentPhone).catch(() => {});
    await loadData();
    initMap();
    renderQuick();
    renderHazardTypes();
    renderStars();
    updateParentUi();
    bindEvents();
    setupPwa();
    applyUrlParams();
    renderPanel();
    drawSafetyLayer();
    drawFolkLayer();
    updateFolkLegend();
    startGeo();
    refreshSharedHazards();
    setInterval(refreshSharedHazards, 20000);
    setInterval(renderLeaveCard, 30000);
  } catch (err) {
    console.error(err);
    setStatus("Ошибка запуска. Откройте через http://localhost:5600", "error");
  }
}

boot();

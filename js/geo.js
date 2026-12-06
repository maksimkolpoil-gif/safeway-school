/**
 * Точная геолокация:
 * - только спутниковый режим (enableHighAccuracy, без кэша)
 * - фильтр Калмана: сглаживает дрожание и не «замораживает» точку при движении
 * - отсев грубых точек от Wi‑Fi/вышек, когда уже есть хороший GPS
 * - компас телефона для направления взгляда
 */

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;

function distanceM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export function accuracyLabel(acc) {
  if (!acc) return { text: "уточняю…", level: "" };
  if (acc <= 8) return { text: `отличная точность ±${Math.round(acc)} м`, level: "ok" };
  if (acc <= 20) return { text: `хорошая точность ±${Math.round(acc)} м`, level: "ok" };
  if (acc <= 50) return { text: `средняя точность ±${Math.round(acc)} м`, level: "warn" };
  return { text: `слабый сигнал ±${Math.round(acc)} м`, level: "bad" };
}

export function createGeoTracker(callbacks = {}) {
  const { onUpdate, onAccuracy, onStatus, onError } = callbacks;

  const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 };
  const SPEED = 3; // м/с — запас на быструю ходьбу/бег; задаёт, как быстро «стареет» оценка

  let watchId = null;
  let est = null; // { lat, lon, variance, ts }
  let lastGoodFix = 0;
  let lastEmitted = null;
  let startedAt = 0;
  let hintShown = false;
  let lastRaw = null;

  function emitStatus(text, type) {
    if (onStatus) onStatus(text, type);
  }

  function kalman(lat, lon, acc, ts) {
    acc = Math.max(acc, 3);
    if (!est) {
      est = { lat, lon, variance: acc * acc, ts };
      return true;
    }
    const dt = Math.max(0, (ts - est.ts) / 1000);
    const variance = est.variance + dt * SPEED * SPEED;
    const d = distanceM(est, { lat, lon });
    const sigma = Math.sqrt(variance + acc * acc);

    // Грубая точка от вышек/Wi‑Fi, когда спутники только что давали хороший сигнал
    if (acc > 60 && Date.now() - lastGoodFix < 30000) return false;

    if (d > 4 * sigma) {
      // Резкий скачок: верим только точному измерению
      if (acc > 25) return false;
      est = { lat, lon, variance: acc * acc, ts };
      return true;
    }

    const k = variance / (variance + acc * acc);
    est = {
      lat: est.lat + k * (lat - est.lat),
      lon: est.lon + k * (lon - est.lon),
      variance: (1 - k) * variance,
      ts,
    };
    return true;
  }

  function handlePosition(pos) {
    const { latitude, longitude, accuracy, heading, speed } = pos.coords;
    const now = Date.now();
    const ts = pos.timestamp || now;
    if (now - ts > 15000) return; // устаревшая точка из кэша
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const acc = Number.isFinite(accuracy) && accuracy > 0 ? accuracy : 999;
    lastRaw = acc;
    if (acc <= 25) lastGoodFix = now;

    if (!kalman(latitude, longitude, acc, ts)) return;

    const shownAcc = Math.max(3, Math.min(acc, Math.sqrt(est.variance)));
    const moved = !lastEmitted || distanceM(lastEmitted, est) >= 2;

    if (!moved) {
      if (onAccuracy && Math.round(lastEmitted.accuracy) !== Math.round(shownAcc)) {
        onAccuracy({ lat: est.lat, lon: est.lon, accuracy: shownAcc, raw: acc });
      }
      lastEmitted = { lat: est.lat, lon: est.lon, accuracy: shownAcc };
      checkHints(shownAcc);
      return;
    }

    lastEmitted = { lat: est.lat, lon: est.lon, accuracy: shownAcc };
    if (onUpdate) {
      onUpdate({
        lat: est.lat,
        lon: est.lon,
        accuracy: shownAcc,
        raw: acc,
        heading: Number.isFinite(heading) && speed > 0.8 ? heading : null,
        speed: Number.isFinite(speed) ? speed : null,
        moved: true,
      });
    }
    checkHints(shownAcc);
  }

  function checkHints(acc) {
    if (hintShown || Date.now() - startedAt < 15000) return;
    if (lastRaw > 1000) {
      hintShown = true;
      emitStatus(
        "Телефон даёт примерное местоположение. Включите «Точная геопозиция» для браузера: Настройки → Приложения → браузер → Разрешения → Местоположение.",
        "error"
      );
    } else if (acc > 40) {
      hintShown = true;
      emitStatus(
        "Сигнал GPS слабый. Включите в настройках телефона «Точность местоположения» (Google) или Wi‑Fi, и выйдите из здания — точность станет 3–10 м.",
        "warn"
      );
    }
  }

  function handleError(err) {
    const map = {
      1: "Нет разрешения на геолокацию. Разрешите доступ к местоположению в браузере.",
      2: "Спутники не видны. Выйдите на улицу или подойдите к окну.",
      3: "GPS долго не отвечает, продолжаю искать спутники…",
    };
    if (onError) onError(err);
    emitStatus(map[err.code] || "Ошибка геолокации", err.code === 3 ? "warn" : "error");
  }

  function reset() {
    est = null;
    lastEmitted = null;
    lastGoodFix = 0;
    lastRaw = null;
  }

  function start() {
    if (!navigator.geolocation) {
      emitStatus("Геолокация не поддерживается этим устройством", "error");
      return;
    }
    if (watchId != null) return; // слежение уже идёт — не сбрасываем прогрев спутников
    startedAt = Date.now();
    hintShown = false;
    emitStatus("Ищу спутники GPS… на улице точность будет выше", "");
    navigator.geolocation.getCurrentPosition(handlePosition, handleError, opts);
    watchId = navigator.geolocation.watchPosition(handlePosition, handleError, opts);
  }

  /** Повторный запрос свежей точки без сброса слежения */
  function refresh() {
    if (watchId == null) return start();
    navigator.geolocation.getCurrentPosition(handlePosition, () => {}, opts);
  }

  function stop() {
    if (watchId != null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
  }

  return { start, stop, refresh, reset, getEstimate: () => (est ? { ...est } : null) };
}

/** Компас: направление, куда смотрит телефон (градусы от севера) */
export function createCompass(onHeading) {
  let active = false;
  let last = null;

  const handler = (e) => {
    let h = null;
    if (typeof e.webkitCompassHeading === "number") h = e.webkitCompassHeading;
    else if (e.absolute && e.alpha != null) h = 360 - e.alpha;
    if (h == null) return;
    const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    h = (h + angle + 360) % 360;
    if (last == null || Math.abs(((h - last + 540) % 360) - 180) > 3) {
      last = h;
      onHeading(h);
    }
  };

  async function start() {
    if (active) return;
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== "granted") return;
      }
    } catch {
      return;
    }
    active = true;
    if ("ondeviceorientationabsolute" in window) window.addEventListener("deviceorientationabsolute", handler);
    else window.addEventListener("deviceorientation", handler);
  }

  return { start };
}

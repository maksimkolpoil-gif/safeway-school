import http from "http";
import fs from "fs";
import path from "path";
import { registerAccount, confirmAccount, confirmByCode, resendCode, loginAccount, cancelRegistration, mailboxConfigured, browserDelivery, sendConfirmation } from "./auth-mail.mjs";

const root = process.cwd();
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webmanifest": "application/manifest+json",
};

function meters(aLat, aLon, bLat, bLon) {
  const dy = (aLat - bLat) * 110540;
  const dx = (aLon - bLon) * 111320 * Math.cos((aLat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

async function yandexText(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      "Accept-Language": "ru-RU,ru;q=0.9",
    },
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.text();
}

function firstOrgPhoto(html) {
  const ids = [...html.matchAll(/get-altay\/(\d+)\/([0-9a-z]+)/g)].map((m) => `${m[1]}/${m[2]}`);
  const id = [...new Set(ids)][0];
  return id ? `https://avatars.mds.yandex.net/get-altay/${id}/XXL_height` : "";
}

async function placePhoto(lat, lon, query) {
  const q = encodeURIComponent(query || "Волгодонск");
  const search = `https://yandex.ru/maps/11036/volgodonsk/search/${q}/?ll=${lon}%2C${lat}&z=17`;
  const html = await yandexText(search);
  const snippets = [...html.matchAll(/data-id="(\d+)"[\s\S]{0,240}?data-coordinates="([\d.]+),([\d.]+)"/g)].map((m) => ({
    id: m[1],
    lon: Number(m[2]),
    lat: Number(m[3]),
  }));
  snippets.sort((a, b) => meters(lat, lon, a.lat, a.lon) - meters(lat, lon, b.lat, b.lon));
  const nearest = snippets.find((item) => meters(lat, lon, item.lat, item.lon) < 180);
  if (!nearest) return null;
  const at = html.indexOf(`data-id="${nearest.id}"`);
  const block = at >= 0 ? html.slice(at, at + 1800) : "";
  const label = block.match(/aria-label="([^"]{8,160})"/);
  const gallery = await yandexText(`https://yandex.ru/maps/org/${nearest.id}/gallery/`);
  const src = firstOrgPhoto(gallery);
  if (!src) return null;
  return {
    src,
    dist: Math.round(meters(lat, lon, nearest.lat, nearest.lon)),
    title: label ? label[1] : "Яндекс Карты",
  };
}

function yandexImageUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.hostname !== "avatars.mds.yandex.net") return "";
    if (!url.pathname.startsWith("/get-altay/")) return "";
    return url.toString();
  } catch {
    return "";
  }
}

const imageCache = new Map();

async function loadYandexImage(src) {
  if (imageCache.has(src)) return imageCache.get(src);
  const res = await fetch(src, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      Referer: "https://yandex.ru/maps/",
    },
  });
  if (!res.ok) throw new Error(String(res.status));
  const type = res.headers.get("content-type") || "image/jpeg";
  if (!type.startsWith("image/")) throw new Error("not-image");
  const body = Buffer.from(await res.arrayBuffer());
  if (imageCache.size > 40) imageCache.delete(imageCache.keys().next().value);
  const item = { type, body };
  imageCache.set(src, item);
  return item;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, "http://127.0.0.1");
  if (requestUrl.pathname === "/api/auth/register" && req.method === "POST") {
    try {
      const body = await readJson(req);
      const created = registerAccount(body);
      if (created.status !== 200) {
        sendJson(res, created.status, { error: created.error });
        return;
      }
      let sent = true;
      try {
        await sendConfirmation({ to: created.user.email, code: created.code });
      } catch (err) {
        sent = false;
        console.error("mail", err.message);
      }
      sendJson(res, 200, { sent, email: created.user.email });
    } catch {
      sendJson(res, 400, { error: "Некорректный запрос" });
    }
    return;
  }
  if (requestUrl.pathname === "/api/auth/confirm-code" && req.method === "POST") {
    try {
      const result = confirmByCode(await readJson(req));
      sendJson(res, result.status, result.user ? { user: result.user } : { error: result.error });
    } catch {
      sendJson(res, 400, { error: "Некорректный запрос" });
    }
    return;
  }
  if (requestUrl.pathname === "/api/auth/resend" && req.method === "POST") {
    try {
      const issued = resendCode((await readJson(req)).login);
      if (issued.status !== 200) {
        sendJson(res, issued.status, { error: issued.error });
        return;
      }
      let sent = true;
      try {
        await sendConfirmation({ to: issued.email, code: issued.code });
      } catch (err) {
        sent = false;
        console.error("mail", err.message);
      }
      sendJson(res, 200, { sent });
    } catch {
      sendJson(res, 400, { error: "Некорректный запрос" });
    }
    return;
  }
  if (requestUrl.pathname === "/api/auth/confirm") {
    const result = confirmAccount(requestUrl.searchParams.get("token") || "");
    sendJson(res, result.status, result.user ? { user: result.user } : { error: result.error });
    return;
  }
  if (requestUrl.pathname === "/api/auth/login" && req.method === "POST") {
    try {
      const result = loginAccount(await readJson(req));
      sendJson(res, result.status, result.user ? { user: result.user } : { error: result.error });
    } catch {
      sendJson(res, 400, { error: "Некорректный запрос" });
    }
    return;
  }
  if (requestUrl.pathname === "/api/auth/mailbox") {
    sendJson(res, 200, { configured: mailboxConfigured() });
    return;
  }
  if (requestUrl.pathname === "/api/place-image") {
    const src = yandexImageUrl(requestUrl.searchParams.get("src") || "");
    if (!src) {
      res.writeHead(400);
      res.end("no");
      return;
    }
    try {
      const image = await loadYandexImage(src);
      res.writeHead(200, { "Content-Type": image.type, "Cache-Control": "public, max-age=86400" });
      res.end(image.body);
    } catch {
      res.writeHead(502);
      res.end("no");
    }
    return;
  }
  if (requestUrl.pathname === "/api/place-photo") {
    try {
      const lat = Number(requestUrl.searchParams.get("lat"));
      const lon = Number(requestUrl.searchParams.get("lon"));
      const query = requestUrl.searchParams.get("q") || "";
      const photo = Number.isFinite(lat) && Number.isFinite(lon) ? await placePhoto(lat, lon, query) : null;
      res.writeHead(photo ? 200 : 404, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(photo || { src: "" }));
    } catch (err) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ src: "", error: err.message }));
    }
    return;
  }
  let rel = decodeURIComponent(requestUrl.pathname);
  if (rel === "/") rel = "/map.html";
  const file = path.resolve(root, `.${rel}`);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end("no");
    return;
  }
  res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

server.listen(5755, "127.0.0.1", () => console.log("map on 5755"));

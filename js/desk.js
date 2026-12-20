/** Кабинеты, сохранённые маршруты, свои живые имена и отчёт для города. Данные остаются на этом телефоне. */

const USERS_KEY = "sw_users";
const SESSION_KEY = "sw_session";
const ROUTES_KEY = "sw_saved_routes";
const FOLK_KEY = "sw_folk_added";
const AUTH_KEY = "sw_auth";

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

async function sha256(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function ensureAccounts() {
  const users = read(USERS_KEY, []);
  if (users.some((u) => u.role === "admin")) return users;
  users.push({
    id: "admin",
    login: "admin",
    hash: await sha256("volgodonsk"),
    role: "admin",
  });
  write(USERS_KEY, users);
  return users;
}

export function currentUser() {
  const auth = read(AUTH_KEY, null);
  if (auth?.verified && auth.login) return auth;
  const id = localStorage.getItem(SESSION_KEY);
  if (!id) return null;
  return read(USERS_KEY, []).find((u) => u.id === id) || null;
}

export function saveServerUser(user) {
  write(AUTH_KEY, user);
  localStorage.setItem(SESSION_KEY, user.id);
}

export async function registerUser(login, password) {
  const name = String(login || "").trim();
  const pass = String(password || "");
  if (name.length < 3) throw new Error("Логин должен быть не короче 3 символов");
  if (pass.length < 6) throw new Error("Пароль должен быть не короче 6 символов");
  const users = read(USERS_KEY, []);
  if (users.some((u) => u.login.toLowerCase() === name.toLowerCase())) throw new Error("Такой логин уже есть на этом телефоне");
  const user = { id: crypto.randomUUID(), login: name, hash: await sha256(pass), role: "user" };
  users.push(user);
  write(USERS_KEY, users);
  localStorage.setItem(SESSION_KEY, user.id);
  return user;
}

export async function loginUser(login, password) {
  const name = String(login || "").trim().toLowerCase();
  const hash = await sha256(password || "");
  const user = read(USERS_KEY, []).find((u) => u.login.toLowerCase() === name && u.hash === hash);
  if (!user) throw new Error("Неверный логин или пароль");
  localStorage.setItem(SESSION_KEY, user.id);
  return user;
}

export function logoutUser() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(AUTH_KEY);
}

const MAIL_KEY = "sw_mail_pending";

function mailCodeHash(login, code) {
  const digits = String(code || "").replace(/\D/g, "");
  return sha256(`${String(login || "").trim().toLowerCase()}:${digits}`);
}

export function hasMailPending(login) {
  const pending = read(MAIL_KEY, null);
  return Boolean(pending && pending.login.toLowerCase() === String(login || "").trim().toLowerCase());
}

export async function saveMailPending({ login, email, password, code }) {
  const name = String(login || "").trim();
  const mail = String(email || "").trim().toLowerCase();
  const users = read(USERS_KEY, []);
  if (users.some((user) => user.login.toLowerCase() === name.toLowerCase() || user.email === mail)) {
    throw new Error("Такой логин или почта уже есть");
  }
  const pending = {
    id: crypto.randomUUID(),
    login: name,
    email: mail,
    hash: await sha256(password),
    codeHash: await mailCodeHash(name, code),
    codeExp: Date.now() + 60 * 60 * 1000,
    tries: 0,
  };
  write(MAIL_KEY, pending);
}

export async function refreshMailCode(login, code) {
  const pending = read(MAIL_KEY, null);
  if (!pending || pending.login.toLowerCase() !== String(login || "").trim().toLowerCase()) {
    throw new Error("Кабинет не найден");
  }
  pending.codeHash = await mailCodeHash(pending.login, code);
  pending.codeExp = Date.now() + 60 * 60 * 1000;
  pending.tries = 0;
  write(MAIL_KEY, pending);
}

export async function confirmMailPending(login, code) {
  const pending = read(MAIL_KEY, null);
  const name = String(login || "").trim().toLowerCase();
  if (!pending || pending.login.toLowerCase() !== name) throw new Error("Кабинет не найден");
  if (!pending.codeExp || pending.codeExp < Date.now()) throw new Error("Код истёк. Отправьте новый");
  if ((pending.tries || 0) >= 5) throw new Error("Слишком много попыток. Отправьте новый код");
  if ((await mailCodeHash(pending.login, code)) !== pending.codeHash) {
    pending.tries = (pending.tries || 0) + 1;
    write(MAIL_KEY, pending);
    throw new Error("Неверный код");
  }
  const user = { id: pending.id, login: pending.login, email: pending.email, hash: pending.hash, role: "user", verified: true };
  const users = read(USERS_KEY, []);
  users.push(user);
  write(USERS_KEY, users);
  const pub = { id: user.id, login: user.login, email: user.email, role: "user", verified: true };
  write(AUTH_KEY, pub);
  localStorage.setItem(SESSION_KEY, user.id);
  localStorage.removeItem(MAIL_KEY);
  return pub;
}

export function loadRoutes() {
  return read(ROUTES_KEY, []);
}

export function saveRouteRecord(record) {
  const routes = loadRoutes();
  routes.unshift(record);
  write(ROUTES_KEY, routes.slice(0, 40));
  return routes;
}

export function updateRoute(id, patch) {
  const routes = loadRoutes().map((r) => (r.id === id ? { ...r, ...patch } : r));
  write(ROUTES_KEY, routes);
  return routes;
}

let favoriteTick = Date.now();

/** В любимых не больше пяти. Новый встаёт первым, самый старый уходит из любимых. Сам маршрут остаётся в сохранённых. */
export function setFavorite(id, on) {
  let routes = loadRoutes();
  let dropped = null;
  if (on) {
    const favs = routes
      .filter((route) => route.favorite && route.id !== id)
      .sort((a, b) => (a.favoriteAt || 0) - (b.favoriteAt || 0));
    if (favs.length >= 5) {
      dropped = favs[0];
      routes = routes.map((route) => (route.id === dropped.id ? { ...route, favorite: false } : route));
    }
    routes = routes.map((route) => (route.id === id ? { ...route, favorite: true, favoriteAt: ++favoriteTick } : route));
  } else {
    routes = routes.map((route) => (route.id === id ? { ...route, favorite: false } : route));
  }
  write(ROUTES_KEY, routes);
  return { routes, dropped };
}

export function deleteRoute(id) {
  const routes = loadRoutes().filter((r) => r.id !== id);
  write(ROUTES_KEY, routes);
  return routes;
}

export function loadFolkAdded() {
  return read(FOLK_KEY, []);
}

export function addFolkMark(mark) {
  const marks = loadFolkAdded();
  marks.unshift(mark);
  write(FOLK_KEY, marks);
  return marks;
}

export function setFolkStatus(id, status) {
  const marks = loadFolkAdded().map((m) => (m.id === id ? { ...m, status } : m));
  write(FOLK_KEY, marks);
  return marks;
}

function escapeReport(value) {
  return String(value ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

export function hazardReportHtml(hazards, types) {
  const rows = (hazards || [])
    .map((h) => {
      const type = types.find((t) => t.id === h.type);
      const when = new Date(h.ts || Date.now()).toLocaleString("ru-RU");
      const label = escapeReport(type ? type.label : h.type);
      const street = escapeReport(h.street || "адрес не найден");
      return `<tr><td>${escapeReport(when)}</td><td>${label}</td><td>${street}</td><td>${Number(h.lat).toFixed(5)}, ${Number(h.lon).toFixed(5)}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Отметки с этого телефона</title>
<style>body{font-family:Segoe UI,sans-serif;margin:24px;color:#122} h1{font-size:22px} p{color:#445} table{width:100%;border-collapse:collapse;margin-top:16px} td,th{border:1px solid #ccc;padding:8px;text-align:left;font-size:14px} th{background:#f3f6f4}</style>
</head><body><h1>Отчёт с этого телефона</h1><p>Это не сводка по всему Волгодонску. Здесь только отметки, которые есть на этом телефоне. ${new Date().toLocaleString("ru-RU")} · записей: ${(hazards || []).length}</p>
<table><thead><tr><th>Когда</th><th>Тип</th><th>Улица</th><th>Координаты</th></tr></thead><tbody>${rows || "<tr><td colspan='4'>Меток пока нет</td></tr>"}</tbody></table>
<p>Типы: темно, нет тротуара, опасный переход, бездомные собаки, стройка или яма, подозрительные люди.</p>
<script>window.onload=()=>window.print()<\/script></body></html>`;
}

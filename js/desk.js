/** Кабинеты, сохранённые маршруты, свои живые имена и отчёт для города. Данные остаются на этом телефоне. */

const USERS_KEY = "sw_users";
const SESSION_KEY = "sw_session";
const ROUTES_KEY = "sw_saved_routes";
const FOLK_KEY = "sw_folk_added";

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
  const id = localStorage.getItem(SESSION_KEY);
  if (!id) return null;
  return read(USERS_KEY, []).find((u) => u.id === id) || null;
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
      return `<tr><td>${escapeReport(when)}</td><td>${label}</td><td>${Number(h.lat).toFixed(5)}, ${Number(h.lon).toFixed(5)}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Проблемные места Волгодонска</title>
<style>body{font-family:Segoe UI,sans-serif;margin:24px;color:#122} h1{font-size:22px} p{color:#445} table{width:100%;border-collapse:collapse;margin-top:16px} td,th{border:1px solid #ccc;padding:8px;text-align:left;font-size:14px} th{background:#f3f6f4}</style>
</head><body><h1>Отчёт проблемных мест</h1><p>Волгодонск · SafeWay · ${new Date().toLocaleString("ru-RU")} · записей: ${(hazards || []).length}</p>
<table><thead><tr><th>Когда</th><th>Тип</th><th>Координаты</th></tr></thead><tbody>${rows || "<tr><td colspan='3'>Меток пока нет</td></tr>"}</tbody></table>
<p>Типы: темно, нет тротуара, опасный переход, бездомные собаки, стройка или яма, подозрительные люди.</p>
<script>window.onload=()=>window.print()<\/script></body></html>`;
}

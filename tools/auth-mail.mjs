import fs from "fs";
import path from "path";
import crypto from "crypto";
import tls from "tls";
import { spawn } from "child_process";

const storePath = path.resolve("data/auth-store.json");

function loadEnvFile() {
  const file = path.resolve(".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([^#=]+)=(.*)$/);
    if (!match) continue;
    const key = match[1].trim();
    if (!process.env[key]) process.env[key] = match[2].trim();
  }
}

loadEnvFile();

function readStore() {
  try {
    return JSON.parse(fs.readFileSync(storePath, "utf8"));
  } catch {
    return { users: [], tokens: [] };
  }
}

function writeStore(store) {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString("hex");
  return { salt, hash };
}

function ownMailboxConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.MAIL_FROM);
}

export function mailboxConfigured() {
  return true;
}

export function browserDelivery() {
  return false;
}

function publicUser(user) {
  return { id: user.id, login: user.login, email: user.email, role: "user", verified: Boolean(user.verified) };
}

function hashCode(code, salt) {
  return crypto.scryptSync(String(code), `${salt}:code`, 32).toString("hex");
}

function freshCode(user) {
  const code = String(crypto.randomInt(1000, 10000));
  user.codeHash = hashCode(code, user.salt);
  user.codeExp = Date.now() + 60 * 60 * 1000;
  user.codeTries = 0;
  return code;
}

export function registerAccount({ login, email, password }) {
  const name = String(login || "").trim();
  const mail = String(email || "").trim().toLowerCase();
  const pass = String(password || "");
  if (name.length < 3) return { status: 400, error: "Логин должен быть не короче 3 символов" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return { status: 400, error: "Нужна настоящая почта, на неё придёт письмо" };
  if (pass.length < 6) return { status: 400, error: "Пароль должен быть не короче 6 символов" };
  const store = readStore();
  if (store.users.some((user) => user.login.toLowerCase() === name.toLowerCase() || user.email === mail)) {
    return { status: 409, error: "Такой логин или почта уже есть" };
  }
  const { salt, hash } = hashPassword(pass);
  const user = { id: crypto.randomUUID(), login: name, email: mail, salt, hash, verified: false, created: Date.now() };
  const code = freshCode(user);
  store.users.push(user);
  writeStore(store);
  return { status: 200, user: publicUser(user), code };
}

export function resendCode(login) {
  const store = readStore();
  const name = String(login || "").trim().toLowerCase();
  const user = store.users.find((entry) => entry.login.toLowerCase() === name);
  if (!user) return { status: 404, error: "Кабинет не найден" };
  if (user.verified) return { status: 400, error: "Почта уже подтверждена" };
  const code = freshCode(user);
  writeStore(store);
  return { status: 200, email: user.email, code };
}

export function confirmByCode({ login, code }) {
  const store = readStore();
  const name = String(login || "").trim().toLowerCase();
  const user = store.users.find((entry) => entry.login.toLowerCase() === name);
  if (!user) return { status: 400, error: "Кабинет не найден" };
  if (user.verified) return { status: 200, user: publicUser(user) };
  if (!user.codeExp || user.codeExp < Date.now()) return { status: 400, error: "Код истёк. Отправьте новый" };
  if ((user.codeTries || 0) >= 5) return { status: 429, error: "Слишком много попыток. Отправьте новый код" };
  const digits = String(code || "").replace(/\D/g, "");
  if (hashCode(digits, user.salt) !== user.codeHash) {
    user.codeTries = (user.codeTries || 0) + 1;
    writeStore(store);
    return { status: 400, error: "Неверный код" };
  }
  user.verified = true;
  user.codeHash = "";
  user.codeExp = 0;
  writeStore(store);
  return { status: 200, user: publicUser(user) };
}

export function confirmAccount(token) {
  const store = readStore();
  const item = store.tokens.find((entry) => entry.token === token && entry.exp > Date.now());
  if (!item) return { status: 400, error: "Ссылка устарела или уже использована" };
  const user = store.users.find((entry) => entry.id === item.userId);
  if (!user) return { status: 400, error: "Кабинет не найден" };
  user.verified = true;
  store.tokens = store.tokens.filter((entry) => entry.token !== token);
  writeStore(store);
  return { status: 200, user: publicUser(user) };
}

export function cancelRegistration(userId) {
  const store = readStore();
  store.users = store.users.filter((user) => user.id !== userId);
  store.tokens = store.tokens.filter((item) => item.userId !== userId);
  writeStore(store);
}

export function loginAccount({ login, password }) {
  const name = String(login || "").trim().toLowerCase();
  const store = readStore();
  const user = store.users.find((entry) => entry.login.toLowerCase() === name);
  if (!user) return { status: 401, error: "Неверный логин или пароль" };
  const { hash } = hashPassword(password, user.salt);
  if (hash !== user.hash) return { status: 401, error: "Неверный логин или пароль" };
  if (!user.verified) return { status: 403, error: "Сначала введите код из письма" };
  return { status: 200, user: publicUser(user) };
}

function createSmtp(socket) {
  let buf = "";
  const waiters = [];
  socket.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let index = buf.indexOf("\n");
    while (index >= 0) {
      const line = buf.slice(0, index).replace(/\r$/, "");
      buf = buf.slice(index + 1);
      index = buf.indexOf("\n");
      if (!line || /^\d{3}-/.test(line)) continue;
      const waiter = waiters.shift();
      if (!waiter) continue;
      const code = Number(line.slice(0, 3));
      if (code >= 400) waiter.reject(new Error(line));
      else waiter.resolve(line);
    }
  });
  return {
    next() {
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
    async cmd(line) {
      const pending = this.next();
      socket.write(`${line}\r\n`);
      return pending;
    },
  };
}

async function sendByForm({ to, code }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(to)}`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: "http://127.0.0.1:5755",
        Referer: "http://127.0.0.1:5755/map.html",
      },
      body: JSON.stringify({
        _subject: "Код SafeWay",
        _captcha: "false",
        _template: "box",
        code,
        message: `Код подтверждения: ${code}\n\nВведите эти 4 цифры в SafeWay. Так проверяется, что вы не робот и почта ваша.\nКод действует 1 час.`,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || String(data.success) !== "true") throw new Error(data.message || "Письмо не ушло");
  } finally {
    clearTimeout(timer);
  }
}

function sendViaOutlook({ to, code }) {
  const script = path.resolve("tools/send-outlook.ps1");
  return new Promise((resolve, reject) => {
    const child = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-To", to, "-Code", code],
      { windowsHide: true }
    );
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Outlook не успел отправить письмо"));
    }, 8000);
    child.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
    });
    child.on("exit", (status) => {
      clearTimeout(timer);
      if (status === 0) resolve();
      else reject(new Error(err.trim() || "Outlook не отправил письмо"));
    });
  });
}

function sendViaForm({ to, code }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  const body = new URLSearchParams({
    _domain: "safeway-school",
    _to: to,
    _subject: "Код SafeWay",
    _captcha: "false",
    _template: "box",
    message: `Код подтверждения: ${code}\n\nВведите эти 4 цифры в окне SafeWay. Ссылку открывать не нужно.\nКод действует 1 час.`,
  });
  return fetch("https://api.formsubmit.cc/submit", {
    method: "POST",
    signal: ctrl.signal,
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json, text/html" },
    body,
  }).then(async (res) => {
    const text = await res.text();
    if (!res.ok || /needs activation/i.test(text) || /"success"\s*:\s*false/i.test(text)) throw new Error("Письмо не ушло");
  }).finally(() => clearTimeout(timer));
}

export async function sendConfirmation({ to, code }) {
  if (!ownMailboxConfigured()) return sendViaForm({ to, code });
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.MAIL_FROM;
  const socket = tls.connect({ host, port, servername: host });
  const smtp = createSmtp(socket);
  const greeting = smtp.next();
  await new Promise((resolve, reject) => {
    socket.once("secureConnect", resolve);
    socket.once("error", reject);
  });
  await greeting;
  await smtp.cmd("EHLO safeway");
  await smtp.cmd("AUTH LOGIN");
  await smtp.cmd(Buffer.from(user).toString("base64"));
  await smtp.cmd(Buffer.from(pass).toString("base64"));
  await smtp.cmd(`MAIL FROM:<${from}>`);
  await smtp.cmd(`RCPT TO:<${to}>`);
  await smtp.cmd("DATA");
  const subject = Buffer.from("Код SafeWay").toString("base64");
  const text = `Здравствуйте.\n\nКод подтверждения: ${code}\n\nВведите эти 4 цифры в окне регистрации SafeWay. Так мы проверяем, что вы не робот и почта ваша.\nКод действует 1 час.\n`;
  const accepted = smtp.next();
  socket.write(`From: ${from}\r\nTo: ${to}\r\nSubject: =?UTF-8?B?${subject}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n.\r\n`);
  await accepted;
  socket.end();
}

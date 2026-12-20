// Telegram voice auto-reply (userbot) + mini web panel.
// Env: API_ID, API_HASH, TG_SESSION, UI_PASSWORD, PORT (8080), DATA_DIR (./data)
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const UI_PASSWORD = process.env.UI_PASSWORD || "";
const BUNDLED_VOICE = path.join(__dirname, "voice.ogg");
const CUSTOM_VOICE = path.join(DATA_DIR, "voice.ogg");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const LOG_FILE = path.join(DATA_DIR, "logs.jsonl");

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- config ----------
const DEFAULTS = { enabled: true, gapHours: 6, skipContacts: false };
let config = { ...DEFAULTS };
try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) }; } catch {}
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
const voicePath = () => (fs.existsSync(CUSTOM_VOICE) ? CUSTOM_VOICE : BUNDLED_VOICE);

// ---------- logs ----------
const logs = [];
const stats = { received: 0, sent: 0, errors: 0, since: Date.now() };
function log(level, msg, extra = {}) {
  const entry = { t: Date.now(), level, msg, ...extra };
  logs.push(entry);
  if (logs.length > 500) logs.shift();
  console.log(`[${new Date(entry.t).toISOString()}] ${level.toUpperCase()} ${msg}`);
  try { fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\n"); } catch {}
}
try { // keep only the last 2000 lines on disk
  const lines = fs.readFileSync(LOG_FILE, "utf8").trim().split("\n");
  if (lines.length > 2000) fs.writeFileSync(LOG_FILE, lines.slice(-2000).join("\n") + "\n");
  for (const l of lines.slice(-200)) { try { logs.push(JSON.parse(l)); } catch {} }
} catch {}

// ---------- telegram ----------
let tg = { status: "not configured", me: null };
let client = null;
const lastSent = new Map(); // userId -> ts, guards against double sends

async function onMessage(event) {
  try {
    const msg = event.message;
    if (!event.isPrivate || msg.out) return;
    const sender = await msg.getSender();
    if (!sender || sender.bot || sender.self || String(sender.id) === "777000") return;
    stats.received++;
    const uid = String(sender.id);
    const name = [sender.firstName, sender.lastName].filter(Boolean).join(" ") || sender.username || uid;
    if (!config.enabled) return log("info", `پیام از ${name} (ربات خاموش است)`);
    if (config.skipContacts && sender.contact) return log("info", `پیام از ${name} (مخاطب، رد شد)`);

    const gapMs = config.gapHours * 3600 * 1000;
    const nowMs = msg.date * 1000;
    if (lastSent.has(uid) && nowMs - lastSent.get(uid) < gapMs) return;

    // previous incoming message from this person, older than this one
    const history = await client.getMessages(sender, { limit: 30, maxId: msg.id });
    const prev = history.find((m) => !m.out);
    const first = !prev;
    const gapOk = prev && nowMs - prev.date * 1000 > gapMs;

    if (!first && !gapOk) {
      const ago = ((nowMs - prev.date * 1000) / 3600000).toFixed(1);
      return log("info", `پیام از ${name} — آخرین پیامش ${ago} ساعت پیش بود، ویس نرفت`);
    }
    await client.sendFile(sender, { file: voicePath(), voiceNote: true });
    lastSent.set(uid, Date.now());
    stats.sent++;
    log("send", `ویس فرستاده شد به ${name}${first ? " (اولین پیام)" : ""}`, { user: name });
  } catch (e) {
    stats.errors++;
    log("error", `خطا: ${e.message}`);
  }
}

async function startTelegram() {
  const { API_ID, API_HASH, TG_SESSION } = process.env;
  if (!API_ID || !API_HASH || !TG_SESSION) {
    tg.status = "not configured";
    return log("warn", "API_ID / API_HASH / TG_SESSION تنظیم نشده؛ فقط پنل بالا آمد");
  }
  try {
    tg.status = "connecting";
    client = new TelegramClient(new StringSession(TG_SESSION), Number(API_ID), API_HASH, {
      connectionRetries: Infinity,
      autoReconnect: true,
    });
    client.setLogLevel("error");
    await client.connect();
    if (!(await client.checkAuthorization())) throw new Error("session نامعتبر است؛ دوباره npm run login بزن");
    const me = await client.getMe();
    tg = { status: "online", me: [me.firstName, me.username && "@" + me.username].filter(Boolean).join(" ") };
    client.addEventHandler(onMessage, new NewMessage({ incoming: true }));
    log("info", `وصل شد به اکانت ${tg.me}`);
  } catch (e) {
    tg.status = "error";
    log("error", `اتصال تلگرام: ${e.message}`);
  }
}

// ---------- web panel ----------
function authorized(req) {
  if (!UI_PASSWORD) return false;
  const h = req.headers.authorization || "";
  const [, b64] = h.split(" ");
  const pass = Buffer.from(b64 || "", "base64").toString().split(":").slice(1).join(":");
  const a = Buffer.from(pass), b = Buffer.from(UI_PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on("data", (c) => { size += c.length; if (size > max) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/health") return json(res, 200, { ok: true, telegram: tg.status });
  if (!UI_PASSWORD) { res.writeHead(503); return res.end("Set UI_PASSWORD env var to use the panel."); }
  if (!authorized(req)) { res.writeHead(401, { "WWW-Authenticate": 'Basic realm="panel"' }); return res.end("auth required"); }

  try {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(__dirname, "panel.html")));
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      return json(res, 200, { config, tg, stats, customVoice: fs.existsSync(CUSTOM_VOICE), logs: logs.slice(-200).reverse() });
    }
    if (req.method === "POST" && url.pathname === "/api/config") {
      const body = JSON.parse((await readBody(req, 10000)).toString() || "{}");
      if (typeof body.enabled === "boolean") config.enabled = body.enabled;
      if (typeof body.skipContacts === "boolean") config.skipContacts = body.skipContacts;
      if (body.gapHours !== undefined) {
        const g = Number(body.gapHours);
        if (!(g >= 0 && g <= 24 * 365)) return json(res, 400, { error: "gapHours نامعتبر" });
        config.gapHours = g;
      }
      saveConfig();
      log("info", `تنظیمات عوض شد: ${JSON.stringify(config)}`);
      return json(res, 200, { config });
    }
    if (req.method === "GET" && url.pathname === "/api/voice") {
      res.writeHead(200, { "Content-Type": "audio/ogg", "Cache-Control": "no-store" });
      return fs.createReadStream(voicePath()).pipe(res);
    }
    if (req.method === "POST" && url.pathname === "/api/voice") {
      const buf = await readBody(req, 10 * 1024 * 1024);
      if (buf.slice(0, 4).toString() !== "OggS") return json(res, 400, { error: "فقط فایل ogg (opus) قبول است" });
      fs.writeFileSync(CUSTOM_VOICE, buf);
      log("info", `ویس جدید آپلود شد (${Math.round(buf.length / 1024)} KB)`);
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && url.pathname === "/api/voice") {
      if (fs.existsSync(CUSTOM_VOICE)) fs.unlinkSync(CUSTOM_VOICE);
      log("info", "ویس به نسخه‌ی پیش‌فرض برگشت");
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/api/test") {
      if (tg.status !== "online") return json(res, 400, { error: "تلگرام وصل نیست" });
      await client.sendFile("me", { file: voicePath(), voiceNote: true });
      log("send", "ویس تست به Saved Messages رفت");
      return json(res, 200, { ok: true });
    }
    if (req.method === "DELETE" && url.pathname === "/api/logs") {
      logs.length = 0; fs.writeFileSync(LOG_FILE, "");
      return json(res, 200, { ok: true });
    }
    res.writeHead(404); res.end("not found");
  } catch (e) {
    log("error", `پنل: ${e.message}`);
    json(res, 500, { error: e.message });
  }
});

server.listen(PORT, () => log("info", `پنل روی پورت ${PORT}`));
startTelegram();
process.on("unhandledRejection", (e) => log("error", `unhandled: ${e && e.message}`));

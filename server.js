"use strict";
// ==========================================================================
// 15-17. HTTP API, HTTP সার্ভার, ব্যাকআপ/রিস্টোর ও ব্যাকগ্রাউন্ড লুপ
// ==========================================================================
const fs = require("fs");
const path = require("path");
const http = require("http");
const tar = require("tar");
const {
  DATA_DIR, APP_DIR, APK_FILE_ID, SOURCE_FILE_ID, BACKUP_ENABLED,
  BACKUP_INTERVAL, BACKUP_FILENAME, WEBHOOK_SECRET, POLL_SECRET, TG_API,
  PANEL_ORDER, REGISTER_SECRET,
} = require("./config");
const {
  log, sleep, digits, today_local, PanelError, ApiError, esc,
  normalize_range,
} = require("./util");
const {
  main_db, partner_db, ensure_schema, get_user_by_key, get_user,
  touch_user, reset_daily, me_data, recent_otps_for_numbers,
  recent_otp_for_number, user_numbers, user_withdrawals, enabled_methods,
  withdraw_enabled, min_withdraw, create_withdrawal, get_float_setting,
  total_dirty, get_db, record_number, ensure_user,
} = require("./db");
const {
  fetch_ranges, panel_name, allocate, public_panels,
} = require("./panels");
const {
  get_file, send_document, get_chat, download_telegram_file,
  pin_chat_message, delete_message,
} = require("./tgapi");
const {
  list_active_partners, partner_env, get_partner, get_partner_by_owner,
  request_partner, approve_partner, save_partner_bot, save_partner_admin,
  activate_partner, pause_partner, resume_partner, delete_partner,
  set_partner_webhook,
} = require("./partners");
const { notify_number, referral_link } = require("./botui");
const { poll_once, handle_update, notify_admin_withdraw } = require("./handlers");
const ghbackup = require("./ghbackup");

const TMP_DIR = path.join(__dirname, ".tmp");
fs.mkdirSync(TMP_DIR, { recursive: true });

// ==========================================================================
// Response helpers
// ==========================================================================
class Response {
  constructor(status = 200, body = Buffer.alloc(0), headers = {}) {
    this.status = status;
    this.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
    this.headers = headers;
  }
}

function json_response(data, status = 200, cors = true) {
  const headers = { "Content-Type": "application/json; charset=utf-8" };
  if (cors) Object.assign(headers, cors_headers());
  return new Response(status, Buffer.from(JSON.stringify(data), "utf8"), headers);
}

function text_response(text, status = 200, content_type = "text/plain; charset=utf-8") {
  return new Response(status, Buffer.from(String(text), "utf8"), { "Content-Type": content_type });
}

function cors_headers() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-API-Key, Authorization",
    "Access-Control-Max-Age": "86400",
  };
}

function normalize_panel(value) {
  const text = String(value || "").trim().toLowerCase();
  const aliases = {
    "voltx": "voltx", "voltx sms": "voltx", "stex": "stex", "stex sms": "stex",
    "mk": "mk", "mk network": "mk", "mknetwork": "mk", "yesms": "yesms",
    "arzensms": "arzensms", "arzen sms": "arzensms", "arzen": "arzensms",
  };
  return aliases[text] || text;
}

function extract_key(headers, query) {
  let key = String(headers["x-api-key"] || "").trim();
  if (!key) {
    const auth = String(headers["authorization"] || "").trim();
    key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : auth;
  }
  if (!key) key = String(query.key || "").trim();
  return key;
}

function current_user(env, headers, query) {
  const key = extract_key(headers, query);
  if (!key) throw new ApiError(401, "Missing API key. Open the bot, tap API and copy your key.");
  let user = get_user_by_key(env, key);
  let partner = null;
  if (!user) {
    for (const candidate of list_active_partners(env)) {
      try {
        const pdb = partner_db(candidate.id);
        const row = pdb.one("SELECT * FROM users WHERE api_key=?", [key]);
        if (row) {
          user = row;
          partner = candidate;
          break;
        }
      } catch (e) { /* continue */ }
    }
  }
  if (!user) throw new ApiError(401, "Invalid API key. Copy the key from the bot's API button.");
  if (parseInt(user.banned || 0, 10)) throw new ApiError(403, "This account is banned.");
  const touch_env = partner ? partner_env(env, partner) : env;
  touch_user(touch_env, user.telegram_id);
  if (partner) {
    user = Object.assign({}, user);
    user.__partner = partner;
  }
  return user;
}

function serialize_otp(env, row) {
  return {
    number: row.number, code: row.otp_code, otp_code: row.otp_code,
    message: row.otp_message || row.otp_code, panel: row.panel,
    panel_name: panel_name(env, String(row.panel || "")), range: row.range_id,
    received_at: row.otp_at, id: row.id,
  };
}

// API-এর ছোট রানটাইম স্টেট (number allocation cooldown)
const ALLOC_COOLDOWN = new Map();

async function handle_api(env, method, pathName, query, headers, body) {
  if (method === "OPTIONS") return new Response(204, Buffer.alloc(0), cors_headers());
  try {
    if (pathName === "/api/health") {
      let users = null;
      try { users = env.db.scalar("SELECT COUNT(*) FROM users"); } catch (e) { users = null; }
      return json_response({
        ok: true, service: "fb-tool-bot", time: Math.floor(Date.now() / 1000),
        users, gh: ghbackup.status(),
      });
    }
    let user = current_user(env, headers, query);
    if (user.__partner) env = partner_env(env, user.__partner);
    if (pathName === "/api/me" && method === "GET") {
      let fresh = user;
      if (String(user.stats_date || "") !== today_local()) {
        reset_daily(env, user.telegram_id);
        fresh = get_user(env, user.telegram_id) || user;
      }
      const data = me_data(env, fresh.telegram_id);
      const withdraw_on = data.settings.withdraw_enabled === "1" || data.settings.withdraw_enabled === "true";
      let minimum = 100, per_otp = 0.05;
      try { minimum = parseFloat(data.settings.min_withdraw || "100"); } catch (e) { minimum = 100; }
      try { per_otp = parseFloat(data.settings.referral_bonus || "0.05"); } catch (e) { per_otp = 0.05; }
      return json_response({
        ok: true,
        user: {
          telegram_id: fresh.telegram_id, first_name: fresh.first_name || "",
          username: fresh.username || "", api_key: fresh.api_key,
          balance: parseFloat(fresh.balance || 0), today_numbers: parseInt(fresh.today_numbers || 0, 10),
          today_otp: parseInt(fresh.today_otp || 0, 10), total_numbers: parseInt(fresh.total_numbers || 0, 10),
          total_otp: parseInt(fresh.total_otp || 0, 10), total_earned: parseFloat(fresh.total_earned || 0),
          sync_bal: parseFloat(fresh.sync_bal || 0), sync_otp: parseInt(fresh.sync_otp || 0, 10),
          sync_today: parseInt(fresh.sync_today || 0, 10),
        },
        withdraw: { enabled: withdraw_on, min: minimum, methods: data.methods.map((m) => ({ id: m.id, name: m.name })) },
        referral: { link: referral_link(env, fresh.telegram_id), count: data.referral.count, earned: data.referral.earned, per_otp },
        panels: public_panels(env),
      });
    }
    if (pathName === "/api/panels" && method === "GET") {
      return json_response({ ok: true, panels: public_panels(env) });
    }
    if (pathName === "/api/ranges" && method === "GET") {
      const panel_id = normalize_panel(query.panel || "voltx");
      const force = query.force === "1";
      const items = await fetch_ranges(env, panel_id, force);
      return json_response({ ok: true, panel: panel_id, panel_name: panel_name(env, panel_id), ranges: items, count: items.length });
    }
    if (pathName === "/api/allocate" && method === "POST") {
      let payload = {};
      try { payload = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { throw new ApiError(400, "Invalid JSON body."); }
      const panel_id = normalize_panel(payload.panel || "voltx");
      if (!PANEL_ORDER.includes(panel_id)) throw new ApiError(400, `Unknown panel: ${payload.panel || ""}`);
      const rid = normalize_range(payload.range_id || payload.range || "");
      if (!rid) throw new ApiError(400, "Invalid range.");
      const configured = get_float_setting(env, "cooldown_time", 0);
      const cooldown = Math.max(600, configured * 1000);
      const key = `${env.tenant}:${user.telegram_id}`;
      const last = ALLOC_COOLDOWN.get(key) || 0;
      const now = Date.now();
      if (now - last < cooldown) throw new ApiError(429, "Too fast. Wait a moment and try again.");
      ALLOC_COOLDOWN.set(key, now);
      const result = await allocate(env, panel_id, rid);
      const number = result.number;
      const request_id = parseInt(result.request_id || 0, 10);
      const saved = record_number(env, user.telegram_id, panel_id, rid, number, request_id);
      notify_number(env, user.telegram_id, panel_name(env, panel_id), rid, number);
      wakePoller();
      return json_response({
        ok: true, number, full_number: number, request_id,
        rental_id: result.rental_id || "", panel: panel_id,
        panel_name: panel_name(env, panel_id), range: rid,
        id: saved.id, balance: saved.balance,
      });
    }
    if (pathName === "/api/otps" && method === "GET") {
      const wanted = String(query.numbers || "").split(",").map((n) => n.trim()).filter(Boolean);
      if (!wanted.length) return json_response({ ok: true, otps: [] });
      wakePoller();
      let minutes = 30;
      try { minutes = Math.max(1, Math.min(180, parseInt(query.minutes || 30, 10))); } catch (e) { minutes = 30; }
      const rows = recent_otps_for_numbers(env, user.telegram_id, wanted, minutes);
      return json_response({ ok: true, otps: rows.map((row) => serialize_otp(env, row)) });
    }
    if (pathName.startsWith("/api/otp/") && method === "GET") {
      const number = decodeURIComponent(pathName.slice("/api/otp/".length));
      const row = recent_otp_for_number(env, user.telegram_id, number, 60);
      return json_response({ ok: true, otp: row ? serialize_otp(env, row) : null });
    }
    if (pathName === "/api/numbers" && method === "GET") {
      let limit = 20;
      try { limit = Math.max(1, Math.min(200, parseInt(query.limit || 20, 10))); } catch (e) { limit = 20; }
      const rows = user_numbers(env, user.telegram_id, limit);
      return json_response({ ok: true, numbers: rows.map((row) => ({
        id: row.id, number: row.number, panel: row.panel,
        panel_name: panel_name(env, String(row.panel || "")), range: row.range_id,
        status: row.status, otp: row.otp_code, message: row.otp_message,
        created_at: row.created_at,
      })) });
    }
    if (pathName === "/api/withdraw" && method === "POST") {
      let payload = {};
      try { payload = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { throw new ApiError(400, "Invalid JSON body."); }
      if (!withdraw_enabled(env)) throw new ApiError(400, "Withdrawal system is OFF right now.");
      let amount = NaN;
      try { amount = parseFloat(payload.amount); } catch (e) { amount = NaN; }
      if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, "Amount must be greater than zero.");
      const minimum = min_withdraw(env);
      if (amount < minimum) throw new ApiError(400, `Minimum withdrawal is ${minimum.toFixed(2)} BDT.`);
      const method_name = String(payload.method || "").trim();
      const available = {};
      for (const m of enabled_methods(env)) available[String(m.name).toLowerCase()] = m;
      const method_row = available[method_name.toLowerCase()];
      if (!method_row) throw new ApiError(400, "That withdrawal method is not available.");
      const account = digits(payload.account);
      if (account.length < 8) throw new ApiError(400, "Invalid account number.");
      let withdraw_id;
      try {
        withdraw_id = create_withdrawal(env, user.telegram_id, String(method_row.name), account, amount);
      } catch (err) {
        throw new ApiError(400, err.message || "Insufficient balance");
      }
      notify_admin_withdraw(env, withdraw_id);
      const fresh = get_user(env, user.telegram_id);
      return json_response({ ok: true, id: withdraw_id, status: "pending", balance: parseFloat((fresh || {}).balance || 0) });
    }
    if (pathName === "/api/withdrawals" && method === "GET") {
      const rows = user_withdrawals(env, user.telegram_id, 20);
      return json_response({ ok: true, withdrawals: rows.map((row) => ({
        id: row.id, method: row.method, account: row.account_number,
        amount: parseFloat(row.amount || 0), status: row.status, created_at: row.created_at,
      })) });
    }
    return json_response({ ok: false, error: "Not found." }, 404);
  } catch (err) {
    if (err instanceof ApiError) return json_response({ ok: false, error: err.message }, err.status);
    if (err instanceof PanelError) return json_response({ ok: false, error: err.message }, 400);
    log("API error", err.stack || err.message);
    return json_response({ ok: false, error: err.message || "Internal server error." }, 500);
  }
}

async function serve_telegram_file(env, file_id, filename, content_type) {
  file_id = String(file_id || "").trim();
  if (!file_id || !env.bot_token) return text_response("File is not available right now.", 404);
  const info = await get_file(env, file_id);
  if (!info || !info.file_path) return text_response("File is not available right now.", 404);
  let data;
  try {
    const resp = await fetch(`${TG_API}/file/bot${env.bot_token}/${info.file_path}`);
    data = Buffer.from(await resp.arrayBuffer());
  } catch (e) {
    return text_response("Could not download the file.", 502);
  }
  return new Response(200, data, {
    "Content-Type": content_type,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "public, max-age=3600",
  });
}

// ==========================================================================
// HTTP সার্ভার
// ==========================================================================
let MAIN_ENV = null;

function setMainEnv(env) { MAIN_ENV = env; }

let pollWakeResolve = null;
function wakePoller() {
  if (pollWakeResolve) {
    const r = pollWakeResolve;
    pollWakeResolve = null;
    r();
  }
}

async function handle_http(env, method, pathName, query, headers, body) {
  if (method === "OPTIONS") return new Response(204, Buffer.alloc(0), cors_headers());
  const host = headers["x-forwarded-host"] || headers["host"];
  const proto = headers["x-forwarded-proto"] || "https";
  if (host) env.public_url = `${proto}://${host}`.replace(/\/+$/, "");
  if ((pathName === "/" || pathName === "/api/health") && (method === "GET" || method === "HEAD")) {
    let users = null;
    try { users = env.db.scalar("SELECT COUNT(*) FROM users"); } catch (e) { users = null; }
    return json_response({
      ok: true, service: "fb-tool-worker", project: "FBTOOL",
      time: Math.floor(Date.now() / 1000), users, gh: ghbackup.status(),
    });
  }
  const m = /^\/telegram\/partner\/([a-zA-Z0-9]+)\/([A-Za-z0-9_-]+)$/.exec(pathName);
  if (m && method === "POST") {
    ensure_schema(env);
    const partner = get_partner(env, m[1]);
    if (!partner) return text_response("Forbidden", 403);
    if (String(partner.webhook_secret || "") !== m[2]) return text_response("Forbidden", 403);
    if (partner.webhook_secret && headers["x-telegram-bot-api-secret-token"] !== partner.webhook_secret) {
      return text_response("Forbidden", 403);
    }
    if (partner.status !== "active") return text_response("ok");
    let update;
    try { update = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { return text_response("Bad request", 400); }
    const penv = partner_env(env, partner);
    handle_update(penv, update);
    return text_response("ok");
  }
  if (pathName === "/telegram/webhook" && method === "POST") {
    if (WEBHOOK_SECRET && headers["x-telegram-bot-api-secret-token"] !== WEBHOOK_SECRET) {
      return text_response("Forbidden", 403);
    }
    let update;
    try { update = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { return text_response("Bad request", 400); }
    ensure_schema(env);
    handle_update(env, update);
    return text_response("ok");
  }
  if (pathName === "/download/fbtool-python-final.zip" && (method === "GET" || method === "HEAD")) {
    const local_zip = path.join(APP_DIR, "fbtool-python-final.zip");
    if (!fs.existsSync(local_zip)) return text_response("File not found.", 404);
    const data = fs.readFileSync(local_zip);
    return new Response(200, data, {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="fbtool-python-final.zip"',
      "Cache-Control": "no-store",
    });
  }
  if (pathName === "/download/app.apk" && (method === "GET" || method === "HEAD")) {
    return serve_telegram_file(env, APK_FILE_ID, "FB-TOOL-ZHI-debug.apk", "application/vnd.android.package-archive");
  }
  if (pathName === "/download/worker-source.zip" && (method === "GET" || method === "HEAD")) {
    return serve_telegram_file(env, SOURCE_FILE_ID, "FBTOOL_Cloudflare_Worker_Source.zip", "application/zip");
  }
  if (pathName === "/internal/poll" && method === "POST") {
    if (!POLL_SECRET || headers["x-poll-secret"] !== POLL_SECRET) return text_response("Forbidden", 403);
    ensure_schema(env);
    const delivered = await poll_once(env);
    return json_response({ ok: true, delivered });
  }
  if (pathName === "/internal/register" && method === "POST") {
    if (!REGISTER_SECRET || headers["x-register-secret"] !== REGISTER_SECRET) return text_response("Forbidden", 403);
    let payload = {};
    try { payload = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { return text_response("Bad request", 400); }
    const tid = parseInt(payload.telegram_id, 10);
    if (!tid) return json_response({ ok: false, error: "telegram_id required" }, 400);
    try {
      ensure_schema(env);
      const user = ensure_user(env, tid, String(payload.username || ""), String(payload.first_name || ""));
      return json_response({ ok: true, api_key: user.api_key, telegram_id: user.telegram_id, balance: parseFloat(user.balance || 0) });
    } catch (err) {
      return json_response({ ok: false, error: err.message || "register failed" }, 500);
    }
  }
  if (pathName === "/internal/partner" && method === "POST") {
    // TBC বট থেকে পার্টনার সাব-বট সেটআপ/কন্ট্রোল
    if (!REGISTER_SECRET || headers["x-register-secret"] !== REGISTER_SECRET) return text_response("Forbidden", 403);
    let payload = {};
    try { payload = JSON.parse(body.toString("utf8") || "{}"); } catch (e) { return text_response("Bad request", 400); }
    const owner_id = parseInt(payload.owner_id, 10);
    if (!owner_id) return json_response({ ok: false, error: "owner_id required" }, 400);
    ensure_schema(env);
    const action = String(payload.action || "status");
    try {
      if (action === "setup") {
        const token = String(payload.bot_token || "").trim();
        const admin_id = parseInt(payload.admin_id, 10);
        const group_chat_id = String(payload.group_chat_id || "").trim();
        if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token)) return json_response({ ok: false, error: "Invalid bot token." }, 400);
        if (!admin_id) return json_response({ ok: false, error: "Invalid admin ID." }, 400);
        let me = null;
        try {
          const resp = await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(20000) });
          const data = await resp.json();
          if (data.ok) me = data.result;
        } catch (e) { me = null; }
        if (!me) return json_response({ ok: false, error: "Telegram rejected this bot token." }, 400);
        // এই টোকেন অন্য পার্টনার/মেইন বটে ব্যবহার হলে আটকাও
        const taken = env.db.one("SELECT id,owner_id FROM partners WHERE bot_token=? AND owner_id<>?", [token, owner_id]);
        if (taken) return json_response({ ok: false, error: "This bot token is already used by another partner." }, 400);
        if (token === String(env.bot_token || "")) return json_response({ ok: false, error: "This is the main bot token." }, 400);
        let partner = request_partner(env, owner_id, String(payload.username || ""), String(payload.first_name || ""));
        approve_partner(env, owner_id);
        partner = get_partner_by_owner(env, owner_id);
        save_partner_bot(env, partner.id, token, me.username || "");
        save_partner_admin(env, partner.id, admin_id);
        const secret = require("crypto").randomBytes(16).toString("hex");
        const base = String(env.public_url || PUBLIC_URL || "").replace(/\/+$/, "");
        if (!base) return json_response({ ok: false, error: "Server public URL is not set." }, 500);
        const webhook_url = `${base}/telegram/partner/${partner.id}/${secret}`;
        activate_partner(env, partner.id, group_chat_id, secret);
        const hooked = await set_partner_webhook(token, webhook_url, secret);
        const fresh = get_partner(env, partner.id);
        if (hooked) { try { await partner_env(env, fresh); } catch (e) { /* ignore */ } wakePoller(); }
        return json_response({
          ok: Boolean(hooked), hooked, partner_id: partner.id,
          bot_username: me.username || "", status: fresh.status,
          error: hooked ? null : "Webhook could not be set. Check the token.",
        });
      }
      if (action === "off" || action === "on" || action === "delete") {
        const partner = get_partner_by_owner(env, owner_id);
        if (!partner) return json_response({ ok: false, error: "No partner found." }, 400);
        if (action === "delete") {
          try { await fetch(`https://api.telegram.org/bot${partner.bot_token}/deleteWebhook`, { signal: AbortSignal.timeout(15000) }); } catch (e) { /* ignore */ }
          delete_partner(env, partner.id);
        } else if (action === "off") {
          pause_partner(env, partner.id);
        } else {
          const resumed = resume_partner(env, partner.id);
          if (resumed && resumed.status === "active" && resumed.bot_token) {
            const webhook_url = `${String(env.public_url || PUBLIC_URL).replace(/\/+$/, "")}/telegram/partner/${resumed.id}/${resumed.webhook_secret}`;
            await set_partner_webhook(resumed.bot_token, webhook_url, resumed.webhook_secret);
            try { await partner_env(env, resumed); } catch (e) { /* ignore */ }
          }
          wakePoller();
        }
        const after = get_partner(env, partner.id);
        return json_response({ ok: true, status: after ? after.status : "deleted", bot_username: after ? after.bot_username : "" });
      }
      const partner = get_partner_by_owner(env, owner_id);
      if (!partner) return json_response({ ok: true, exists: false });
      return json_response({
        ok: true, exists: true, status: partner.status,
        bot_username: partner.bot_username || "", admin_id: partner.admin_id || 0,
        group_chat_id: partner.group_chat_id || "", partner_id: partner.id,
      });
    } catch (err) {
      return json_response({ ok: false, error: err.message || "partner operation failed" }, 500);
    }
  }
  if (pathName === "/internal/sync" && method === "POST") {
    if (!REGISTER_SECRET || headers["x-register-secret"] !== REGISTER_SECRET) return text_response("Forbidden", 403);
    try {
      ensure_schema(env);
      const today = today_local();
      env.db.execute(
        "UPDATE users SET sync_today=CASE WHEN sync_date<>? THEN 0 ELSE sync_today END, sync_date=? WHERE sync_date<>?",
        [today, today, today]);
      const rows = env.db.query(
        "SELECT telegram_id, balance, sync_bal, sync_otp, sync_today, total_otp, today_otp, total_numbers FROM users ORDER BY sync_otp DESC LIMIT ?",
        [parseInt(query.limit || 500, 10)]);
      return json_response({
        ok: true, today,
        users: rows.map((r) => ({
          user: String(r.telegram_id),
          sync_bal: parseFloat(r.sync_bal || 0),
          sync_otp: parseInt(r.sync_otp || 0, 10),
          sync_today: parseInt(r.sync_today || 0, 10),
          total_otp: parseInt(r.total_otp || 0, 10),
          today_otp: parseInt(r.today_otp || 0, 10),
          total_numbers: parseInt(r.total_numbers || 0, 10),
          balance: parseFloat(r.balance || 0),
        })),
      });
    } catch (err) {
      return json_response({ ok: false, error: err.message || "sync failed" }, 500);
    }
  }
  if (pathName.startsWith("/api/")) {
    try {
      ensure_schema(env);
    } catch (err) {
      return json_response({ ok: false, error: "Schema error: " + err.message }, 500);
    }
    return handle_api(env, method, pathName, query, headers, body);
  }
  return text_response("Not found", 404);
}

function makeServer(env) {
  return http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url, "http://localhost");
      const query = {};
      for (const [k, v] of parsed.searchParams) query[k] = v;
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = String(v);
      let body = Buffer.alloc(0);
      if (req.method === "POST" || req.method === "PUT") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        body = Buffer.concat(chunks);
      }
      let resp;
      try {
        resp = await handle_http(env, req.method, parsed.pathname, query, headers, body);
      } catch (err) {
        log("HTTP error", err.stack || err.message);
        resp = text_response("internal error", 500);
      }
      res.writeHead(resp.status, Object.assign({
        "Content-Length": String(resp.body.length),
        "Connection": "keep-alive",
      }, resp.headers));
      if (req.method !== "HEAD" && resp.body.length) res.end(resp.body);
      else res.end();
    } catch (err) {
      log("server handler error", err.stack || err.message);
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("internal error");
    }
  });
}

// ==========================================================================
// ব্যাকআপ, রিস্টোর
// ==========================================================================
const BACKUP_STATE = { last_message_id: 0, last_dirty: -1, last_at: 0, chat_id: "" };

async function make_backup_bytes() {
  const tmpDir = fs.mkdtempSync(path.join(TMP_DIR, "bk-"));
  try {
    const names = fs.readdirSync(DATA_DIR).filter((n) => n.endsWith(".sqlite")).sort();
    for (const name of names) {
      const p = path.join(DATA_DIR, name);
      const db = get_db(p);
      const data = db ? db.snapshotBytes() : fs.readFileSync(p);
      fs.writeFileSync(path.join(tmpDir, name), data);
    }
    if (!names.length) return Buffer.alloc(0);
    const outFile = path.join(tmpDir, "out.tar.gz");
    await tar.c({ gzip: true, cwd: tmpDir, file: outFile }, names);
    return fs.readFileSync(outFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function safe_extract_tar(data) {
  const tmpDir = fs.mkdtempSync(path.join(TMP_DIR, "bk-x-"));
  const tmpFile = path.join(tmpDir, "in.tar.gz");
  fs.writeFileSync(tmpFile, data);
  try {
    tar.x({ file: tmpFile, gzip: true, sync: true, cwd: tmpDir, strict: false, onwarn: () => {} });
    for (const name of fs.readdirSync(tmpDir)) {
      if (name === "in.tar.gz") continue;
      if (!name.endsWith(".sqlite")) continue;
      const src = path.join(tmpDir, name);
      if (!fs.statSync(src).isFile()) continue;
      const out = path.join(DATA_DIR, name);
      fs.copyFileSync(src, out);
      log("restored", name, fs.statSync(out).size, "bytes");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function restore_backup(token, _group_chat_id) {
  if (!BACKUP_ENABLED) return false;
  if (!token || token.includes("PASTE_")) return false;
  // ব্যাকআপ শুধু অ্যাডমিনের ইনবক্স/ব্যক্তিগত চ্যাটে — গ্রুপ/ইউজারে নয়।
  const candidates = [Number(process.env.ADMIN_ID) || 8037760547].filter(Boolean);
  const stub = { bot_token: token, admin_id: candidates[0] || 0, group_chat_id: "", tenant: "main", panels: {} };
  let chat = null;
  let target = null;
  for (const cid of candidates) {
    const c = await get_chat(stub, cid);
    if (c) { chat = c; target = cid; break; }
  }
  if (!chat || !target) return false;
  const pinned = chat.pinned_message || {};
  const doc = pinned.document || {};
  if (doc.file_name !== BACKUP_FILENAME) {
    log("no pinned backup found");
    return false;
  }
  const data = await download_telegram_file(stub, doc.file_id);
  if (!data) return false;
  try {
    safe_extract_tar(data);
    BACKUP_STATE.chat_id = target;
    BACKUP_STATE.last_message_id = parseInt(pinned.message_id || 0, 10);
    log("restored backup from admin chat", String(target));
    return true;
  } catch (err) {
    log("restore failed", err.stack || err.message);
    return false;
  }
}

async function backup_once(env, force = false) {
  if (!BACKUP_ENABLED) return false;
  const token = String(env.notify_token || env.bot_token || "").trim();
  if (!token || token.includes("PASTE_")) return false;
  // ব্যাকআপ শুধু অ্যাডমিনের ইনবক্সে — গ্রুপ/ইউজারে কখনো যাবে না।
  const candidates = [env.admin_id].filter(Boolean);
  const dirty = total_dirty();
  if (!force && dirty === BACKUP_STATE.last_dirty) return false;
  if (!force && Date.now() - BACKUP_STATE.last_at < 30000) return false;
  try {
    const data = await make_backup_bytes();
    if (!data.length) return false;
    let result = null;
    let usedChat = null;
    for (const cid of candidates) {
      try {
        result = await send_document(env, cid, BACKUP_FILENAME, data, "FBTOOL database backup");
        if (result) { usedChat = cid; break; }
      } catch (e) { /* try next */ }
    }
    if (!result) return false;
    const new_id = parseInt(result.message_id || 0, 10);
    const old_id = BACKUP_STATE.last_message_id;
    if (old_id && old_id !== new_id && String(BACKUP_STATE.chat_id) === String(usedChat)) {
      try { await delete_message(env, usedChat, old_id); } catch (e) { /* ignore */ }
    }
    BACKUP_STATE.chat_id = usedChat;
    BACKUP_STATE.last_message_id = new_id;
    BACKUP_STATE.last_dirty = dirty;
    BACKUP_STATE.last_at = Date.now();
    log("backup uploaded", data.length, "bytes to admin chat", String(usedChat));
    return true;
  } catch (err) {
    log("backup failed", err.stack || err.message);
    return false;
  }
}

async function backup_loop(env) {
  while (true) {
    try {
      await backup_once(env);
    } catch (e) { /* ignore */ }
    await sleep(BACKUP_INTERVAL * 1000);
  }
}

async function poll_loop() {
  while (true) {
    try {
      const envs = [];
      if (MAIN_ENV) envs.push(MAIN_ENV);
      try {
        for (const partner of list_active_partners(MAIN_ENV)) {
          try { envs.push(partner_env(MAIN_ENV, partner)); } catch (e) { /* ignore */ }
        }
      } catch (e) { /* ignore */ }
      let any_active = false;
      for (const env of envs) {
        try {
          ensure_schema(env);
          const n = parseInt(env.db.scalar("SELECT COUNT(*) AS n FROM numbers WHERE status='active'", [], 0) || 0, 10);
          if (n) any_active = true;
          await poll_once(env);
        } catch (err) {
          log("poll loop error", err.message || err);
        }
      }
      const wait = any_active ? 5000 : 60000;
      await new Promise((resolve) => {
        pollWakeResolve = resolve;
        setTimeout(() => {
          pollWakeResolve = null;
          resolve();
        }, wait);
      });
    } catch (err) {
      log("poll loop outer error", err.stack || err.message);
      await sleep(10000);
    }
  }
}

async function keepalive_loop(public_url) {
  while (true) {
    try {
      if (public_url) {
        await fetch(public_url.replace(/\/+$/, "") + "/api/health", { signal: AbortSignal.timeout(20000) });
      }
    } catch (e) { /* ignore */ }
    await sleep(8 * 60 * 1000);
  }
}

module.exports = {
  Response, json_response, text_response, cors_headers,
  normalize_panel, extract_key, current_user, serialize_otp,
  handle_api, handle_http, makeServer,
  make_backup_bytes, safe_extract_tar, restore_backup, backup_once,
  backup_loop, poll_loop, keepalive_loop,
  setMainEnv, getMainEnv: () => MAIN_ENV, wakePoller, TMP_DIR,
};

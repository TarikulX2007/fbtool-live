"use strict";
// ==========================================================================
// 06-07. SQLite ডেটাবেস, সেটিংস, ইউজার, নাম্বার, উইথড্র, রেফারেল
// ==========================================================================
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { SCHEMA, SCHEMA_VERSION, DATA_DIR, DB_PATH, PANEL_ORDER } = require("./config");
const { em, now_iso, today_local, parse_panel_time, new_api_key, digits } = require("./util");

class DB {
  constructor(dbPath) {
    this.path = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.conn = new DatabaseSync(dbPath);
    this.conn.exec("PRAGMA journal_mode = DELETE");
    this.conn.exec("PRAGMA busy_timeout = 15000");
    this.conn.exec("PRAGMA foreign_keys = ON");
    this.dirty = 0;
    this.ready = false;
  }

  execute(sql, args = []) {
    const info = this.conn.prepare(sql).run(...args);
    this.dirty += 1;
    return [Number(info.lastInsertRowid || 0), Number(info.changes || 0)];
  }

  query(sql, args = []) {
    return this.conn.prepare(sql).all(...args);
  }

  one(sql, args = []) {
    return this.conn.prepare(sql).get(...args) ?? null;
  }

  scalar(sql, args = [], def = null) {
    const row = this.one(sql, args);
    if (!row) return def;
    const value = Object.values(row)[0];
    return value === undefined ? def : value;
  }

  executescript(script) {
    this.conn.exec(script);
    this.dirty += 1;
  }

  snapshotBytes() {
    try { this.conn.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch (e) { /* ignore */ }
    return fs.readFileSync(this.path);
  }

  close() {
    try { this.conn.close(); } catch (e) { /* ignore */ }
  }
}

const _dbs = new Map();

function open_db(dbPath) {
  let db = _dbs.get(dbPath);
  if (!db) {
    db = new DB(dbPath);
    _dbs.set(dbPath, db);
  }
  return db;
}

function main_db() {
  return open_db(DB_PATH);
}

function partner_db(partner_id) {
  const safe = String(partner_id || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return open_db(path.join(DATA_DIR, `partner_${safe}.sqlite`));
}

function close_partner_db(partner_id) {
  const safe = String(partner_id || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const p = path.join(DATA_DIR, `partner_${safe}.sqlite`);
  const db = _dbs.get(p);
  if (db) {
    _dbs.delete(p);
    db.close();
  }
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try { fs.unlinkSync(p + suffix); } catch (e) { /* ignore */ }
  }
}

function total_dirty() {
  let s = 0;
  for (const db of _dbs.values()) s += db.dirty;
  return s;
}

function get_db(dbPath) {
  return _dbs.get(dbPath) || null;
}

// ==========================================================================
// সেটিংস
// ==========================================================================
function default_welcome() {
  return (em("gift_box") + " <b>WELCOME TO OTP BOT</b> " + em("gift_box") + "\n"
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + em("live") + " <b>START INSTANT OTP RECEPTION NOW!</b> " + em("live"));
}

const DEFAULT_SETTINGS = {
  welcome_message: default_welcome(),
  support_username: "@TarikulEXE",
  maintenance_mode: false,
  cooldown_time: 1,
  force_join_enabled: false,
  force_join_channels: [],
  join_alert_enabled: true,
  min_withdraw: 50,
  otp_bonus: 12e-4,
  referral_bonus: 4e-3,
  admins: [8037760547],
};

const _settingsCache = new Map(); // tenant -> [ts, obj]
const SETTINGS_CACHE_MS = 10.0;

function clear_setting_cache() {
  _settingsCache.clear();
}

function get_setting(env, key, fallback = "") {
  const row = env.db.one("SELECT value FROM settings WHERE key=?", [key]);
  return row ? String(row.value) : fallback;
}

function get_settings_map(env, keys) {
  if (!keys.length) return {};
  const marks = keys.map(() => "?").join(",");
  const rows = env.db.query(`SELECT key,value FROM settings WHERE key IN (${marks})`, keys);
  const out = {};
  for (const row of rows) out[row.key] = String(row.value);
  return out;
}

function get_settings(env) {
  const ck = env.tenant;
  const now = Date.now();
  const hit = _settingsCache.get(ck);
  if (hit && now - hit[0] < SETTINGS_CACHE_MS * 1000) return Object.assign({}, hit[1]);
  const keys = Object.keys(DEFAULT_SETTINGS);
  const raw = get_settings_map(env, keys);
  const out = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const def = DEFAULT_SETTINGS[key];
    const value = raw[key];
    if (value === undefined || value === "") {
      out[key] = Array.isArray(def) ? [...def] : def;
      continue;
    }
    if (Array.isArray(def)) {
      let parsed;
      try { parsed = JSON.parse(value); } catch (e) { parsed = null; }
      if (Array.isArray(parsed)) {
        out[key] = parsed;
      } else {
        out[key] = String(value).split(/[\s,]+/).filter((p) => p);
      }
    } else if (typeof def === "boolean") {
      out[key] = value === "1" || value === "true" || value === "True";
    } else if (typeof def === "number") {
      const n = parseFloat(value);
      out[key] = Number.isFinite(n) ? n : def;
    } else {
      out[key] = value;
    }
  }
  if (!out.welcome_message) out.welcome_message = default_welcome();
  _settingsCache.set(ck, [now, Object.assign({}, out)]);
  return Object.assign({}, out);
}

function save_settings(env, settings) {
  for (const key of Object.keys(settings)) {
    const value = settings[key];
    let text;
    if (Array.isArray(value)) text = JSON.stringify(value);
    else if (typeof value === "boolean") text = value ? "1" : "0";
    else text = String(value);
    env.db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", [key, text]);
  }
  clear_setting_cache();
}

function edit_setting(env, key, value) {
  const settings = get_settings(env);
  settings[key] = value;
  save_settings(env, settings);
  return settings;
}

function set_setting(env, key, value) {
  env.db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)", [key, String(value)]);
  clear_setting_cache();
}

function get_float_setting(env, key, fallback = 0.0) {
  try {
    const value = parseFloat(get_setting(env, key, String(fallback)));
    return Number.isFinite(value) ? value : fallback;
  } catch (e) {
    return fallback;
  }
}

function min_withdraw(env) {
  return get_float_setting(env, "min_withdraw", 100);
}

function withdraw_enabled(env) {
  return get_setting(env, "withdraw_enabled", "1") === "1";
}

function reward_per_otp(env) {
  return get_float_setting(env, "reward_per_otp", 1);
}

function referral_bonus(env) {
  return get_float_setting(env, "referral_bonus", 0.05);
}

function is_admin(env, user_id) {
  const settings = get_settings(env);
  const ids = new Set([String(env.admin_id)]);
  for (const item of settings.admins || []) ids.add(String(item));
  return ids.has(String(user_id));
}

function admin_ids(env) {
  const settings = get_settings(env);
  const ids = new Set([String(env.admin_id)]);
  for (const item of settings.admins || []) ids.add(String(item));
  const out = [];
  for (const x of ids) {
    if (/^-?\d+$/.test(x) && parseInt(x, 10) !== 0) out.push(parseInt(x, 10));
  }
  return out;
}

// ==========================================================================
// ইউজার
// ==========================================================================
function get_user(env, telegram_id) {
  return env.db.one("SELECT * FROM users WHERE telegram_id=?", [parseInt(telegram_id, 10)]);
}

function get_user_by_key(env, api_key) {
  return env.db.one("SELECT * FROM users WHERE api_key=?", [api_key]);
}

function touch_user(env, telegram_id) {
  env.db.execute("UPDATE users SET last_seen=? WHERE telegram_id=?", [now_iso(), parseInt(telegram_id, 10)]);
}

function ensure_user(env, telegram_id, username = "", first_name = "") {
  telegram_id = parseInt(telegram_id, 10);
  let user = get_user(env, telegram_id);
  if (!user) {
    let key = new_api_key();
    while (env.db.one("SELECT 1 AS x FROM users WHERE api_key=?", [key])) key = new_api_key();
    env.db.execute(
      "INSERT INTO users(telegram_id,username,first_name,api_key,stats_date,created_at,last_seen) VALUES(?,?,?,?,?,?,?)",
      [telegram_id, username || "", first_name || "", key, today_local(), now_iso(), now_iso()]);
    return get_user(env, telegram_id);
  }
  const today = today_local();
  const next_username = username || user.username || "";
  const next_first = first_name || user.first_name || "";
  const needs_reset = String(user.stats_date || "") !== today;
  const name_changed = String(next_username) !== String(user.username || "")
    || String(next_first) !== String(user.first_name || "");
  const last_seen = parse_panel_time(user.last_seen);
  const needs_touch = last_seen === null || (Date.now() - last_seen.getTime()) / 1000 > 300;
  if (!needs_reset && !name_changed && !needs_touch) return user;
  const stamp = needs_touch ? now_iso() : String(user.last_seen || now_iso());
  env.db.execute(
    "UPDATE users SET username=?, first_name=?, last_seen=?, "
    + "today_numbers=CASE WHEN stats_date<>? THEN 0 ELSE today_numbers END, "
    + "today_otp=CASE WHEN stats_date<>? THEN 0 ELSE today_otp END, stats_date=? WHERE telegram_id=?",
    [next_username, next_first, stamp, today, today, today, telegram_id]);
  const out = Object.assign({}, user);
  out.username = next_username;
  out.first_name = next_first;
  out.last_seen = stamp;
  out.today_numbers = needs_reset ? 0 : parseInt(user.today_numbers || 0, 10);
  out.today_otp = needs_reset ? 0 : parseInt(user.today_otp || 0, 10);
  out.stats_date = today;
  return out;
}

function reset_daily(env, telegram_id) {
  env.db.execute(
    "UPDATE users SET today_numbers=0,today_otp=0,stats_date=? WHERE telegram_id=? AND stats_date<>?",
    [today_local(), parseInt(telegram_id, 10), today_local()]);
}

function add_balance(env, telegram_id, amount) {
  if (!amount) return;
  env.db.execute(
    "UPDATE users SET balance=balance+?, total_earned=total_earned+? WHERE telegram_id=?",
    [amount, Math.max(0, amount), parseInt(telegram_id, 10)]);
}

function adjust_balance(env, telegram_id, amount) {
  amount = parseFloat(amount);
  if (!Number.isFinite(amount)) return;
  env.db.execute("UPDATE users SET balance=balance+? WHERE telegram_id=?", [amount, parseInt(telegram_id, 10)]);
}

function set_banned(env, telegram_id, banned) {
  env.db.execute("UPDATE users SET banned=? WHERE telegram_id=?", [banned ? 1 : 0, parseInt(telegram_id, 10)]);
}

function count_users(env) {
  return parseInt(env.db.scalar("SELECT COUNT(*) AS n FROM users", [], 0) || 0, 10);
}

function list_users(env, offset = 0, limit = 10) {
  return env.db.query("SELECT * FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?", [parseInt(limit, 10), parseInt(offset, 10)]);
}

function broadcast_users(env) {
  return env.db.query("SELECT telegram_id, first_name, username FROM users WHERE banned=0");
}

function list_all_users(env) {
  return env.db.query("SELECT telegram_id,username,first_name,balance FROM users ORDER BY created_at ASC, telegram_id ASC");
}

function leaderboard(env, limit = 20) {
  return env.db.query(
    "SELECT telegram_id,username,first_name,total_otp,total_numbers,balance FROM users "
    + "WHERE banned=0 ORDER BY total_otp DESC,total_numbers DESC LIMIT ?", [parseInt(limit, 10)]);
}

function reset_leaderboard(env) {
  env.db.execute("UPDATE users SET total_otp=0,total_numbers=0,today_otp=0,today_numbers=0");
}

// ==========================================================================
// রেফারেল
// ==========================================================================
function set_referral(env, referred_id, referrer_id) {
  if (!referred_id || !referrer_id || parseInt(referred_id, 10) === parseInt(referrer_id, 10)) return false;
  const referrer = get_user(env, referrer_id);
  if (!referrer || parseInt(referrer.banned || 0, 10)) return false;
  const referred = get_user(env, referred_id);
  if (!referred) return false;
  if (parseInt(referred.total_otp || 0, 10) > 0 || parseInt(referred.total_numbers || 0, 10) > 0) return false;
  const created = parse_panel_time(referred.created_at);
  if (created && (Date.now() - created.getTime()) / 1000 > 86400) return false;
  const [, changes] = env.db.execute(
    "INSERT OR IGNORE INTO referrals(referred_id,referrer_id,created_at) VALUES(?,?,?)",
    [parseInt(referred_id, 10), parseInt(referrer_id, 10), now_iso()]);
  return changes > 0;
}

function referral_stats(env, user_id) {
  const count = parseInt(env.db.scalar("SELECT COUNT(*) AS n FROM referrals WHERE referrer_id=?", [parseInt(user_id, 10)], 0) || 0, 10);
  const earned = parseFloat(env.db.scalar(
    "SELECT COALESCE(SUM(amount),0) AS total FROM referral_bonuses WHERE referrer_id=?",
    [parseInt(user_id, 10)], 0) || 0);
  return { count, earned };
}

function profile_extras(env, user_id) {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const count = env.db.scalar("SELECT COUNT(*) AS n FROM referrals WHERE referrer_id=?", [parseInt(user_id, 10)], 0);
  const row = env.db.one(
    "SELECT COALESCE(SUM(amount),0) AS total, "
    + "COALESCE(SUM(CASE WHEN created_at>=? THEN amount ELSE 0 END),0) AS today "
    + "FROM referral_bonuses WHERE referrer_id=?", [since, parseInt(user_id, 10)]) || {};
  const total = parseFloat(row.total || 0);
  const reward_value = get_float_setting(env, "reward_per_otp", 1);
  return {
    referralCount: parseInt(count || 0, 10),
    referralEarned: total,
    commissionTotal: total,
    commissionToday: parseFloat(row.today || 0),
    otpReward: reward_value,
  };
}

function me_data(env, user_id) {
  const count = env.db.scalar("SELECT COUNT(*) AS n FROM referrals WHERE referrer_id=?", [parseInt(user_id, 10)], 0);
  const earned = env.db.scalar(
    "SELECT COALESCE(SUM(amount),0) AS total FROM referral_bonuses WHERE referrer_id=?",
    [parseInt(user_id, 10)], 0);
  const settings = env.db.query(
    "SELECT key,value FROM settings WHERE key IN ('withdraw_enabled','min_withdraw','referral_bonus')");
  const methods = enabled_methods(env);
  const smap = {};
  for (const row of settings) smap[row.key] = String(row.value);
  return {
    referral: { count: parseInt(count || 0, 10), earned: parseFloat(earned || 0) },
    settings: smap,
    methods,
  };
}

function credit_referral_bonus(env, referred_id, number_id, bonus = null) {
  const referral = env.db.one("SELECT * FROM referrals WHERE referred_id=?", [parseInt(referred_id, 10)]);
  if (!referral) return null;
  const referrer = get_user(env, referral.referrer_id);
  if (!referrer || parseInt(referrer.banned || 0, 10)) return null;
  const amount = bonus === null ? referral_bonus(env) : parseFloat(bonus || 0);
  if (!(amount > 0)) return null;
  const [, changes] = env.db.execute(
    "INSERT OR IGNORE INTO referral_bonuses(referrer_id,referred_id,number_id,amount,created_at) VALUES(?,?,?,?,?)",
    [parseInt(referral.referrer_id, 10), parseInt(referred_id, 10), parseInt(number_id, 10), amount, now_iso()]);
  if (changes === 0) return null;
  add_balance(env, referral.referrer_id, amount);
  return { referrer_id: parseInt(referral.referrer_id, 10), amount };
}

// ==========================================================================
// অ্যাক্টিভিটি
// ==========================================================================
function log_activity(env, user_id, action, details = "") {
  env.db.execute(
    "INSERT INTO activity_logs(user_id,action,details,created_at) VALUES(?,?,?,?)",
    [parseInt(user_id, 10), action, String(details).slice(0, 500), now_iso()]);
}

function recent_activity(env, user_id, limit = 50) {
  return env.db.query("SELECT * FROM activity_logs WHERE user_id=? ORDER BY id DESC LIMIT ?",
    [parseInt(user_id, 10), parseInt(limit, 10)]);
}

// ==========================================================================
// নাম্বার
// ==========================================================================
function record_number(env, user_id, panel, range_id, number, request_id = 0) {
  const credit = Math.max(0, get_float_setting(env, "reward_per_number", 0));
  const now = now_iso();
  const today = today_local();
  const [lastId] = env.db.execute(
    "INSERT INTO numbers(user_id,panel,range_id,number,request_id,status,created_at) "
    + "VALUES(?,?,?,?,?,'active',?)",
    [parseInt(user_id, 10), panel, range_id, number, parseInt(request_id || 0, 10), now]);
  env.db.execute(
    "UPDATE users SET today_numbers=CASE WHEN stats_date<>? THEN 1 ELSE today_numbers+1 END, "
    + "today_otp=CASE WHEN stats_date<>? THEN 0 ELSE today_otp END, stats_date=?, "
    + "total_numbers=total_numbers+1, balance=balance+?, total_earned=total_earned+? WHERE telegram_id=?",
    [today, today, today, credit, credit, parseInt(user_id, 10)]);
  log_activity(env, user_id, "NUMBER_TAKEN", `${panel}:${range_id}:${number}`.slice(0, 500));
  const bal = env.db.scalar("SELECT balance FROM users WHERE telegram_id=?", [parseInt(user_id, 10)], 0);
  return { id: parseInt(lastId || 0, 10), balance: parseFloat(bal || 0) };
}

function active_numbers(env) {
  const cutoff = new Date(Date.now() - 35 * 60 * 1000).toISOString();
  return env.db.query(
    "SELECT * FROM numbers WHERE status='active' AND (otp_code IS NULL OR otp_code='') "
    + "AND created_at>=? ORDER BY id ASC LIMIT 500", [cutoff]);
}

function expire_old_numbers(env) {
  const cutoff = new Date(Date.now() - 35 * 60 * 1000).toISOString();
  env.db.execute(
    "UPDATE numbers SET status='expired' WHERE status='active' AND (otp_code IS NULL OR otp_code='') AND created_at<?",
    [cutoff]);
}

function set_number_otp_and_reward(env, number_id, code, message, otp_key = "", user_id = 0, reward = 0) {
  const now = now_iso();
  const today = today_local();
  const credit = Math.max(0, parseFloat(reward || 0));
  const [, changes] = env.db.execute(
    "UPDATE numbers SET status='otp',otp_code=?,otp_message=?,otp_key=?,otp_at=? "
    + "WHERE id=? AND (otp_code IS NULL OR otp_code='')",
    [code, message, otp_key, now, parseInt(number_id, 10)]);
  if (changes <= 0) return false;
  env.db.execute(
    "UPDATE users SET today_otp=CASE WHEN stats_date<>? THEN 1 ELSE today_otp+1 END, "
    + "today_numbers=CASE WHEN stats_date<>? THEN 0 ELSE today_numbers END, stats_date=?, "
    + "total_otp=total_otp+1, balance=balance+?, total_earned=total_earned+?, "
    + "sync_bal=sync_bal+?, sync_otp=sync_otp+1, "
    + "sync_today=CASE WHEN sync_date<>? THEN 1 ELSE sync_today+1 END, sync_date=? "
    + "WHERE telegram_id=?",
    [today, today, today, credit, credit, credit, today, today, parseInt(user_id, 10)]);
  log_activity(env, user_id, "OTP_RECEIVED", `number #${number_id}`);
  return true;
}

function recent_otps_for_numbers(env, user_id, numbers, minutes = 30) {
  const cutoff = new Date(Date.now() - minutes * 60 * 1000).toISOString();
  const rows = env.db.query(
    "SELECT * FROM numbers WHERE user_id=? AND otp_code IS NOT NULL AND otp_at>=? ORDER BY otp_at DESC LIMIT 100",
    [parseInt(user_id, 10), cutoff]);
  const wanted = numbers.map((n) => digits(n)).filter(Boolean);
  return rows.filter((row) => wanted.some((n) =>
    row.number === n || row.number.endsWith(n) || n.endsWith(row.number)));
}

function recent_otp_for_number(env, user_id, number, minutes = 60) {
  const rows = recent_otps_for_numbers(env, user_id, [number], minutes);
  return rows.length ? rows[0] : null;
}

function user_numbers(env, user_id, limit = 20) {
  return env.db.query("SELECT * FROM numbers WHERE user_id=? ORDER BY id DESC LIMIT ?",
    [parseInt(user_id, 10), parseInt(limit, 10)]);
}

// ==========================================================================
// উইথড্র
// ==========================================================================
function enabled_methods(env) {
  return env.db.query("SELECT * FROM withdraw_methods WHERE enabled=1 ORDER BY sort_order,id");
}

function create_withdrawal(env, user_id, method, account_number, amount) {
  const user = get_user(env, user_id);
  if (!user) throw new Error("User not found");
  if (parseFloat(user.balance || 0) + 1e-9 < amount) throw new Error("Insufficient balance");
  const [, changes] = env.db.execute(
    "UPDATE users SET balance=balance-? WHERE telegram_id=? AND balance>=?",
    [amount, parseInt(user_id, 10), amount]);
  if (changes === 0) throw new Error("Insufficient balance");
  const [lastId] = env.db.execute(
    "INSERT INTO withdrawals(user_id,method,account_number,amount,status,created_at) VALUES(?,?,?,?,'pending',?)",
    [parseInt(user_id, 10), method, account_number, amount, now_iso()]);
  return parseInt(lastId || 0, 10);
}

function get_withdrawal(env, withdraw_id) {
  return env.db.one(
    "SELECT w.*,u.first_name,u.username FROM withdrawals w "
    + "JOIN users u ON u.telegram_id=w.user_id WHERE w.id=?", [parseInt(withdraw_id, 10)]);
}

function get_withdrawal_by_payment_id(env, payment) {
  return env.db.one(
    "SELECT w.*,u.first_name,u.username FROM withdrawals w "
    + "JOIN users u ON u.telegram_id=w.user_id WHERE w.admin_note=?", [String(payment || "")]);
}

function approve_withdrawal(env, withdraw_id) {
  const [, changes] = env.db.execute(
    "UPDATE withdrawals SET status='approved',reviewed_at=? WHERE id=? AND status='pending'",
    [now_iso(), parseInt(withdraw_id, 10)]);
  return changes > 0;
}

function reject_withdrawal(env, withdraw_id) {
  const row = env.db.one("SELECT * FROM withdrawals WHERE id=?", [parseInt(withdraw_id, 10)]);
  if (!row || row.status !== "pending") return null;
  env.db.execute("UPDATE withdrawals SET status='rejected',reviewed_at=? WHERE id=?",
    [now_iso(), parseInt(withdraw_id, 10)]);
  env.db.execute("UPDATE users SET balance=balance+? WHERE telegram_id=?",
    [row.amount, parseInt(row.user_id, 10)]);
  return row;
}

function user_withdrawals(env, user_id, limit = 10) {
  return env.db.query("SELECT * FROM withdrawals WHERE user_id=? ORDER BY id DESC LIMIT ?",
    [parseInt(user_id, 10), parseInt(limit, 10)]);
}

// ==========================================================================
// স্টেট
// ==========================================================================
function get_state(env, user_id) {
  const row = env.db.one("SELECT * FROM states WHERE user_id=?", [parseInt(user_id, 10)]);
  if (!row) return null;
  let data = {};
  try { data = JSON.parse(row.data || "{}"); } catch (e) { data = {}; }
  return { action: row.action, data };
}

function set_state(env, user_id, action, data = null) {
  env.db.execute("INSERT OR REPLACE INTO states(user_id,action,data,updated_at) VALUES(?,?,?,?)",
    [parseInt(user_id, 10), action, JSON.stringify(data || {}), now_iso()]);
}

function clear_state(env, user_id) {
  env.db.execute("DELETE FROM states WHERE user_id=?", [parseInt(user_id, 10)]);
}

// ==========================================================================
// স্ট্যাটিস্টিক্স
// ==========================================================================
function activity_stats(env) {
  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const rows = env.db.query("SELECT created_at,action FROM activity_logs WHERE created_at>=?", [cutoff]);
  const today = new Date().toISOString().slice(0, 10);
  const cutoffDt = Date.now() - 7 * 24 * 3600 * 1000;
  let today_numbers = 0, today_otps = 0, week_numbers = 0, week_otps = 0;
  for (const row of rows) {
    const stamp = parse_panel_time(row.created_at);
    const is_today = String(row.created_at || "").slice(0, 10) === today;
    const in_week = stamp !== null && stamp.getTime() >= cutoffDt;
    if (row.action === "NUMBER_TAKEN") {
      today_numbers += is_today ? 1 : 0;
      week_numbers += in_week ? 1 : 0;
    } else if (row.action === "OTP_RECEIVED") {
      today_otps += is_today ? 1 : 0;
      week_otps += in_week ? 1 : 0;
    }
  }
  const totals = env.db.one(
    "SELECT COALESCE(SUM(CASE WHEN action='NUMBER_TAKEN' THEN 1 ELSE 0 END),0) AS numbers,"
    + "COALESCE(SUM(CASE WHEN action='OTP_RECEIVED' THEN 1 ELSE 0 END),0) AS otps FROM activity_logs") || {};
  return {
    today_numbers, today_otp: today_otps, week_numbers, week_otp: week_otps,
    total_numbers: parseInt(totals.numbers || 0, 10), total_otp: parseInt(totals.otps || 0, 10),
  };
}

function user_activity_stats(env, user_id) {
  const cutoffDt = Date.now() - 7 * 24 * 3600 * 1000;
  const cutoff = new Date(cutoffDt).toISOString();
  const today = today_local();
  const rows = env.db.query(
    "SELECT action,created_at FROM activity_logs WHERE user_id=? AND created_at>=?",
    [parseInt(user_id, 10), cutoff]);
  const totals = env.db.one(
    "SELECT COALESCE(SUM(CASE WHEN action='NUMBER_TAKEN' THEN 1 ELSE 0 END),0) AS numbers,"
    + "COALESCE(SUM(CASE WHEN action='OTP_RECEIVED' THEN 1 ELSE 0 END),0) AS otps "
    + "FROM activity_logs WHERE user_id=?", [parseInt(user_id, 10)]) || {};
  const result = {
    today_numbers: 0, today_otp: 0, week_numbers: 0, week_otp: 0,
    total_numbers: parseInt(totals.numbers || 0, 10), total_otp: parseInt(totals.otps || 0, 10),
  };
  for (const row of rows) {
    const stamp = parse_panel_time(row.created_at);
    const is_today = String(row.created_at || "").slice(0, 10) === today;
    const in_week = stamp !== null && stamp.getTime() >= cutoffDt;
    if (row.action === "NUMBER_TAKEN") {
      result.today_numbers += is_today ? 1 : 0;
      result.week_numbers += in_week ? 1 : 0;
    } else if (row.action === "OTP_RECEIVED") {
      result.today_otp += is_today ? 1 : 0;
      result.week_otp += in_week ? 1 : 0;
    }
  }
  return result;
}

// ==========================================================================
// স্কিমা সেটআপ
// ==========================================================================
function ensure_schema(env) {
  const db = env.db;
  if (db.ready) return;
  try {
    const row = db.one("SELECT value FROM settings WHERE key='schema_version'");
    if (row && String(row.value) === SCHEMA_VERSION) {
      db.ready = true;
      return;
    }
  } catch (e) { /* fall through */ }
  db.executescript(SCHEMA);
  // মাইগ্রেশন: OTP-friendly কলাম (sync_bal = OTP আর্নিং, রেফারেল বাদে)
  for (const col of [
    "sync_bal REAL NOT NULL DEFAULT 0",
    "sync_otp INTEGER NOT NULL DEFAULT 0",
    "sync_date TEXT NOT NULL DEFAULT ''",
    "sync_today INTEGER NOT NULL DEFAULT 0",
  ]) {
    try { db.execute("ALTER TABLE users ADD COLUMN " + col); } catch (e) { /* already exists */ }
  }
  // পুরোনো ইউজারদের sync_bal ব্যাকফিল (একবার)
  try {
    const row = db.one("SELECT value FROM settings WHERE key='sync_bal_backfilled'");
    if (!row) {
      db.execute("UPDATE users SET sync_bal=balance, sync_otp=total_otp, sync_today=today_otp, sync_date=stats_date WHERE sync_otp=0");
      db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('sync_bal_backfilled','1')");
    }
  } catch (e) { /* ignore */ }
  const defaults = [
    ["min_withdraw", String(env.min_withdraw_default)],
    ["withdraw_enabled", "1"],
    ["reward_per_number", "0"],
    ["reward_per_otp", "1"],
    ["referral_bonus", String(env.referral_bonus)],
    ["otp_bonus", "1"],
    ["maintenance_mode", "0"],
    ["force_join_enabled", "0"],
    ["join_alert_enabled", "0"],
    ["cooldown_time", "0"],
    ["numbers_per_request", "0"],
    ["admins", "[]"],
    ["force_join_channels", "[]"],
    ["allowed_services", "[]"],
    ["welcome_message", ""],
    ["otp_group_url", ""],
    ["channel_url", ""],
    ["support_username", "@TarikulEXE"],
  ];
  for (const [key, value] of defaults) {
    db.execute("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", [key, value]);
  }
  const methods = ["bKash", "Nagad", "Rocket"];
  for (let i = 0; i < methods.length; i++) {
    db.execute("INSERT OR IGNORE INTO withdraw_methods(name,enabled,sort_order) VALUES(?,1,?)", [methods[i], i]);
  }
  if (env.tenant !== "main") {
    for (const panel_id of PANEL_ORDER) {
      db.execute("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)", [`panel_${panel_id}_enabled`, "1"]);
    }
  }
  db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('schema_version',?)", [SCHEMA_VERSION]);
  db.ready = true;
}

module.exports = {
  DB, open_db, main_db, partner_db, close_partner_db, total_dirty, get_db,
  DEFAULT_SETTINGS, clear_setting_cache, get_setting, get_settings_map,
  get_settings, save_settings, edit_setting, set_setting, get_float_setting,
  min_withdraw, withdraw_enabled, reward_per_otp, referral_bonus,
  is_admin, admin_ids,
  get_user, get_user_by_key, touch_user, ensure_user, reset_daily,
  add_balance, adjust_balance, set_banned, count_users, list_users,
  broadcast_users, list_all_users, leaderboard, reset_leaderboard,
  set_referral, referral_stats, profile_extras, me_data, credit_referral_bonus,
  log_activity, recent_activity,
  record_number, active_numbers, expire_old_numbers, set_number_otp_and_reward,
  recent_otps_for_numbers, recent_otp_for_number, user_numbers,
  enabled_methods, create_withdrawal, get_withdrawal, get_withdrawal_by_payment_id,
  approve_withdrawal, reject_withdrawal, user_withdrawals,
  get_state, set_state, clear_state,
  activity_stats, user_activity_stats, ensure_schema,
};

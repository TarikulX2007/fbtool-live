"use strict";
// ==========================================================================
// 01. কনফিগারেশন — env variable দিয়ে override করা যায় (হোস্টিংয়ের জন্য)
// ==========================================================================
const path = require("path");
const fs = require("fs");

// হোস্টিংয়ে BOT_TOKEN="" রাখলে bot offline থাকে, শুধু API চলে।
// (Telegram bot ফিচার চাইলে আসল token বসান।)
const BOT_TOKEN = process.env.BOT_TOKEN !== undefined
  ? process.env.BOT_TOKEN
  : "9070743034:AAHIXuBAXiihJelkniQRShxTLcN5t3hnYxo";
// শুধু Telegram-এ notification (নাম্বার/OTP মেসেজ) পাঠানোর token।
// Update-গ্রহণ (polling/webhook) হয়না — তাই TBC-র সাথে conflict করে না।
const NOTIFY_TOKEN = process.env.NOTIFY_TOKEN !== undefined ? process.env.NOTIFY_TOKEN : "";
const ADMIN_ID = parseInt(process.env.ADMIN_ID || "8037760547", 10);
const GROUP_CHAT_ID = process.env.GROUP_CHAT_ID || "-1005629253025";
const BOT_USERNAME = process.env.BOT_USERNAME || "Demononfree_bot";

// ডিপ্লয়ের পরে পাবলিক URL এখানে বসানো হয় (অথবা --webhook কল দিলে অটো সেভ হয়)
let PUBLIC_URL = process.env.PUBLIC_URL !== undefined
  ? process.env.PUBLIC_URL.replace(/\/+$/, "")
  : "https://confidentiality-brian-ist-presents.trycloudflare.com";
const WEBHOOK_SECRET = "fbtool_webhook_2026_secret";
const POLL_SECRET = "fbtool_poll_2026_secret";
// TBC bot-এর API বাটন থেকে ইউজার register করে নিজের key নেওয়ার জন্য
const REGISTER_SECRET = process.env.REGISTER_SECRET || "fbtool_register_2026_secret";

const PORT = 10000;
let SIMULATE = false;
const REFERRAL_BONUS = 0.05;
const APK_FILE_ID = "";
const SOURCE_FILE_ID = "";

// Render-এর ফ্রি ইনস্ট্যান্সে ডিস্ক স্থায়ী নয়। তাই Telegram গ্রুপে pinned
// backup রাখা হয় এবং চালু হওয়ার সময় সেখান থেকেই ডাটাবেস ফিরিয়ে আনা হয়।
const BACKUP_ENABLED = true;
const BACKUP_INTERVAL = 180; // সেকেন্ড
const BACKUP_FILENAME = "fbtool_backup.tar.gz";

const APP_DIR = __dirname;
const DATA_DIR = path.join(APP_DIR, "data");
const DB_PATH = path.join(DATA_DIR, "fbtool.sqlite");

// পাবলিক URL বদলালে (cloudflared নতুন লিংক দিলে) শুধু public_url.txt-এ লিখলেই
// পরের বার অ্যাপ নিজে থেকে ওই URL ব্যবহার করবে। কোড এডিট করতে হবে না।
try {
  const _urlFile = path.join(APP_DIR, "public_url.txt");
  const _savedUrl = fs.readFileSync(_urlFile, "utf-8").trim();
  if (_savedUrl.startsWith("http")) {
    PUBLIC_URL = _savedUrl.replace(/\/+$/, "");
  }
} catch (e) {
  /* no saved url */
}

const TG_API = "https://api.telegram.org";

// ==========================================================================
// প্যানেল API (ArzenSms / Voltx / Stex / Mk / Yesms)
// ==========================================================================
const PANEL_ORDER = ["arzensms", "voltx", "stex", "mk", "yesms"];

const PANEL_DEFAULTS = {
  arzensms: { name: "ArzenSms", style: "arzensms", header: "X-API-Key",
    baseUrl: "https://arzensms.com/api/v1", apiKey: "zx_Mbz2xN4md_ZCiY168Jayyk-57u0Vp5lV" },
  voltx: { name: "Voltx", style: "mauth", header: "mauthapi",
    baseUrl: "https://api.2oo9.cloud/MXS47FLFX0U/tnevs/@public/api", apiKey: "M6R66FEMEK8" },
  stex: { name: "Stex", style: "mauth", header: "mauthapi",
    baseUrl: "https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api", apiKey: "M9OQP469IWU" },
  mk: { name: "Mk", style: "mk", header: "mknetwork-key",
    baseUrl: "https://v1mknetwork.com/api/v3/public", apiKey: "d905313f437aea33d08a6db3" },
  yesms: { name: "Yesms", style: "yesms", header: "authkey",
    baseUrl: "https://yesms.online/api", apiKey: "dbc5718f5c5cc8d4" },
};

const SCHEMA_VERSION = "2026-12-08-python-1";

// ==========================================================================
// SQLite ডেটাবেস স্কিমা
// ==========================================================================
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL UNIQUE,
  balance REAL NOT NULL DEFAULT 0,
  total_earned REAL NOT NULL DEFAULT 0,
  total_numbers INTEGER NOT NULL DEFAULT 0,
  total_otp INTEGER NOT NULL DEFAULT 0,
  today_numbers INTEGER NOT NULL DEFAULT 0,
  today_otp INTEGER NOT NULL DEFAULT 0,
  stats_date TEXT NOT NULL DEFAULT '',
  banned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS withdraw_methods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS numbers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  panel TEXT NOT NULL,
  range_id TEXT NOT NULL,
  number TEXT NOT NULL,
  request_id INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  otp_code TEXT,
  otp_message TEXT,
  otp_key TEXT,
  otp_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_numbers_user ON numbers(user_id);
CREATE INDEX IF NOT EXISTS idx_numbers_status ON numbers(status, created_at);
CREATE INDEX IF NOT EXISTS idx_numbers_number ON numbers(number);
CREATE INDEX IF NOT EXISTS idx_numbers_user_otp ON numbers(user_id, otp_at DESC);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  method TEXT NOT NULL,
  account_number TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  reviewed_at TEXT NOT NULL DEFAULT '',
  admin_note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status, created_at);
CREATE TABLE IF NOT EXISTS states (
  user_id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS referrals (
  referred_id INTEGER PRIMARY KEY,
  referrer_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_id);
CREATE TABLE IF NOT EXISTS referral_bonuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_id INTEGER NOT NULL,
  referred_id INTEGER NOT NULL,
  number_id INTEGER NOT NULL DEFAULT 0,
  amount REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_referral_bonus_once ON referral_bonuses(referred_id, number_id);
CREATE INDEX IF NOT EXISTS idx_referral_bonus_referrer ON referral_bonuses(referrer_id);
CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_logs_user ON activity_logs(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL UNIQUE,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  bot_token TEXT NOT NULL DEFAULT '',
  bot_username TEXT NOT NULL DEFAULT '',
  admin_id INTEGER NOT NULL DEFAULT 0,
  group_chat_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  webhook_secret TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_partners_status ON partners(status);
`;

// ==========================================================================
// Env — প্রতিটি বট (main / partner) এর রানটাইম কনটেক্সট
// ==========================================================================
function makeEnv(overrides = {}) {
  return Object.assign({
    db: null,
    bot_token: String(overrides.bot_token || BOT_TOKEN),
    notify_token: String(overrides.notify_token !== undefined ? overrides.notify_token : NOTIFY_TOKEN),
    admin_id: ADMIN_ID,
    group_chat_id: GROUP_CHAT_ID,
    tenant: "main",
    partner: null,
    public_url: PUBLIC_URL.replace(/\/+$/, ""),
    min_withdraw_default: 100,
    referral_bonus: REFERRAL_BONUS,
    simulate: SIMULATE,
    username: "",
    panels: {},
  }, overrides);
}

module.exports = {
  BOT_TOKEN, NOTIFY_TOKEN, ADMIN_ID, GROUP_CHAT_ID, BOT_USERNAME,
  PUBLIC_URL, WEBHOOK_SECRET, POLL_SECRET, REGISTER_SECRET, PORT, SIMULATE, REFERRAL_BONUS,
  APK_FILE_ID, SOURCE_FILE_ID, BACKUP_ENABLED, BACKUP_INTERVAL, BACKUP_FILENAME,
  APP_DIR, DATA_DIR, DB_PATH, TG_API, PANEL_ORDER, PANEL_DEFAULTS,
  SCHEMA_VERSION, SCHEMA, makeEnv,
};

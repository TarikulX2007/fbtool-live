"use strict";
// ==========================================================================
// 03. সাধারণ ইউটিলিটি + প্রিমিয়াম ইমোজি / HTML ফরম্যাটিং
// ==========================================================================
const crypto = require("crypto");
const {
  COUNTRY_PREFIX, CUSTOM_EMOJI, EMOJI_ID_MAP, FALLBACK_EMOJI_MAP,
  PREMIUM_TEXT_EMOJI_MAP, PREMIUM_FLAGS, EMOJI_KEYWORDS_DYNAMIC,
} = require("./data");

// ==========================================================================
// 05. এক্সসেপশন
// ==========================================================================
class PanelError extends Error {
  constructor(message, retryable = true) {
    super(message);
    this.retryable = retryable;
  }
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function log(...a) {
  const ts = new Date(Date.now()).toISOString().replace("T", " ").slice(0, 19);
  console.log(ts, ...a);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const DIGITS_RE = /\D+/g;
function digits(value) {
  return String(value ?? "").replace(DIGITS_RE, "");
}

function money(value) {
  let n = 0;
  try { n = parseFloat(value || 0); } catch (e) { n = 0; }
  if (!Number.isFinite(n)) n = 0;
  return "\u09F3" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmt2(value) {
  let n = parseFloat(value || 0);
  if (!Number.isFinite(n)) n = 0;
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function now_iso() {
  return new Date().toISOString();
}

// ঢাকার স্থানীয় তারিখ (UTC+6)
function today_local() {
  return new Date(Date.now() + 6 * 3600 * 1000).toISOString().slice(0, 10);
}

const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFE0E\uFE0F\uFEFF]/g;
const RANGE_RE = /\+?\d[0-9Xx]{2,}/;

function normalize_range(raw) {
  if (raw === null || raw === undefined) return "";
  const text = String(raw).replace(INVISIBLE_RE, "").replace(/\s+/g, "").replace(/\+/g, "");
  const m = RANGE_RE.exec(text);
  return m ? m[0].toUpperCase() : "";
}

function iso_to_flag(iso) {
  const code = String(iso || "").toUpperCase();
  if (code.length !== 2) return "\u{1F310}";
  let out = "";
  for (const ch of code) out += String.fromCodePoint(127462 + ch.charCodeAt(0) - 65);
  return out;
}

function country_for_range(range_id) {
  const clean = digits(range_id);
  for (const length of [3, 2, 1]) {
    if (clean.length >= length) {
      const item = COUNTRY_PREFIX[clean.slice(0, length)];
      if (item) {
        return { flag: iso_to_flag(item.iso), country: item.name, iso: item.iso };
      }
    }
  }
  return { flag: "\u{1F310}", country: "Global", iso: "" };
}

function range_item(range_id, country = "", flag = "", iso = "", hit = 0) {
  const rid = normalize_range(range_id);
  const auto = country_for_range(rid);
  const final_country = String(country || auto.country).trim();
  const final_flag = flag || auto.flag;
  const final_iso = iso || auto.iso;
  let hits = 0;
  try { hits = Math.max(0, parseInt(String(hit ?? 0), 10)); } catch (e) { hits = 0; }
  if (!Number.isFinite(hits)) hits = 0;
  return {
    range: rid, rid,
    label: (final_country ? `${final_flag} ${final_country} | ${rid}` : rid),
    country: final_country, flag: final_flag, iso: final_iso,
    hit: hits, hits,
  };
}

function numbers_match(left, right) {
  const a = digits(left), b = digits(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.length >= 9 && b.length >= 9 && (a.endsWith(b) || b.endsWith(a));
}

function extract_code(message) {
  if (!message) return "";
  const text = String(message);
  let m = /\b(\d{3})[- ](\d{3})\b/.exec(text);
  if (m) return m[1] + m[2];
  m = /(?:otp|code|pin|verify|verification|kode|kod)[^0-9]{0,12}(\d{3,10})/i.exec(text);
  if (m) return m[1];
  m = /\b\d{4,8}\b/.exec(text);
  return m ? m[0] : "";
}

function new_api_key() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "FB";
  for (let i = 0; i < 8; i++) out += alphabet[crypto.randomInt(0, alphabet.length)];
  return out;
}

function parse_panel_time(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    let stamp = parseFloat(text);
    if (stamp > 1e12) stamp = stamp / 1000;
    const d = new Date(stamp * 1000);
    return isNaN(d.getTime()) ? null : d;
  }
  const iso = text.replace("Z", "+00:00");
  let d = new Date(iso);
  if (!isNaN(d.getTime())) return d;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(text);
  if (!m) return null;
  let hour = parseInt(m[4], 10);
  const ampm = (m[7] || "").toUpperCase();
  if (ampm === "PM" && hour < 12) hour += 12;
  if (ampm === "AM" && hour === 12) hour = 0;
  // ঢাকা = UTC+6, তাই UTC = local - 6h
  const dt = new Date(Date.UTC(
    parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10),
    hour - 6, parseInt(m[5], 10), parseInt(m[6] || 0, 10)));
  return isNaN(dt.getTime()) ? null : dt;
}

function is_fresh(otp, order) {
  const otp_time = parse_panel_time(otp.time);
  const created = parse_panel_time(order.created_at);
  if (!otp_time || !created) return true;
  return otp_time.getTime() >= created.getTime() - 10 * 60 * 1000;
}

function payment_id() {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 15; i++) out += chars[crypto.randomInt(0, chars.length)];
  return out;
}

function mask_key(key) {
  const value = String(key || "");
  if (!value) return "\u2014";
  if (value.length <= 8) return value;
  return value.slice(0, 4) + "\u2026" + value.slice(-4);
}

function masked_name(name = "", username = "") {
  if (username) return "@" + String(username).slice(0, 3) + "***";
  return String(name || "User").slice(0, 4) + "***";
}

// ==========================================================================
// 04. প্রিমিয়াম ইমোজি ও HTML ফরম্যাটিং
// ==========================================================================
const _EMOJI_KEYS = Object.keys(CUSTOM_EMOJI).sort((a, b) => b.length - a.length);
const _EMOJI_RE = _EMOJI_KEYS.length
  ? new RegExp(_EMOJI_KEYS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g")
  : null;
const _TG_TAG_RE = /<tg-emoji[^>]*>.*?<\/tg-emoji>/gs;
const _TAG_RE = /<[^>]*>/g;

function _replaceEmoji(chunk, skip) {
  if (skip || !_EMOJI_RE) return chunk;
  return chunk.replace(_EMOJI_RE, (m) => {
    const eid = CUSTOM_EMOJI[m];
    return eid ? `<tg-emoji emoji-id="${eid}">${m}</tg-emoji>` : m;
  });
}

function premiumize(value) {
  const text = String(value ?? "");
  if (!text) return text;
  const out = [];
  let last = 0, inCode = 0, inTg = 0;
  _TAG_RE.lastIndex = 0;
  let m;
  while ((m = _TAG_RE.exec(text)) !== null) {
    out.push(_replaceEmoji(text.slice(last, m.index), inCode > 0 || inTg > 0));
    const tag = m[0];
    out.push(tag);
    const low = tag.toLowerCase();
    if (low.startsWith("<code") || low.startsWith("<pre")) inCode++;
    else if (low.startsWith("</code") || low.startsWith("</pre")) inCode = Math.max(0, inCode - 1);
    else if (low.startsWith("<tg-emoji")) inTg++;
    else if (low.startsWith("</tg-emoji")) inTg = Math.max(0, inTg - 1);
    last = m.index + tag.length;
  }
  out.push(_replaceEmoji(text.slice(last), inCode > 0 || inTg > 0));
  return out.join("");
}

const _TEXT_KEYS = Object.keys(PREMIUM_TEXT_EMOJI_MAP).sort((a, b) => b.length - a.length);
const _TEXT_RE = _TEXT_KEYS.length
  ? new RegExp(_TEXT_KEYS.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g")
  : null;

function colorize(text) {
  if (!text) return "";
  const protectedChunks = [];
  const temp = String(text).replace(_TG_TAG_RE, (m) => {
    protectedChunks.push(m);
    return `\x00${protectedChunks.length - 1}\x00`;
  });
  let out = temp;
  if (_TEXT_RE) {
    out = out.replace(_TEXT_RE, (m) => {
      const eid = PREMIUM_TEXT_EMOJI_MAP[m];
      return eid ? `<tg-emoji emoji-id="${eid}">${m}</tg-emoji>` : m;
    });
  }
  return out.replace(/\x00(\d+)\x00/g, (m, i) => protectedChunks[Number(i)] ?? "");
}

function em(key, default_char = "") {
  const eid = EMOJI_ID_MAP[key];
  const fallback = default_char || FALLBACK_EMOJI_MAP[key] || "\u2022";
  if (!eid) return fallback;
  return `<tg-emoji emoji-id="${eid}">${fallback}</tg-emoji>`;
}

function flag_emoji(flag) {
  const eid = PREMIUM_FLAGS[flag] || "5911106310585193018";
  return `<tg-emoji emoji-id="${eid}">${flag}</tg-emoji>`;
}

function tg_tag(eid, fallback) {
  return `<tg-emoji emoji-id="${eid}">${fallback}</tg-emoji>`;
}

// EMOJI_KEYWORDS_DYNAMIC প্রি-কম্পাইল
const _DYNAMIC_RULES = EMOJI_KEYWORDS_DYNAMIC.map(([pattern, key]) => {
  const source = String(pattern).replace(/\\b/g, "");
  let rx = null, fallback = null;
  try {
    rx = new RegExp(`(?<!\\w)(?:${source})(?!\\w)`, "gi");
  } catch (e) {
    try {
      rx = new RegExp(pattern, "i");
    } catch (e2) {
      rx = null;
    }
  }
  return { rx, pattern, key };
});

function auto_format(text) {
  if (!text) return "";
  let out = String(text);
  for (const rule of _DYNAMIC_RULES) {
    if (!rule.rx) continue;
    out = out.replace(rule.rx, (m) => `${em(rule.key)} ${m}`);
  }
  return colorize(out);
}

function html_payload(text) {
  const raw = String(text ?? "").slice(0, 4096);
  return [raw, premiumize(colorize(raw))];
}

module.exports = {
  log, sleep, esc, digits, money, fmt2, now_iso, today_local,
  normalize_range, iso_to_flag, country_for_range, range_item,
  numbers_match, extract_code, new_api_key, parse_panel_time, is_fresh,
  payment_id, mask_key, masked_name,
  premiumize, colorize, em, flag_emoji, tg_tag, auto_format, html_payload,
  PanelError, ApiError,
};

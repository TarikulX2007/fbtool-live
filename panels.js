"use strict";
// ==========================================================================
// 08. প্যানেল API (ArzenSms / Voltx / Stex / Mk / Yesms)
// ==========================================================================
const { PANEL_ORDER, PANEL_DEFAULTS, SIM_RANGES } = require("./config");
const {
  PanelError, log, digits, normalize_range, range_item, numbers_match,
  extract_code, parse_panel_time,
} = require("./util");
const { ARZEN_BUILTIN_LANGS, SCRIPT_LANGS, LATIN_KEYWORDS } = require("./data");

// ---------------- প্যানেল কনফিগার ----------------
function load_panels(env) {
  const panels = {};
  const rows = {};
  try {
    for (const row of env.db.query("SELECT key,value FROM settings WHERE key LIKE 'panel_%'")) {
      rows[row.key] = row.value;
    }
  } catch (e) { /* ignore */ }
  for (const panel_id of PANEL_ORDER) {
    const base = PANEL_DEFAULTS[panel_id];
    panels[panel_id] = {
      id: panel_id,
      name: base.name,
      style: base.style,
      header: base.header,
      enabled: String(rows[`panel_${panel_id}_enabled`] ?? "1") !== "0",
      baseUrl: String(rows[`panel_${panel_id}_base`] || base.baseUrl).replace(/\/+$/, ""),
      apiKey: String(rows[`panel_${panel_id}_key`] || base.apiKey),
    };
  }
  return panels;
}

function get_panel(env, panel_id) {
  return (env.panels || {})[panel_id];
}

function panel_or_throw(env, panel_id) {
  const panel = get_panel(env, panel_id);
  if (!panel) throw new PanelError(`Unknown panel: ${panel_id}`, false);
  if (panel.enabled === false) throw new PanelError(`${panel.name} panel is turned off by the admin.`, false);
  if (!panel.baseUrl || !panel.apiKey) throw new PanelError(`${panel.name} panel is not configured on the server.`, false);
  return panel;
}

function panel_name(env, panel_id) {
  const panel = get_panel(env, panel_id);
  return panel ? panel.name : panel_id;
}

async function panel_request(panel, method, pathName, body = null, timeout = 15) {
  const url = panel.baseUrl + pathName;
  const headers = {
    [panel.header]: panel.apiKey,
    "Accept": "application/json",
    "User-Agent": "FBToolNode/1.0",
  };
  let data = null;
  if (body !== null) {
    data = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let status = 0, text = "";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout * 1000);
  try {
    const resp = await fetch(url, {
      method,
      headers,
      body: data,
      signal: ctrl.signal,
    });
    status = resp.status;
    text = await resp.text();
  } catch (err) {
    throw new PanelError(`${panel.name} network error: ${err.message}`);
  } finally {
    clearTimeout(t);
  }
  if (status === 401 || status === 403) {
    throw new PanelError(`${panel.name} rejected the API key (HTTP ${status}).`, false);
  }
  if (status === 429) {
    throw new PanelError(`${panel.name} rate limit. Try again shortly.`);
  }
  if (status >= 500) {
    throw new PanelError(`${panel.name} server error (HTTP ${status}).`);
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    throw new PanelError(`${panel.name} returned invalid JSON: ${text.slice(0, 120)}`);
  }
  if (status >= 400) {
    let message = "";
    if (payload && typeof payload === "object") {
      const errObj = payload.error && typeof payload.error === "object" ? payload.error : {};
      message = errObj.message || payload.message || text.slice(0, 120);
    }
    throw new PanelError(`${panel.name} HTTP ${status}: ${message}`);
  }
  return payload;
}

function first(obj, ...keys) {
  for (const key of keys) {
    const value = obj && typeof obj === "object" ? obj[key] : null;
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text && text.toLowerCase() !== "null") return text;
  }
  return "";
}

function data_of(payload) {
  return payload && typeof payload === "object" ? payload.data : null;
}

function success_of(payload, style) {
  if (!payload || typeof payload !== "object") return false;
  if (style === "arzensms") return payload.ok === true && Boolean(payload.data);
  if (style === "yesms") return Boolean(payload.success) || (payload.data && typeof payload.data === "object");
  if (style === "slvn") return String(payload.status || "").toLowerCase() === "success" && (payload.data && typeof payload.data === "object");
  const meta = payload.meta;
  if (meta && typeof meta === "object" && meta.code !== null && meta.code !== undefined && meta.code !== 200 && meta.code !== "200") {
    return false;
  }
  return (payload.data && (typeof payload.data === "object")) || payload.success === true;
}

function allocated_number(data) {
  if (!data || typeof data !== "object") return "";
  for (const key of ["full_number", "number", "phoneNumber", "phone_number", "phone", "msisdn", "national_number"]) {
    const value = String(data[key] || "").trim();
    if (value && value.toLowerCase() !== "null") return digits(value);
  }
  return "";
}

function request_id_of(data) {
  if (!data || typeof data !== "object") return 0;
  for (const key of ["request_id", "requestId", "req_id", "id", "rentalId", "rental_id"]) {
    try {
      const n = parseInt(String(data[key] ?? ""), 10);
      if (Number.isFinite(n) && n > 0) return n;
    } catch (e) { /* continue */ }
  }
  return 0;
}

function split_country_label(value) {
  const chars = Array.from(String(value ?? "").trim());
  if (chars.length >= 2) {
    const c1 = chars[0].codePointAt(0);
    const c2 = chars[1].codePointAt(0);
    if (c1 >= 127462 && c1 <= 127487 && c2 >= 127462 && c2 <= 127487) {
      return [chars[0] + chars[1], chars.slice(2).join("").trim()];
    }
  }
  return ["", chars.join("").trim()];
}

// ---------------- রেঞ্জ ফিড ----------------
async function yesms_ranges(panel) {
  const payload = await panel_request(panel, "GET", "/console_data", null, 8);
  const table = payload && typeof payload === "object" ? payload.table : null;
  if (!Array.isArray(table)) throw new PanelError("Yesms returned no console feed.");
  const by_range = {};
  const seen = new Set();
  for (const row of table) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [raw_range, country_label, message, service, tm] = row;
    if (!String(service || "").toLowerCase().includes("facebook")) continue;
    const rid = normalize_range(raw_range);
    if (!rid) continue;
    const dedupe = `${rid}|${tm || ""}|${message || ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const [flag, country] = split_country_label(country_label);
    if (by_range[rid]) by_range[rid].hit += 1;
    else by_range[rid] = { rid, country, flag, hit: 1 };
  }
  const out = Object.values(by_range).map((r) => range_item(r.rid, r.country, r.flag, "", r.hit));
  if (!out.length) throw new PanelError("Yesms has no Facebook ranges right now.");
  return out;
}

async function mauth_ranges(panel) {
  const payload = await panel_request(panel, "GET", "/console", null, 8);
  const d = data_of(payload);
  const hits = d && typeof d === "object" ? d.hits : null;
  if (!Array.isArray(hits)) throw new PanelError(`${panel.name} returned no console feed.`);
  const by_range = {};
  const seen = new Set();
  for (const hit of hits) {
    if (!hit || typeof hit !== "object" || !String(hit.sid || "").toLowerCase().includes("facebook")) continue;
    const rid = normalize_range(hit.range);
    if (!rid) continue;
    const dedupe = `${rid}|${hit.time || ""}|${hit.message || ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (by_range[rid]) by_range[rid].hit += 1;
    else by_range[rid] = { rid, hit: 1 };
  }
  const out = Object.values(by_range).map((r) => range_item(r.rid, "", "", "", r.hit));
  if (!out.length) throw new PanelError(`${panel.name} has no Facebook ranges right now.`);
  return out;
}

async function mk_ranges(panel) {
  const payload = await panel_request(panel, "GET", "/radar?q=Facebook&limit=100&charts=true", null, 8);
  const d = data_of(payload);
  const items = d && typeof d === "object" ? d.items : null;
  if (!Array.isArray(items)) throw new PanelError("MK returned no radar feed.");
  const by_range = {};
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object" || !String(item.service || "").toLowerCase().includes("facebook")) continue;
    const rid = normalize_range(item.range);
    if (!rid) continue;
    const dedupe = `${item.id || ""}|${rid}|${item.received_at || ""}|${item.sms || ""}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const country = String(item.country || "").trim();
    if (by_range[rid]) by_range[rid].hit += 1;
    else by_range[rid] = { rid, country, hit: 1 };
  }
  const out = Object.values(by_range).map((r) => range_item(r.rid, r.country, "", "", r.hit));
  if (!out.length) throw new PanelError("MK has no Facebook ranges right now.");
  return out;
}

async function arzensms_ranges(panel) {
  const payload = await panel_request(panel, "GET", "/console?service=facebook&limit=500", null, 8);
  const d = data_of(payload);
  const hits = d && typeof d === "object" ? d.hits : null;
  if (!Array.isArray(hits)) throw new PanelError(`${panel.name} returned no console feed.`);
  cache_arzen_langs(hits);
  const by_range = {};
  for (const hit of hits) {
    if (!hit || typeof hit !== "object" || !String(hit.service || "").toLowerCase().includes("facebook")) continue;
    const rid = normalize_range(hit.range);
    if (!rid) continue;
    if (by_range[rid]) by_range[rid].hit += 1;
    else by_range[rid] = { rid, country: String(hit.country || "").trim(), hit: 1 };
  }
  const out = Object.values(by_range).map((r) => range_item(r.rid, r.country, "", "", r.hit));
  if (!out.length) throw new PanelError(`${panel.name} has no Facebook ranges right now.`);
  return out;
}

async function load_ranges(env, panel_id) {
  const panel = panel_or_throw(env, panel_id);
  const style = panel.style;
  let items;
  if (style === "yesms") items = await yesms_ranges(panel);
  else if (style === "mauth") items = await mauth_ranges(panel);
  else if (style === "mk") items = await mk_ranges(panel);
  else if (style === "arzensms") items = await arzensms_ranges(panel);
  else throw new PanelError(`Unsupported panel style: ${style}`, false);
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (item.rid && !seen.has(item.rid)) {
      seen.add(item.rid);
      out.push(item);
    }
  }
  RANGE_CACHE.set(`${env.tenant}:${panel_id}`, [Date.now(), out]);
  return out;
}

const RANGE_CACHE = new Map();
const RANGE_TTL = 30 * 1000;

async function fetch_ranges(env, panel_id, force = false) {
  if (env.simulate) return (SIM_RANGES[panel_id] || ["880X01"]).map((r) => range_item(r));
  const key = `${env.tenant}:${panel_id}`;
  const cached = RANGE_CACHE.get(key);
  if (!force && cached && Date.now() - cached[0] < RANGE_TTL) return cached[1];
  try {
    return await load_ranges(env, panel_id);
  } catch (e) {
    if (cached) return cached[1];
    throw e;
  }
}

// ---------------- OTP ভাষা সনাক্তকরণ ----------------
function otp_template(message) {
  let text = String(message || "");
  text = text.replace(/jmnxnpjfprl/gi, "#app#");
  text = text.replace(/[A-Za-z0-9+]{6,}(?=\s*$)/g, (m) =>
    (/[0-9+]/.test(m) && /[A-Za-z]/.test(m)) ? "#app#" : m);
  return text.replace(/[0-9\u2022*]+/g, "#").replace(/\s+/g, " ").trim().toLowerCase();
}

const ARZEN_LANG_CACHE = new Map();

function seed_arzen_langs() {
  for (const [tpl, lang] of ARZEN_BUILTIN_LANGS) {
    if (tpl && lang && !ARZEN_LANG_CACHE.has(tpl)) ARZEN_LANG_CACHE.set(tpl, lang);
  }
}
seed_arzen_langs();

function language_from_script(message) {
  const text = String(message || "");
  let best = "", best_n = 0;
  for (const [lang, pattern] of SCRIPT_LANGS) {
    let n = 0;
    const rx = new RegExp(pattern, "g");
    let m;
    while ((m = rx.exec(text)) !== null) n++;
    if (n > best_n) {
      best_n = n;
      best = lang;
    }
  }
  return best_n >= 3 ? best : "";
}

function language_from_keywords(message) {
  const text = String(message || "").toLowerCase();
  for (const [pattern, lang] of LATIN_KEYWORDS) {
    if (new RegExp(pattern, "i").test(text)) return lang;
  }
  return "";
}

function resolve_otp_lang(message) {
  const tpl = otp_template(message);
  return ARZEN_LANG_CACHE.get(tpl) || language_from_script(message) || language_from_keywords(message);
}

function cache_arzen_langs(hits) {
  if (!Array.isArray(hits)) return;
  for (const hit of hits) {
    if (!hit || typeof hit !== "object") continue;
    const tpl = otp_template(hit.message);
    const lang = String(hit.lang || "").trim();
    if (tpl && lang && !ARZEN_LANG_CACHE.has(tpl)) ARZEN_LANG_CACHE.set(tpl, lang);
  }
  if (ARZEN_LANG_CACHE.size > 2000) ARZEN_LANG_CACHE.clear();
}

function attach_arzen_langs(env, items) {
  for (const entry of items || []) entry.lang = resolve_otp_lang(entry.message);
  return items;
}

function walk_otp_lists(value, out = null) {
  if (out === null) out = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === "object" && !Array.isArray(item)) out.push(item);
      else walk_otp_lists(item, out);
    }
  } else if (value && typeof value === "object") {
    for (const key of ["logs", "otps", "items", "results", "statuses", "data", "messages"]) {
      if (value[key] !== null && value[key] !== undefined) walk_otp_lists(value[key], out);
    }
  }
  return out;
}

function parse_otp_objects(panel_id, objects, request_to_number = null) {
  const out = [];
  for (const item of objects) {
    const number = digits(first(item, "number", "full_number", "phoneNumber", "phone_number", "phone", "msisdn"));
    let request_id = 0;
    try {
      request_id = parseInt(String(item.request_id ?? item.requestId ?? 0), 10);
    } catch (e) { request_id = 0; }
    if (!number && request_id && request_to_number) number = request_to_number[request_id] || "";
    if (!number) continue;
    const message = first(item, "full_message", "message", "fullSms", "full_sms", "sms", "text");
    let code = first(item, "otpCode", "otp_code", "code", "otp").trim();
    if (!code) code = extract_code(message);
    if (!code) continue;
    const tm = first(item, "time", "created_at", "receivedAt", "received_at", "date", "otp_at");
    const rental = first(item, "rentalId", "rental_id");
    let otp_id = first(item, "otp_id", "id", "message_id");
    if (rental) otp_id = `slvn:${rental}:${tm}:${code}:${number}`;
    out.push({
      number, code, message: message || code,
      service: first(item, "sid", "service", "app", "app_name", "sender", "sender_id"),
      otp_id: otp_id || `${panel_id}:${number}:${code}:${tm}`,
      time: tm,
    });
  }
  return out;
}

async function fetch_otps(env, panel_id, orders) {
  if (!orders || !orders.length) return [];
  if (env.simulate) {
    const now = Math.floor(Date.now() / 1000);
    return orders.slice(0, 2).map((order) => ({
      number: order.number,
      code: String(700000 + (now + parseInt(order.id, 10)) % 99999),
      message: "Simulated OTP: use the code shown.",
      otp_id: `sim:${order.id}:${Math.floor(now / 20)}`,
      time: String(now),
    }));
  }
  const panel = panel_or_throw(env, panel_id);
  const style = panel.style;
  if (style === "yesms") {
    const objects = walk_otp_lists(await panel_request(panel, "GET", "/user_numbers", null, 8));
    const parsed = attach_arzen_langs(env, parse_otp_objects(panel_id, objects));
    return parsed.filter((entry) => orders.some((order) => numbers_match(entry.number, order.number)));
  }
  if (style === "mauth") {
    const objects = walk_otp_lists(await panel_request(panel, "GET", "/success-otp", null, 8));
    const parsed = attach_arzen_langs(env, parse_otp_objects(panel_id, objects));
    return parsed.filter((entry) => orders.some((order) => numbers_match(entry.number, order.number)));
  }
  if (style === "mk") {
    const mapping = {};
    for (const order of orders) {
      const oid = parseInt(order.request_id || 0, 10);
      if (oid > 0) mapping[oid] = order.number;
    }
    if (!Object.keys(mapping).length) return [];
    const objects = walk_otp_lists(
      await panel_request(panel, "POST", "/check/status", { request_ids: Object.keys(mapping) }, 8));
    return attach_arzen_langs(env, parse_otp_objects(panel_id, objects, mapping));
  }
  if (style === "slvn") {
    const objects = walk_otp_lists(await panel_request(panel, "GET", "/otp-monitor?limit=100&service=facebook", null, 8));
    const parsed = attach_arzen_langs(env, parse_otp_objects(panel_id, objects));
    return parsed.filter((entry) => orders.some((order) => numbers_match(entry.number, order.number)));
  }
  if (style === "arzensms") {
    const found = [];
    for (const order of orders) {
      const oid = parseInt(order.request_id || 0, 10);
      if (oid <= 0) continue;
      let payload;
      try {
        payload = await panel_request(panel, "GET", `/numbers/${oid}`, null, 8);
      } catch (e) {
        continue;
      }
      const data = data_of(payload);
      if (!data || typeof data !== "object" || String(data.status || "").toLowerCase() !== "success") continue;
      const code = String(data.otp || "").trim();
      if (!code) continue;
      const messages = Array.isArray(data.messages) ? data.messages : [];
      const last = messages.length ? messages[messages.length - 1] : {};
      found.push({
        number: digits(String(data.number || data.no_plus_number || order.number || "")),
        code,
        message: String(data.message || (last && last.message) || code),
        service: String(data.service || ""),
        range: String(data.range || order.range_id || ""),
        otp_id: `arzensms:${data.id}:${(last && typeof last === "object") ? last.id : code}`,
        time: String((last && typeof last === "object") ? (last.ts || "") : "") || String(data.completed_at || ""),
      });
    }
    return attach_arzen_langs(env, found);
  }
  throw new PanelError(`Unsupported panel style: ${style}`, false);
}

async function allocate(env, panel_id, range_id) {
  const rid = normalize_range(range_id);
  if (!rid) throw new PanelError("Invalid range.", false);
  if (env.simulate) {
    let prefix = rid.split("X")[0] || "8801";
    while (prefix.length < 12) prefix += String(Math.floor(Math.random() * 10));
    return { number: prefix, request_id: Math.floor(Math.random() * 900000) + 100000 };
  }
  const panel = panel_or_throw(env, panel_id);
  const style = panel.style;
  let payload;
  if (style === "yesms") {
    payload = await panel_request(panel, "POST", "/allocate_number", { range_id: rid });
  } else if (style === "mauth") {
    payload = await panel_request(panel, "POST", "/getnum", { rid: rid.endsWith("XXX") ? rid.slice(0, -3) : rid });
  } else if (style === "mk") {
    payload = await panel_request(panel, "POST", "/getnum/number", { range: rid });
  } else if (style === "arzensms") {
    payload = await panel_request(panel, "POST", "/numbers", { range: rid, service: "facebook" });
  } else {
    throw new PanelError(`Unsupported panel style: ${style}`, false);
  }
  if (!success_of(payload, style)) {
    let message = "";
    if (payload && typeof payload === "object") {
      message = String(payload.message || (payload.meta || {}).status || "");
    }
    throw new PanelError(message || `${panel.name} returned no number.`);
  }
  const data = data_of(payload);
  const number = allocated_number(data);
  if (!number) throw new PanelError(`${panel.name} returned no number.`);
  return { number, request_id: request_id_of(data) };
}

function public_panels(env) {
  const out = [];
  for (const panel_id of PANEL_ORDER) {
    const panel = get_panel(env, panel_id);
    out.push({
      id: panel_id,
      name: panel ? panel.name : panel_id,
      enabled: Boolean(panel && panel.enabled && panel.baseUrl && panel.apiKey),
    });
  }
  return out;
}

module.exports = {
  load_panels, get_panel, panel_or_throw, panel_name, panel_request,
  first, data_of, success_of, allocated_number, request_id_of,
  yesms_ranges, mauth_ranges, mk_ranges, arzensms_ranges,
  load_ranges, fetch_ranges,
  otp_template, resolve_otp_lang, cache_arzen_langs, attach_arzen_langs,
  walk_otp_lists, parse_otp_objects, fetch_otps, allocate, public_panels,
  split_country_label,
};

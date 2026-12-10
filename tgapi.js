"use strict";
// ==========================================================================
// 09. Telegram Bot API (raw HTTP via fetch) + কীবোর্ড বিল্ডার
// ==========================================================================
const { TG_API, WEBHOOK_SECRET } = require("./config");
const { log, sleep, html_payload } = require("./util");
const { EMOJI_ID_MAP } = require("./data");
const { set_state } = require("./db");

async function tgCall(env, method, payload = {}, attempt = 0) {
  // পার্টনার (সাব-বট) হলে অবশ্যই নিজের bot_token দিয়ে reply — notify_token মেইন বটের, ওটা ব্যবহার করা যাবে না।
  const isPartner = env && (env.tenant !== "main" || env.partner);
  const token = String((isPartner ? env.bot_token : (env.notify_token || env.bot_token)) || "").trim();
  if (!token || token.includes("PASTE_")) return null;
  const url = `${TG_API}/bot${token}/${method}`;
  let status = 0, body = "";
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    status = resp.status;
    body = await resp.text();
  } catch (err) {
    if (attempt < 2) {
      await sleep(500 * (attempt + 1));
      return tgCall(env, method, payload, attempt + 1);
    }
    log(`Telegram ${method} network error:`, err.message);
    return null;
  }
  let result;
  try { result = JSON.parse(body); } catch (e) { result = { ok: false, description: `HTTP ${status}` }; }
  if (result.ok) return result.result;
  const retry_after = Number((result.parameters || {}).retry_after || 0);
  if (status === 429 && attempt < 2 && retry_after > 0) {
    await sleep(Math.min(retry_after, 5) * 1000);
    return tgCall(env, method, payload, attempt + 1);
  }
  if (status >= 500 && attempt < 2) {
    await sleep(500 * (attempt + 1));
    return tgCall(env, method, payload, attempt + 1);
  }
  log(`Telegram ${method} failed: ${result.description || status}`);
  return null;
}

function strip_markup_extras(markup) {
  if (!markup || typeof markup !== "object") return markup;
  const out = JSON.parse(JSON.stringify(markup));
  const clean = (rows) => {
    for (const row of rows) {
      for (const btn of row) {
        if (btn && typeof btn === "object") {
          delete btn.style;
          delete btn.icon_custom_emoji_id;
        }
      }
    }
  };
  if (out.keyboard) clean(out.keyboard);
  if (out.inline_keyboard) clean(out.inline_keyboard);
  return out;
}

async function send_message(env, chat_id, text, reply_markup = null, extra = null) {
  const [raw, html] = html_payload(text);
  const payload = {
    chat_id, text: html, parse_mode: "HTML", disable_web_page_preview: true,
  };
  if (extra) Object.assign(payload, extra);
  if (reply_markup) payload.reply_markup = reply_markup;
  let result = await tgCall(env, "sendMessage", payload);
  if (!result && reply_markup) {
    payload.reply_markup = strip_markup_extras(reply_markup);
    result = await tgCall(env, "sendMessage", payload);
  }
  if (!result && html !== raw) {
    payload.text = raw;
    result = await tgCall(env, "sendMessage", payload);
  }
  return result;
}

async function send_document(env, chat_id, filename, content, caption = "", reply_markup = null) {
  const ppartner = env && (env.tenant !== "main" || env.partner);
  const token = String((ppartner ? env.bot_token : (env.notify_token || env.bot_token)) || "").trim();
  if (!token || token.includes("PASTE_")) return null;
  const [raw, html] = html_payload(caption);
  if (typeof content === "string") content = Buffer.from(content, "utf8");

  async function doSend(capText) {
    const form = new FormData();
    form.append("chat_id", String(chat_id));
    if (capText) {
      form.append("caption", capText);
      form.append("parse_mode", "HTML");
    }
    form.append("disable_web_page_preview", "true");
    if (reply_markup) form.append("reply_markup", JSON.stringify(reply_markup));
    form.append("document", new Blob([content]), filename);
    try {
      const resp = await fetch(`${TG_API}/bot${token}/sendDocument`, { method: "POST", body: form });
      return await resp.json();
    } catch (err) {
      log("sendDocument error", err.message);
      return { ok: false };
    }
  }
  let data = await doSend(html);
  if (!data.ok && html !== raw) data = await doSend(raw);
  return data.ok ? data.result : null;
}

function get_chat_member(env, chat_id, user_id) {
  return tgCall(env, "getChatMember", { chat_id, user_id });
}

async function copy_message(env, chat_id, from_chat_id, message_id, caption = "", reply_markup = null) {
  const payload = { chat_id, from_chat_id, message_id, disable_web_page_preview: true };
  const [raw, html] = html_payload(caption);
  if (caption) {
    payload.caption = html;
    payload.parse_mode = "HTML";
  }
  if (reply_markup) payload.reply_markup = reply_markup;
  let result = await tgCall(env, "copyMessage", payload);
  if (!result && caption && html !== raw) {
    payload.caption = raw;
    result = await tgCall(env, "copyMessage", payload);
  }
  return result;
}

async function edit_message_text(env, chat_id, message_id, text, reply_markup = null) {
  const [raw, html] = html_payload(text);
  const payload = { chat_id, message_id, text: html, parse_mode: "HTML", disable_web_page_preview: true };
  if (reply_markup) payload.reply_markup = reply_markup;
  let result = await tgCall(env, "editMessageText", payload);
  if (!result && reply_markup) {
    payload.reply_markup = strip_markup_extras(reply_markup);
    result = await tgCall(env, "editMessageText", payload);
  }
  if (!result && html !== raw) {
    payload.text = raw;
    result = await tgCall(env, "editMessageText", payload);
  }
  return result;
}

function answer_callback(env, callback_id, text = "", show_alert = false) {
  const payload = { callback_query_id: callback_id };
  if (text) payload.text = String(text).slice(0, 200);
  if (show_alert) payload.show_alert = true;
  return tgCall(env, "answerCallbackQuery", payload);
}

function delete_message(env, chat_id, message_id) {
  if (!chat_id || !message_id) return Promise.resolve(null);
  return tgCall(env, "deleteMessage", { chat_id, message_id });
}

function set_my_commands(env, commands) {
  return tgCall(env, "setMyCommands", { commands });
}

function get_file(env, file_id) {
  return tgCall(env, "getFile", { file_id });
}

function get_chat(env, chat_id) {
  return tgCall(env, "getChat", { chat_id });
}

function pin_chat_message(env, chat_id, message_id) {
  return tgCall(env, "pinChatMessage", { chat_id, message_id, disable_notification: true });
}

function unpin_chat_message(env, chat_id, message_id) {
  const payload = { chat_id };
  if (message_id) payload.message_id = message_id;
  return tgCall(env, "unpinChatMessage", payload);
}

async function download_telegram_file(env, file_id) {
  const info = await get_file(env, file_id);
  if (!info || !info.file_path) return null;
  const token = String(env.bot_token || "").trim();
  const url = `${TG_API}/file/bot${token}/${info.file_path}`;
  try {
    const resp = await fetch(url, { timeout: 60000 });
    return Buffer.from(await resp.arrayBuffer());
  } catch (err) {
    log("downloadTelegramFile error", err.message);
    return null;
  }
}

async function set_partner_webhook(token, url, secret) {
  try {
    const resp = await fetch(`${TG_API}/bot${token}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url, secret_token: secret, allowed_updates: ["message", "callback_query"],
      }),
    });
    const data = await resp.json();
    return Boolean(data.ok);
  } catch (e) {
    return false;
  }
}

async function get_me(env) {
  const result = await tgCall(env, "getMe", {});
  if (result) env.username = String(result.username || "");
  return result;
}

async function set_main_webhook(env, url) {
  url = String(url || "").replace(/\/+$/, "");
  if (!url) return false;
  const result = await tgCall(env, "setWebhook", {
    url: url + "/telegram/webhook",
    secret_token: WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
  });
  if (result !== null && result !== undefined) {
    log("webhook set ->", url + "/telegram/webhook");
    return true;
  }
  return false;
}

// ==========================================================================
// 11. বট UI — কীবোর্ড ও বাটন বিল্ডার
// ==========================================================================
function rp(text, icon_key = "", style = "primary") {
  const btn = { text };
  const eid = EMOJI_ID_MAP[icon_key];
  if (eid) btn.icon_custom_emoji_id = eid;
  if (style) btn.style = style;
  return btn;
}

function rkb(rows) {
  return { keyboard: rows, resize_keyboard: true };
}

function ib(text, callback_data, icon_key = "", style = "primary") {
  const btn = { text, callback_data };
  const eid = EMOJI_ID_MAP[icon_key] || icon_for(callback_data, style);
  if (eid) btn.icon_custom_emoji_id = eid;
  if (style) btn.style = style;
  return btn;
}

function lb(text, url, icon_key = "", style = "primary") {
  const btn = { text, url };
  const eid = EMOJI_ID_MAP[icon_key];
  if (eid) btn.icon_custom_emoji_id = eid;
  if (style) btn.style = style;
  return btn;
}

function ikb(rows) {
  return { inline_keyboard: rows };
}

function icon_for(data, style) {
  if (style === "danger") return EMOJI_ID_MAP.delete || EMOJI_ID_MAP.cross;
  if (style === "success") return EMOJI_ID_MAP.done || EMOJI_ID_MAP.check;
  return EMOJI_ID_MAP.link || EMOJI_ID_MAP.msg;
}

function card_btn(label, icon_id, style = "primary", extra = null) {
  const btn = { text: label, style, icon_custom_emoji_id: icon_id };
  if (extra) Object.assign(btn, extra);
  return btn;
}

function copy_btn(label, text, style = "success") {
  const btn = { text: label, copy_text: { text: String(text) } };
  const eid = EMOJI_ID_MAP.copy || icon_for(label, style);
  if (eid) btn.icon_custom_emoji_id = eid;
  if (style) btn.style = style;
  return btn;
}

function send(env, chat_id, text, markup = null) {
  return send_message(env, chat_id, text, markup);
}

function edit(env, chat_id, message_id, text, markup = null) {
  if (message_id) return edit_message_text(env, chat_id, message_id, text, markup);
  return send_message(env, chat_id, text, markup);
}

function ask(env, user_id, chat_id, action, text) {
  set_state(env, user_id, action);
  return send(env, chat_id, text, cancel_keyboard());
}

function cancel_keyboard() {
  return rkb([[rp("CANCEL", "cross")]]);
}

module.exports = {
  tgCall, strip_markup_extras, send_message, send_document, get_chat_member,
  copy_message, edit_message_text, answer_callback, delete_message,
  set_my_commands, get_file, get_chat, pin_chat_message, unpin_chat_message,
  download_telegram_file, set_partner_webhook, get_me, set_main_webhook,
  rp, rkb, ib, lb, ikb, icon_for, card_btn, copy_btn, send, edit, ask, cancel_keyboard,
};

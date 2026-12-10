"use strict";
// ==========================================================================
// 12-14. মেসেজ হ্যান্ডলার, কলব্যাক হ্যান্ডলার, ব্রডকাস্ট, OTP পোলার
// ==========================================================================
const crypto = require("crypto");
const {
  get_settings, get_user, ensure_user, is_admin, admin_ids, clear_state,
  set_state, get_state, set_referral, referral_bonus, reward_per_otp,
  create_withdrawal, get_withdrawal, get_withdrawal_by_payment_id,
  approve_withdrawal, reject_withdrawal, adjust_balance, set_banned,
  record_number, active_numbers, expire_old_numbers, set_number_otp_and_reward,
  credit_referral_bonus, list_all_users, enabled_methods, edit_setting,
  set_setting, save_settings, reset_leaderboard,
} = require("./db");
const {
  log, em, esc, money, digits, numbers_match, is_fresh,
  payment_id, auto_format, fmt2, mask_key,
} = require("./util");
const {
  send, edit, ask, ikb, ib, lb, send_document, delete_message,
  answer_callback, copy_message, set_my_commands, cancel_keyboard,
} = require("./tgapi");
const {
  main_keyboard, admin_main_keyboard, admin_system_keyboard, admin_user_keyboard,
  admin_security_keyboard, admin_notice_keyboard, MENU_BUTTONS,
  normalize_button_text, joined_channels, force_join_keyboard,
  send_support, send_api, send_profile, leaderboard_text, send_leaderboard,
  send_admin_home, send_force_join_manager, send_links_texts, send_banned_list,
  send_status_check, notify_otp, notify_referral_bonus, notify_admin_withdraw,
} = require("./botui");
const {
  get_partner, get_partner_by_owner, list_partners, request_partner,
  approve_partner, revoke_partner, save_partner_bot, save_partner_admin,
  activate_partner, pause_partner, resume_partner, delete_partner,
  set_partner_webhook,
} = require("./partners");
const { fetch_otps, panel_name, get_panel } = require("./panels");
const { PUBLIC_URL, PANEL_ORDER } = require("./config");

// --------------------------------------------------------------------------
// 12.1 ব্রডকাস্ট
// --------------------------------------------------------------------------
async function broadcast(env, admin_chat, source, button = null) {
  const users = env.db.query("SELECT telegram_id, first_name, username FROM users WHERE banned=0");
  let success = 0, failed = 0;
  const markup = button ? ikb([[lb(button.text, button.url, "link", "primary")]]) : null;
  for (const user of users) {
    let result = null;
    try {
      if (source.isText) {
        result = await send(env, user.telegram_id, auto_format(source.raw || " "), markup);
      } else {
        result = await copy_message(env, user.telegram_id, source.chatId,
          source.messageId, auto_format(source.raw || ""), markup);
      }
    } catch (e) { result = null; }
    if (result) success += 1; else failed += 1;
  }
  let text;
  if (button) {
    text = `${em("done")} <b>BUTTON BROADCAST COMPLETE!</b>\n\n`
      + `${em("done")} Succeeded: ${success}\n`
      + `${em("cross")} Failed: ${failed}`;
  } else {
    text = `${em("done")} <b>BROADCAST COMPLETE !</b>\n\n`
      + `${em("status")} <b>REPORT:</b>\n\n`
      + `<blockquote>${em("done")} Succeeded: ${success} Users</blockquote>\n`
      + `<blockquote>${em("cross")} Failed: ${failed} Users</blockquote>`;
  }
  await send(env, admin_chat, text);
}

function run_broadcast(env, admin_chat, source, button = null) {
  broadcast(env, admin_chat, source, button).catch((e) => log("broadcast error", e));
}

// --------------------------------------------------------------------------
// 12.2 /start ও মেইন মেনু
// --------------------------------------------------------------------------
async function handle_start(env, message) {
  const src = message.from || {};
  const uid = parseInt(src.id || 0, 10);
  const chat_id = parseInt((message.chat || {}).id || uid, 10);
  const username = String(src.username || "");
  const first_name = String(src.first_name || "");
  const full_name = String(src.full_name || `${src.first_name || ""} ${src.last_name || ""}`.trim());
  const existing = get_user(env, uid);
  const is_new = existing === null;
  ensure_user(env, uid, username, first_name);
  const text = String(message.text || "");
  const m = /(?:^|\s)\/start(?:@\S+)?\s+(ref_\d+)/.exec(text);
  const ref_id = m ? parseInt(m[1].replace("ref_", ""), 10) : 0;
  const settings = get_settings(env);
  if (is_new && ref_id && ref_id !== uid) {
    const referrer = get_user(env, ref_id);
    if (referrer && !parseInt(referrer.banned || 0, 10)) {
      const saved = set_referral(env, uid, ref_id);
      if (saved) {
        try {
          await send(env, ref_id,
            `${em("add")} <b>New user joined using your link!</b>\n\n`
            + `${em("profile")} <b>Name:</b> ${esc(full_name || "N/A")}\n`
            + `${em("key")} <b>ID:</b> <code>${uid}</code>\n\n`
            + `${em("money")} You will earn <b>${money(referral_bonus(env))}</b> every time they receive an OTP \u2014 lifetime.`,
            ikb([[ib("Refer & Earn", "back_to_profile", "gift_box", "success")]]));
        } catch (e) { /* ignore */ }
      }
    }
  }
  if (is_new && settings.join_alert_enabled) {
    const alert = `${em("channel")} <b>NEW USER JOINED!</b>\n`
      + "\u2501".repeat(21) + "\n\n"
      + `${em("status")} <b>User ID:</b> <code>${uid}</code>\n`
      + `${em("profile")} <b>Name:</b> ${esc(full_name || "N/A")}\n`
      + `${em("profile")} <b>Username:</b> @${esc(username || "N/A")}`;
    for (const admin_id of admin_ids(env)) {
      try { await send(env, admin_id, alert); } catch (e) { /* ignore */ }
    }
  }
  clear_state(env, uid);
  if (!(await joined_channels(env, uid))) {
    await send(env, chat_id,
      `${em("link")} <b>FORCE JOIN REQUIRED</b>\n`
      + "\u2501".repeat(21) + "\n\n"
      + "আপনার বট ব্যবহার করার আগে নিচের চ্যানেলগুলোতে জয়েন করতে হবে। জয়েন হয়ে গেলে <b>Check Joined</b> চাপুন।",
      force_join_keyboard(settings.force_join_channels || []));
    return;
  }
  await send(env, chat_id, settings.welcome_message);
  await send(env, chat_id, `${em("home")} <b>PLEASE USE THE BUTTONS BELOW :</b>`, main_keyboard(env, uid));
}

// --------------------------------------------------------------------------
// 12.3 উইথড্র
// --------------------------------------------------------------------------
async function withdraw_methods(env, chat_id, message_id, minimum) {
  const methods = enabled_methods(env);
  const rows = [];
  for (let i = 0; i < methods.length; i += 2) {
    rows.push(methods.slice(i, i + 2).map((method) =>
      ib(method.name, `with_meth_${method.name}`, "money", "success")));
  }
  rows.push([ib("\xAB Back to Profile", "back_to_profile", "back", "danger")]);
  return edit(env, chat_id, message_id,
    `${em("money")} <b>Select Withdrawal Method:</b>`, ikb(rows));
}

async function process_withdraw_amount(env, message, state) {
  const src = message.from || {};
  const uid = parseInt(src.id || 0, 10);
  const chat_id = parseInt((message.chat || {}).id || uid, 10);
  const text = String(message.text || "").trim();
  if (text.toUpperCase() === "CANCEL") {
    clear_state(env, uid);
    await send(env, chat_id, `${em("cross")} WITHDRAW CANCELLED ${em("cross")}`, main_keyboard(env, uid));
    return;
  }
  let amount = NaN;
  try { amount = parseFloat(text.replace(/[,৳]/g, "")); } catch (e) { amount = NaN; }
  const settings = get_settings(env);
  if (!Number.isFinite(amount)) {
    await send(env, chat_id, `${em("stop")} PLEASE SEND A VALID AMOUNT!`, cancel_keyboard());
    return;
  }
  if (amount < parseFloat(settings.min_withdraw)) {
    await send(env, chat_id, `${em("down")} MINIMUM WITHDRAW \u09F3${gfmt(parseFloat(settings.min_withdraw))}`, cancel_keyboard());
    return;
  }
  const user = get_user(env, uid);
  if (amount > parseFloat((user || {}).balance || 0)) {
    await send(env, chat_id, `${em("ban")} INSUFFICIENT BALANCE!`, cancel_keyboard());
    return;
  }
  const data = Object.assign({}, state.data || {});
  data.amount = amount;
  set_state(env, uid, "withdraw_number", data);
  await send(env, chat_id,
    `${em("get_number_btn")} Enter your account number (Nagad/bKash/Rocket/Binance ID):`, cancel_keyboard());
}

async function process_withdraw_number(env, message, state) {
  const src = message.from || {};
  const uid = parseInt(src.id || 0, 10);
  const chat_id = parseInt((message.chat || {}).id || uid, 10);
  const text = String(message.text || "").trim();
  if (text.toUpperCase() === "CANCEL") {
    clear_state(env, uid);
    await send(env, chat_id, `${em("cross")} WITHDRAW CANCELLED ${em("cross")}`, main_keyboard(env, uid));
    return;
  }
  const data = state.data || {};
  const method = String(data.method || "bKash");
  const amount = parseFloat(data.amount || 0);
  const account = text;
  if (!account) {
    await send(env, chat_id, `${em("stop")} PLEASE SEND A VALID ACCOUNT NUMBER!`, cancel_keyboard());
    return;
  }
  let withdraw_id;
  try {
    withdraw_id = create_withdrawal(env, uid, method, account, amount);
  } catch (err) {
    clear_state(env, uid);
    await send(env, chat_id,
      `${em("cross")} ${esc(err.message || "Could not submit withdrawal.")}`, main_keyboard(env, uid));
    return;
  }
  const pid = payment_id();
  env.db.execute("UPDATE withdrawals SET admin_note=? WHERE id=?", [pid, withdraw_id]);
  clear_state(env, uid);
  await send(env, chat_id,
    `${em("done")} <b>WITHDRAW REQUEST SUBMITTED</b>\n\n`
    + `${em("money")} <b>Amount:</b> \u09F3${gfmt(amount)}\n`
    + `${em("setting")} <b>Method:</b> ${esc(method)}\n`
    + `${em("get_number_btn")} <b>Number:</b> ${esc(account)}\n`
    + `${em("status")} <b>Request ID:</b> <code>${pid}</code>\n\n`
    + "<i>Please wait for Admin approval.</i>", main_keyboard(env, uid));
  notify_admin_withdraw(env, withdraw_id);
}

function gfmt(n) {
  if (!Number.isFinite(n)) return "0";
  return String(parseFloat(n.toPrecision(12)));
}

// --------------------------------------------------------------------------
// 12.4 অ্যাডমিন এডিট/ইনপুট
// --------------------------------------------------------------------------
async function handle_edit_mode(env, message, state) {
  const src = message.from || {};
  const uid = parseInt(src.id || 0, 10);
  const chat_id = parseInt((message.chat || {}).id || uid, 10);
  const mode = String(state.action || "").slice(5);
  const text = String(message.text || "").trim();
  const data = state.data || {};
  const settings = get_settings(env);
  const done = (msg, keyboard = null) => keyboard
    ? send(env, chat_id, msg, keyboard) : send(env, chat_id, msg);
  const bad = (msg, keyboard = null) => send(env, chat_id, `${em("cross")} ${msg}`, keyboard || cancel_keyboard());
  if (text.toUpperCase() === "CANCEL") {
    clear_state(env, uid);
    await send(env, chat_id, `${em("cross")} CANCELLED`, main_keyboard(env, uid));
    return true;
  }
  if (mode === "welcome") {
    edit_setting(env, "welcome_message", text);
    clear_state(env, uid);
    await done(`${em("done")} Welcome Message সফলভাবে আপডেট করা হয়েছে!`, admin_notice_keyboard());
  } else if (mode === "support") {
    if (!text.startsWith("@")) return bad("ভুল ইউজারনেম ফরম্যাট!", admin_notice_keyboard());
    edit_setting(env, "support_username", text);
    clear_state(env, uid);
    await done(`${em("done")} Support Username সফলভাবে আপডেট করা হয়েছে!`, admin_notice_keyboard());
  } else if (mode === "cooldown" || mode === "otp_bonus" || mode === "referral_bonus") {
    let value = NaN;
    try { value = parseFloat(text.replace(/[,৳]/g, "")); } catch (e) { value = NaN; }
    if (!Number.isFinite(value)) return bad("ভুল ইনপুট!", admin_system_keyboard());
    const key = mode === "cooldown" ? "cooldown_time" : mode === "otp_bonus" ? "otp_bonus" : "referral_bonus";
    edit_setting(env, key, value);
    if (mode === "otp_bonus") edit_setting(env, "reward_per_otp", value);
    clear_state(env, uid);
    await done(`${em("done")} ${mode} সফলভাবে ${text} সেট করা হয়েছে!`, admin_system_keyboard());
  } else if (mode === "add_admin" || mode === "remove_admin") {
    if (!/^\d+$/.test(text)) return bad("ভুল ইউজার আইডি ফরম্যাট!", admin_security_keyboard());
    const target = parseInt(text, 10);
    const allowed = (settings.admins || [])
      .map((x) => parseInt(x, 10))
      .filter((x) => String(x).match(/^\d+$/) && x !== 8037760547);
    if (mode === "add_admin" && !allowed.includes(target)) allowed.push(target);
    if (mode === "remove_admin") {
      if (target === 8037760547) return bad("আপনি মূল প্রধান অ্যাডমিন রিমুভ করতে পারবেন না!", admin_security_keyboard());
      const idx = allowed.indexOf(target);
      if (idx !== -1) allowed.splice(idx, 1);
    }
    edit_setting(env, "admins", allowed);
    clear_state(env, uid);
    await done(`${em("done")} Admin list updated successfully!`, admin_security_keyboard());
  } else if (mode === "add_balance_uid" || mode === "rem_balance_uid") {
    if (!/^\d+$/.test(text)) return bad("Invalid ID!", admin_user_keyboard());
    const target = parseInt(text, 10);
    const target_user = get_user(env, target);
    if (!target_user) {
      await send(env, chat_id, `${em("cross")} <b>User not found!</b>\n\nSend a valid Telegram User ID:`, cancel_keyboard());
      return true;
    }
    const next_action = mode === "add_balance_uid" ? "edit:add_balance_amount" : "edit:rem_balance_amount";
    set_state(env, uid, next_action, Object.assign({}, data, { target }));
    await send(env, chat_id,
      `${em("money")} <b>Type the amount to ${mode === "add_balance_uid" ? "ADD" : "REMOVE"}:</b>`, cancel_keyboard());
  } else if (mode === "add_balance_amount" || mode === "rem_balance_amount") {
    let amount = NaN;
    try { amount = parseFloat(text.replace(/[,৳]/g, "")); } catch (e) { amount = NaN; }
    if (!Number.isFinite(amount) || amount <= 0) return bad("Invalid amount! Send a positive number.", cancel_keyboard());
    const target = parseInt(data.target || 0, 10);
    const target_user = get_user(env, target);
    if (!target_user) {
      clear_state(env, uid);
      return bad("User not found!", admin_user_keyboard());
    }
    if (mode === "rem_balance_amount" && amount > parseFloat(target_user.balance || 0)) {
      return bad(`User balance is only \u09F3${fmt2(parseFloat(target_user.balance || 0))}. Send a smaller amount:`, cancel_keyboard());
    }
    adjust_balance(env, target, mode === "add_balance_amount" ? amount : -amount);
    clear_state(env, uid);
    await done(`${em("done")} \u09F3${fmt2(amount)} ${mode === "add_balance_amount" ? "added to" : "removed from"} User: <code>${target}</code>`, admin_user_keyboard());
  } else if (mode === "fj_add_channel") {
    const channels = [...(settings.force_join_channels || [])];
    const channel = text.trim();
    if (!channel.startsWith("@") && !/^-?\d+$/.test(channel)) {
      return bad("Invalid format! Channel must start with @ or be a negative ID.", admin_security_keyboard());
    }
    if (!channels.includes(channel)) channels.push(channel);
    edit_setting(env, "force_join_channels", channels);
    clear_state(env, uid);
    send_force_join_manager(env, chat_id);
  } else if (mode === "fj_del_channel") {
    const channels = [...(settings.force_join_channels || [])];
    let index = -1;
    try { index = parseInt(text, 10) - 1; } catch (e) { index = -1; }
    if (index < 0 || index >= channels.length) return bad("Invalid index number!", admin_security_keyboard());
    channels.splice(index, 1);
    edit_setting(env, "force_join_channels", channels);
    clear_state(env, uid);
    send_force_join_manager(env, chat_id);
  } else if (mode === "broadcast_btn_msg") {
    set_state(env, uid, "edit:broadcast_btn_text", {
      source: {
        isText: Boolean(message.text),
        raw: String(message.text || message.caption || ""),
        chatId: chat_id, messageId: message.message_id,
      },
    });
    await send(env, chat_id, `${em("link")} <b>Enter the Button Text:</b>`, cancel_keyboard());
  } else if (mode === "broadcast_btn_text") {
    set_state(env, uid, "edit:broadcast_btn_url", Object.assign({}, data, { buttonText: text.slice(0, 60) }));
    await send(env, chat_id, `${em("link")} <b>Enter the Button URL (https://...):</b>`, cancel_keyboard());
  } else if (mode === "broadcast_btn_url") {
    if (!/^https?:\/\//i.test(text)) return bad("Invalid URL! Must start with http:// or https://.", cancel_keyboard());
    clear_state(env, uid);
    await send(env, chat_id,
      `${em("broadcast")} <b>লিংক বাটন সহ ব্রডকাস্ট ব্যাকগ্রাউন্ডে সফলভাবে শুরু হয়েছে!</b>\n`
      + "সম্পূর্ণ শেষ হলে আপনাকে ইনবক্সে চূড়ান্ত রিপোর্ট পাঠানো হবে।");
    run_broadcast(env, chat_id,
      data.source || { isText: true, raw: "", chatId: chat_id, messageId: 0 },
      { text: String(data.buttonText || "Open"), url: text });
  } else {
    clear_state(env, uid);
    await send(env, chat_id, `${em("home")} <b>PLEASE USE THE BUTTONS BELOW :</b>`, admin_user_keyboard());
  }
  return true;
}

// --------------------------------------------------------------------------
// 12.5 পার্টনারশিপ ফ্লো
// --------------------------------------------------------------------------
function admin_contact_url(env, uid) {
  const settings = get_settings(env);
  let key = String(settings.support_username || "").trim();
  key = key.replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "").replace("@", "", 1);
  key = key.split(/[/?]/)[0].trim();
  const text = encodeURIComponent(`Hello! I want to work in bot partnership.\nMy Telegram ID: ${uid}`);
  if (key) return `https://t.me/${key}?text=${text}`;
  return env.admin_id ? `tg://user?id=${env.admin_id}` : "https://t.me/";
}

function send_partner_request_screen(env, chat_id, uid) {
  // মেইন বটের হুবহু ক্লোন — পার্টনার নিজে অনুমতি ছাড়াই নিজের সাব-বট খুলতে পারবে
  return send(env, chat_id,
    `${em("gift_box")} <b>PARTNERSHIP ACCESS</b>\n`
    + "\u2501".repeat(20) + "\n"
    + "এই বাটন থেকে আপনার নিজের বট চালু করতে পারবেন (মেইন বটের হুবহু ক্লোন)।\n\n"
    + "Tap <b>PARTNERSHIP</b> again or press the button below to open setup.",
    ikb([[ib("Open Setup", "partner_open", "gift_box", "success")]]));
}

function send_partner_control(env, chat_id, partner, message_id = 0) {
  const active = partner.status === "active";
  const text = `${em("gift_box")} <b>MY PARTNER BOT</b>\n`
    + "\u2501".repeat(20) + "\n"
    + `${active ? em("live") : em("off")} Status: <b>${active ? "ON" : "OFF"}</b>\n`
    + `${em("admin")} Bot: @${esc(partner.bot_username || "unknown")}\n`
    + `${em("profile")} Admin ID: <code>${partner.admin_id || "\u2014"}</code>\n`
    + `${em("link")} Group: <code>${esc(partner.group_chat_id || "\u2014")}</code>\n\n`
    + "Use the buttons below to turn your bot ON/OFF or delete it.";
  const markup = ikb([
    [ib(active ? "Turn OFF" : "Turn ON", active ? "partner_self_off" : "partner_self_on",
      active ? "stop" : "done", active ? "danger" : "success")],
    [ib("Delete Bot", "partner_self_delete", "delete", "danger")],
  ]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_partnership(env, chat_id, uid) {
  if (env.tenant !== "main") {
    return send(env, chat_id, `${em("cross")} Partnership is only available from the main bot.`, main_keyboard(env, uid));
  }
  let partner = get_partner_by_owner(env, uid);
  if (!partner) {
    // নতুন ইউজার: আগে request+approve, তারপর সরাসরি টোকেন ধাপে — অ্যাডমিনের অনুমতির অপেক্ষা নেই
    request_partner(env, uid, "", "");
    approve_partner(env, uid);
    partner = get_partner_by_owner(env, uid);
  }
  if (partner && partner.status === "pending") {
    approve_partner(env, uid);
    partner = get_partner_by_owner(env, uid);
  }
  if (partner && partner.status === "revoked" && !partner.bot_token) {
    approve_partner(env, uid);
    partner = get_partner_by_owner(env, uid);
  }
  if (partner.status === "approved" && !partner.bot_token) {
    set_state(env, uid, "partner_token");
    return send(env, chat_id,
      `${em("gift_box")} <b>PARTNERSHIP SETUP</b>\n`
      + "\u2501".repeat(20) + "\n"
      + "Step 1/3 \u2014 send your <b>Bot Token</b> from @BotFather.\n\n"
      + "Example: <code>123456789:AA...</code>", cancel_keyboard());
  }
  return send_partner_control(env, chat_id, partner);
}

function send_partner_manager(env, chat_id, message_id = 0) {
  const partners = list_partners(env);
  const counts = { pending: 0, approved: 0, active: 0, revoked: 0 };
  for (const p of partners) counts[p.status] = (counts[p.status] || 0) + 1;
  const lines = [];
  for (const p of partners.slice(0, 25)) {
    const state = p.status === "active" ? em("live")
      : (p.status === "paused" || p.status === "revoked") ? em("off")
        : p.status === "pending" ? em("waiting") : em("status");
    const extra = p.bot_username ? ` (@${esc(p.bot_username)})` : "";
    lines.push(`${state} <code>${p.owner_id}</code> \u2014 <b>${esc(String(p.status || "").toUpperCase())}</b>${extra}`);
  }
  const text = `${em("gift_box")} <b>PARTNER MANAGER</b>\n`
    + "\u2501".repeat(20) + "\n"
    + `${em("waiting")} Pending: <b>${counts.pending || 0}</b> | ${em("live")} Active: <b>${counts.active || 0}</b>\n`
    + `${em("done")} Approved: <b>${counts.approved || 0}</b> | ${em("off")} Revoked: <b>${counts.revoked || 0}</b>\n\n`
    + (lines.length ? lines.join("\n") : "<i>No partner requests yet.</i>");
  const markup = ikb([
    [ib("Add Partner", "partner_add", "add", "success"), ib("Remove Partner", "partner_remove", "delete", "danger")],
    [ib("Refresh", "partner_refresh", "refresh", "primary"), ib("Back", "partner_back", "back", "danger")],
  ]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_panel_config(env, chat_id, message_id = 0) {
  if (env.tenant === "main") {
    return edit(env, chat_id, message_id, `${em("cross")} Panel APIs of the main bot are fixed.`, admin_main_keyboard(env));
  }
  const rows = [], lines = [];
  for (let index = 0; index < PANEL_ORDER.length; index++) {
    const panel_id = PANEL_ORDER[index];
    const panel = get_panel(env, panel_id);
    if (!panel) continue;
    const on = panel.enabled;
    const check = on ? "\u2705" : "\u274C";
    lines.push(`${on ? em("live") : em("off")} <b>${esc(panel.name)}</b> \u2014 <b>${on ? "ON" : "OFF"}</b>`);
    rows.push([ib(`${panel.name} ${check}`, `panel_cfg_${panel_id}`,
      on ? "live" : "off", index % 2 === 0 ? "primary" : "success")]);
  }
  rows.push([ib("Back", "admin_back_to_config", "back", "danger")]);
  const text = `${em("setting")} <b>PANEL & API CONFIG</b>\n`
    + "\u2501".repeat(20) + "\n"
    + `${em("admin")} Tap a panel to change its <b>Base URL</b>, <b>API Key</b> or <b>ON/OFF</b> status.\n\n`
    + lines.join("\n");
  return edit(env, chat_id, message_id, text, ikb(rows));
}

function send_panel_detail(env, chat_id, panel_id, message_id = 0) {
  if (env.tenant === "main") return Promise.resolve(null);
  const panel = get_panel(env, panel_id);
  if (!panel) return Promise.resolve(null);
  const text = `${em("setting")} <b>${esc(panel.name.toUpperCase())} PANEL</b>\n`
    + "\u2501".repeat(20) + "\n"
    + `${panel.enabled ? em("live") : em("off")} Status: <b>${panel.enabled ? "ON" : "OFF"}</b>\n`
    + `${em("link")} Base URL: <code>${esc(panel.baseUrl || "\u2014")}</code>\n`
    + `${em("key")} API Key: <code>${esc(mask_key(panel.apiKey))}</code>\n\n`
    + `${em("admin")} Change a value using the buttons below.`;
  const markup = ikb([
    [ib(panel.enabled ? "Turn OFF" : "Turn ON", `panel_toggle_${panel_id}`,
      panel.enabled ? "stop" : "done", panel.enabled ? "danger" : "success")],
    [ib("Edit Base URL", `panel_base_${panel_id}`, "link", "primary"),
     ib("Edit API Key", `panel_key_${panel_id}`, "key", "primary")],
    [ib("Back", "panel_cfg_back", "back", "danger")],
  ]);
  return edit(env, chat_id, message_id, text, markup);
}

async function complete_partner_setup(env, uid, chat_id, group_chat_id) {
  const partner = get_partner_by_owner(env, uid);
  if (!partner || partner.status !== "approved" || !partner.bot_token) {
    clear_state(env, uid);
    return send(env, chat_id, `${em("cross")} Partner setup expired. Please open Partnership again.`, main_keyboard(env, uid));
  }
  const secret = crypto.randomBytes(16).toString("hex");
  const base = (env.public_url || PUBLIC_URL).replace(/\/+$/, "");
  const webhook_url = `${base}/telegram/partner/${partner.id}/${secret}`;
  activate_partner(env, partner.id, group_chat_id, secret);
  const hooked = await set_partner_webhook(partner.bot_token, webhook_url, secret);
  clear_state(env, uid);
  await send(env, chat_id,
    `${em("done")} <b>PARTNER BOT ACTIVATED</b>\n`
    + "\u2501".repeat(20) + "\n"
    + `Webhook: ${hooked ? "connected \u2705" : "could not connect \u274C"}\n`
    + `Bot: @${esc(partner.bot_username || "unknown")}\n\n`
    + "Your bot is now running with its own users, balances, numbers, OTPs and admin panel.\n"
    + "Use <b>ADMIN PANEL \u2192 PANEL CONFIG</b> inside your bot to change panel APIs and ON/OFF.\n"
    + "API keys from your bot work in the FB TOOL app.", main_keyboard(env, uid));
}

// --------------------------------------------------------------------------
// 13. মেসেজ হ্যান্ডলার
// --------------------------------------------------------------------------
async function handle_message(env, message) {
  const src = message.from || {};
  if (!src || src.is_bot) return;
  const chat = message.chat || {};
  const chat_type = String(chat.type || "");
  const uid = parseInt(src.id || 0, 10);
  const chat_id = parseInt(chat.id || uid, 10);
  const text = String(message.text || "").trim();
  if (chat_type !== "private") {
    log(`CHAT type=${chat_type} id=${chat_id} title=${JSON.stringify(chat.title || "")} uid=${uid} text=${JSON.stringify(text)}`);
    if (text.split("@")[0] === "/groupid") {
      await send(env, chat_id, `<b>Group ID:</b> <code>${chat_id}</code>`);
    }
    return;
  }
  const full_name = String(src.full_name || `${src.first_name || ""} ${src.last_name || ""}`.trim());
  log(`USER uid=${uid} chat=${chat_id} name=${JSON.stringify(full_name)} text=${JSON.stringify(text.slice(0, 80))}`);
  if (text.split("@")[0] === "/id") {
    await send(env, chat_id,
      `<b>Your Telegram ID:</b> <code>${uid}</code>\n`
      + `<b>Chat ID:</b> <code>${chat_id}</code>`);
    return;
  }
  if (/^\/start(?:@\w+)?(?:\s|$)/i.test(text)) {
    await handle_start(env, message);
    return;
  }
  const user = ensure_user(env, uid, String(src.username || ""), String(src.first_name || ""));
  const admin_user = is_admin(env, uid);
  if (parseInt(user.banned || 0, 10) && !admin_user) {
    const settings = get_settings(env);
    await send(env, chat_id,
      `${em("ban")} <b>YOU ARE BANNED</b> ${em("ban")}\n`
      + "\u2501".repeat(20) + "\n\n"
      + `${em("cross")} YOU HAVE BEEN BANNED FROM USING THIS BOT.\n`
      + `${em("msg")} CONTACT SUPPORT: ${esc(settings.support_username)}`, main_keyboard(env, uid));
    return;
  }
  if (!admin_user && !(await joined_channels(env, uid))) {
    const settings = get_settings(env);
    await send(env, chat_id,
      `${em("link")} <b>FORCE JOIN REQUIRED</b>\n`
      + "\u2501".repeat(21) + "\n\n"
      + "আপনার বট ব্যবহার করার আগে নিচের চ্যানেলগুলোতে জয়েন করতে হবে। জয়েন হয়ে গেলে <b>Check Joined</b> চাপুন।",
      force_join_keyboard(settings.force_join_channels || []));
    return;
  }
  const upper = normalize_button_text(text);
  if (MENU_BUTTONS.has(upper)) clear_state(env, uid);
  const state = get_state(env, uid);
  if (state && admin_user && state.action === "broadcast") {
    clear_state(env, uid);
    await send(env, chat_id,
      `${em("broadcast")} <b>ব্রডকাস্ট ব্যাকগ্রাউন্ডে সফলভাবে শুরু হয়েছে!</b>\n`
      + "সম্পূর্ণ শেষ হলে আপনাকে ইনবক্সে রিপোর্ট পাঠানো হবে।");
    run_broadcast(env, chat_id, {
      isText: Boolean(message.text),
      raw: String(message.text || message.caption || ""),
      chatId: chat_id, messageId: message.message_id,
    });
    return;
  }
  if (state && state.action === "withdraw_amount") return process_withdraw_amount(env, message, state);
  if (state && state.action === "withdraw_number") return process_withdraw_number(env, message, state);
  if (state && state.action === "partner_token") {
    if (text.toUpperCase() === "CANCEL") {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} CANCELLED`, main_keyboard(env, uid));
    }
    if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(text)) {
      return send(env, chat_id, `${em("cross")} Invalid bot token. Send the full token from @BotFather.`, cancel_keyboard());
    }
    let bot = null;
    try {
      const resp = await fetch(`https://api.telegram.org/bot${text}/getMe`);
      const data = await resp.json();
      if (data.ok) bot = data.result;
    } catch (e) { bot = null; }
    if (!bot) return send(env, chat_id, `${em("cross")} Telegram rejected this bot token. Check it and send again.`, cancel_keyboard());
    const partner = get_partner_by_owner(env, uid);
    if (!partner || partner.status !== "approved") {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} Partnership access is not active.`, main_keyboard(env, uid));
    }
    save_partner_bot(env, partner.id, text, bot.username || "");
    set_state(env, uid, "partner_admin");
    return send(env, chat_id,
      `${em("done")} Bot token saved: @${esc(bot.username || "unknown")}\n\n`
      + "Step 2/3 \u2014 send your <b>Admin Telegram ID</b> (the ID that will control this bot).", cancel_keyboard());
  }
  if (state && state.action === "partner_admin") {
    if (text.toUpperCase() === "CANCEL") {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} CANCELLED`, main_keyboard(env, uid));
    }
    if (!/^\d{5,}$/.test(text)) return send(env, chat_id, `${em("cross")} Invalid Telegram ID. Send numbers only.`, cancel_keyboard());
    const partner = get_partner_by_owner(env, uid);
    if (!partner) {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} Partnership access is not active.`, main_keyboard(env, uid));
    }
    save_partner_admin(env, partner.id, parseInt(text, 10));
    set_state(env, uid, "partner_group");
    return send(env, chat_id,
      `${em("done")} Admin ID saved.\n\n`
      + "Step 3/3 \u2014 send your <b>Group ID</b> for OTP forwarding.\n"
      + "Example: <code>-1001234567890</code>", cancel_keyboard());
  }
  if (state && state.action === "partner_group") {
    if (text.toUpperCase() === "CANCEL") {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} CANCELLED`, main_keyboard(env, uid));
    }
    if (!/^-?\d{5,}$/.test(text) && !/^@[A-Za-z0-9_]{4,}$/.test(text)) {
      return send(env, chat_id, `${em("cross")} Invalid group ID. Send like <code>-1001234567890</code>.`, cancel_keyboard());
    }
    return complete_partner_setup(env, uid, chat_id, text);
  }
  if (state && state.action === "partner_add" && admin_user && env.tenant === "main") {
    clear_state(env, uid);
    if (!/^\d+$/.test(text)) return send(env, chat_id, "Invalid Telegram ID.", admin_main_keyboard(env));
    const target = parseInt(text, 10);
    ensure_user(env, target);
    request_partner(env, target, "", "");
    approve_partner(env, target);
    try {
      await send(env, target, `${em("done")} <b>PARTNERSHIP ACCESS GRANTED</b>\n\nOpen the main bot and tap <b>PARTNERSHIP</b> to set up your bot.`);
    } catch (e) { /* ignore */ }
    return send_partner_manager(env, chat_id);
  }
  if (state && state.action === "partner_remove" && admin_user && env.tenant === "main") {
    clear_state(env, uid);
    if (!/^\d+$/.test(text)) return send(env, chat_id, "Invalid Telegram ID.", admin_main_keyboard(env));
    const target = parseInt(text, 10);
    revoke_partner(env, target);
    try {
      await send(env, target, `${em("cross")} Your partnership access has been removed by the admin.`);
    } catch (e) { /* ignore */ }
    return send_partner_manager(env, chat_id);
  }
  if (state && String(state.action).startsWith("panel_base:") && admin_user && env.tenant !== "main") {
    const panel_id = state.action.slice("panel_base:".length);
    clear_state(env, uid);
    const value = text.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(value)) return send(env, chat_id, `${em("cross")} Invalid URL. Send a full https:// URL.`, admin_main_keyboard(env));
    set_setting(env, `panel_${panel_id}_base`, value);
    if (env.panels[panel_id]) env.panels[panel_id].baseUrl = value;
    return send_panel_detail(env, chat_id, panel_id);
  }
  if (state && String(state.action).startsWith("panel_key:") && admin_user && env.tenant !== "main") {
    const panel_id = state.action.slice("panel_key:".length);
    clear_state(env, uid);
    const value = text.trim();
    if (value.length < 3) return send(env, chat_id, `${em("cross")} API key is too short.`, admin_main_keyboard(env));
    set_setting(env, `panel_${panel_id}_key`, value);
    if (env.panels[panel_id]) env.panels[panel_id].apiKey = value;
    return send_panel_detail(env, chat_id, panel_id);
  }
  if (state && state.action === "status_uid" && admin_user) {
    if (text.toUpperCase() === "CANCEL") {
      clear_state(env, uid);
      return send(env, chat_id, `${em("cross")} CANCELLED`, admin_user_keyboard());
    }
    clear_state(env, uid);
    if (!/^\d+$/.test(text)) return send(env, chat_id, `${em("cross")} INVALID ID! PLEASE SEND A NUMERIC TELEGRAM ID.`, admin_user_keyboard());
    return send_status_check(env, chat_id, parseInt(text, 10));
  }
  if (state && String(state.action).startsWith("edit:") && admin_user) {
    return handle_edit_mode(env, message, state);
  }
  if (state && state.action === "ban" && admin_user) {
    clear_state(env, uid);
    if (text.toUpperCase() === "CANCEL") return send(env, chat_id, `${em("cross")} CANCELLED`, admin_security_keyboard());
    if (!/^\d+$/.test(text)) return send(env, chat_id, "Invalid User ID.", admin_security_keyboard());
    const target = parseInt(text, 10);
    ensure_user(env, target);
    set_banned(env, target, true);
    return send(env, chat_id, `${em("done")} <b>User ${target} has been Banned!</b>`, admin_security_keyboard());
  }
  if (state && state.action === "unban" && admin_user) {
    clear_state(env, uid);
    if (text.toUpperCase() === "CANCEL") return send(env, chat_id, `${em("cross")} CANCELLED`, admin_security_keyboard());
    if (!/^\d+$/.test(text)) return send(env, chat_id, "Invalid User ID.", admin_security_keyboard());
    const target = parseInt(text, 10);
    ensure_user(env, target);
    set_banned(env, target, false);
    return send(env, chat_id, `${em("done")} <b>User ${target} has been Unbanned!</b>`, admin_security_keyboard());
  }
  if (upper === "CANCEL") {
    clear_state(env, uid);
    return send(env, chat_id, `${em("cross")} CANCELLED`, main_keyboard(env, uid));
  }
  if (upper === "LEADERBOARD") return send_leaderboard(env, chat_id, uid);
  if (upper === "PROFILE") return send_profile(env, chat_id, uid, 0, full_name, String(src.username || ""));
  if (upper === "SUPPORT") return send_support(env, chat_id);
  if (upper === "API") return send_api(env, chat_id, uid);
  if (upper === "PARTNERSHIP" && env.tenant === "main") return send_partnership(env, chat_id, uid);
  if (upper === "ADMIN PANEL" && admin_user) {
    set_state(env, uid, "admin_mode", {});
    return send_admin_home(env, chat_id);
  }
  if (!admin_user) return send(env, chat_id, `${em("home")} <b>PLEASE USE THE BUTTONS BELOW :</b>`, main_keyboard(env, uid));
  if (upper === "BACK TO MAIN") {
    clear_state(env, uid);
    return send(env, chat_id, `${em("back")} Back to main menu.`, main_keyboard(env, uid));
  }
  if (upper === "BACK TO ADMIN") {
    clear_state(env, uid);
    set_state(env, uid, "admin_mode", {});
    return send(env, chat_id, `${em("back")} Back to admin panel.`, admin_main_keyboard(env));
  }
  if (upper === "PARTNER MANAGER" && env.tenant === "main") return send_partner_manager(env, chat_id);
  if (upper === "PANEL CONFIG") return send_panel_config(env, chat_id);
  if (upper === "SYSTEM CONFIG") return send(env, chat_id, `${em("setting")} <b>System Configuration Category:</b>`, admin_system_keyboard());
  if (upper === "USER CONFIG") return send(env, chat_id, `${em("profile")} <b>User Configuration Category:</b>`, admin_user_keyboard());
  if (upper === "SECURITY & JOIN") return send(env, chat_id, `${em("ban")} <b>Security & Force Join Category:</b>`, admin_security_keyboard());
  if (upper === "NOTICE & B-CAST") return send(env, chat_id, `${em("msg")} <b>Notices & Broadcasting Category:</b>`, admin_notice_keyboard());
  if (upper === "SET COOLDOWN") {
    return ask(env, uid, chat_id, "edit:cooldown",
      `${em("waiting")} <b>SET COOLDOWN TIME</b>\n`
      + "\u2501".repeat(22) + "\n\n"
      + "নম্বর রিকোয়েস্ট/চেঞ্জিং এর কুলডাউন সেকেন্ড সংখ্যায় পাঠান (যেমন: 4.0):");
  }
  if (upper === "SET OTP BONUS") {
    return ask(env, uid, chat_id, "edit:otp_bonus",
      `${em("money")} <b>SET OTP BONUS AMOUNT</b>\n`
      + "\u2501".repeat(20) + "\n\n"
      + "প্রতিটি ওটিপি রিসিভের জন্য বোনাস এমাউন্ট টাইপ করে পাঠান:");
  }
  if (upper === "REFERRAL BONUS") {
    return ask(env, uid, chat_id, "edit:referral_bonus",
      `${em("gift_box")} <b>REFERRAL BONUS AMOUNT</b>\n`
      + "\u2501".repeat(20) + "\n\n"
      + "রেফার্ড ইউজার ওটিপি পেলে যে বোনাসটি লাইফটাইম দেওয়া হবে, সেই এমাউন্ট টাইপ করে পাঠান:");
  }
  if (upper === "MAINTENANCE") {
    const settings = get_settings(env);
    settings.maintenance_mode = !settings.maintenance_mode;
    save_settings(env, settings);
    return send(env, chat_id,
      `${em("stop")} Maintenance Mode has been ${settings.maintenance_mode ? "ENABLED " + em("live") : "DISABLED " + em("off")}!`,
      admin_system_keyboard());
  }
  if (upper === "ADD BALANCE") {
    return ask(env, uid, chat_id, "edit:add_balance_uid", `${em("add")} <b>Send the User Telegram ID to add balance:</b>`);
  }
  if (upper === "REMOVE BALANCE") {
    return ask(env, uid, chat_id, "edit:rem_balance_uid", `${em("delete")} <b>Send the User Telegram ID to remove balance:</b>`);
  }
  if (upper === "STATUS CHECK") {
    return ask(env, uid, chat_id, "status_uid",
      `<blockquote>${em("key")} <b>ENTER TELEGRAM ID</b> ${em("key")}</blockquote>\n\n`
      + `<blockquote>${em("msg")} PLEASE ENTER THE TELEGRAM ID OF THE USER YOU WANT TO SEARCH FOR :</blockquote>`);
  }
  if (upper === "ALL USER ID") {
    const users = list_all_users(env);
    if (!users.length) return send(env, chat_id, `${em("cross")} No users found.`, admin_user_keyboard());
    const content = users.map((u, i) => `${i + 1}. ${u.telegram_id}`).join("\n");
    return send_document(env, chat_id, `ALL_USERS_${users.length}.txt`, content,
      `${em("status")} <b>ALL USER LIST</b> ${em("status")}\n\n${em("profile")} Total Users: ${users.length}`,
      admin_user_keyboard());
  }
  if (upper === "USER BALANCES") {
    const users = list_all_users(env);
    if (!users.length) return send(env, chat_id, `${em("cross")} No users found.`, admin_user_keyboard());
    const total = users.reduce((s, u) => s + parseFloat(u.balance || 0), 0);
    const lines = ["USER BALANCES REPORT (BDT)", "\u2501".repeat(30), `Total Users: ${users.length}`,
      `Total System Balance: \u09F3 ${fmt2(total)}`, "\u2501".repeat(30), ""];
    users.forEach((u, i) => lines.push(`${i + 1}. ID: ${u.telegram_id} | Balance: \u09F3 ${fmt2(parseFloat(u.balance || 0))}`));
    return send_document(env, chat_id, "balance_sheet.txt", lines.join("\n"),
      `${em("status")} Total Users: ${users.length}\n${em("money")} Total System Balance: \u09F3 ${fmt2(total)}`,
      admin_user_keyboard());
  }
  if (upper === "JOIN ALERT") {
    const settings = get_settings(env);
    settings.join_alert_enabled = !settings.join_alert_enabled;
    save_settings(env, settings);
    return send(env, chat_id,
      `${em("msg")} New User Join Notification is now ${settings.join_alert_enabled ? "ENABLED " + em("live") : "DISABLED " + em("off")}!`,
      admin_security_keyboard());
  }
  if (upper === "SET FORCE JOIN") return send_force_join_manager(env, chat_id);
  if (upper === "JOIN ON/OFF") {
    const settings = get_settings(env);
    settings.force_join_enabled = !settings.force_join_enabled;
    save_settings(env, settings);
    return send(env, chat_id,
      `${em("ban")} Force Join System has been ${settings.force_join_enabled ? "ENABLED " + em("live") : "DISABLED " + em("off")}!`,
      admin_security_keyboard());
  }
  if (upper === "ADD ADMIN") {
    return ask(env, uid, chat_id, "edit:add_admin",
      `${em("add")} <b>ADD NEW ADMIN ID</b>\n`
      + "\u2501".repeat(20) + "\n\n"
      + "নতুন এডমিনের Telegram User ID টাইপ করে পাঠান:");
  }
  if (upper === "REMOVE ADMIN") {
    return ask(env, uid, chat_id, "edit:remove_admin",
      `${em("delete")} <b>REMOVE ADMIN ID</b>\n`
      + "\u2501".repeat(20) + "\n\n"
      + "যে এডমিনকে রিমুভ করতে চান তার Telegram User ID টাইপ করে পাঠান:");
  }
  if (upper === "BAN USER") {
    return ask(env, uid, chat_id, "ban",
      `${em("ban")} <b>SEND TELEGRAM ID TO BAN USER</b> ${em("ban")}\n`
      + "\u2501".repeat(20) + "\n\n"
      + "<blockquote>Please send the Telegram User ID you want to ban:</blockquote>");
  }
  if (upper === "UNBAN USER") {
    return ask(env, uid, chat_id, "unban",
      `${em("done")} <b>SEND UNBAN USER ID</b> ${em("done")}\n`
      + "\u2501".repeat(20) + "\n\n"
      + "<blockquote>Please send the Telegram User ID you want to unban:</blockquote>");
  }
  if (upper === "BAN USER LIST") return send_banned_list(env, chat_id);
  if (upper === "BROADCAST") {
    set_state(env, uid, "broadcast");
    return send(env, chat_id,
      `${em("msg")} <b>BROADCAST SYSTEM</b>\n`
      + "\u2501".repeat(24) + "\n\n"
      + "যে নোটিশটি ব্রডকাস্ট করতে চান তা টেক্সট, ফটো বা যেকোনো মিডিয়া ফরম্যাটে পাঠান। স্বয়ংক্রিয়ভাবে প্রিমিয়াম ইমোজিগুলো ফরম্যাট হয়ে যাবে。",
      cancel_keyboard());
  }
  if (upper === "B-CAST + BTN") {
    set_state(env, uid, "edit:broadcast_btn_msg");
    return send(env, chat_id,
      `${em("msg")} <b>BROADCAST WITH LINK BUTTON</b>\n`
      + "\u2501".repeat(20) + "\n\n"
      + "মেসেজের কন্টেন্টটি পাঠান (ফটো, টেক্সট বা মিডিয়া):", cancel_keyboard());
  }
  if (upper === "LINKS & TEXTS") return send_links_texts(env, chat_id);
  return send(env, chat_id, `${em("home")} <b>PLEASE USE THE BUTTONS BELOW :</b>`, main_keyboard(env, uid));
}

// --------------------------------------------------------------------------
// 13.1 কলব্যাক হ্যান্ডলার
// --------------------------------------------------------------------------
async function handle_callback(env, query) {
  const src = query.from || {};
  const uid = parseInt(src.id || 0, 10);
  const msg = query.message || {};
  const chat_id = parseInt((msg.chat || {}).id || uid, 10);
  const message_id = parseInt(msg.message_id || 0, 10);
  const data = String(query.data || "");
  answer_callback(env, query.id, "");
  const user = get_user(env, uid);
  const admin_user = is_admin(env, uid);
  if (user && parseInt(user.banned || 0, 10) && !admin_user) {
    const settings = get_settings(env);
    await edit(env, chat_id, message_id,
      `${em("ban")} <b>YOU ARE BANNED</b> ${em("ban")}\n`
      + "\u2501".repeat(20) + "\n\n"
      + `${em("cross")} YOU HAVE BEEN BANNED FROM USING THIS BOT.\n`
      + `${em("msg")} CONTACT SUPPORT: ${esc(settings.support_username)}`);
    return;
  }
  const settings = get_settings(env);
  if (settings.maintenance_mode && !admin_user && !data.startsWith("partner_self_")) {
    await send(env, chat_id, `${em("stop")} <b>SYSTEM UNDER MAINTENANCE</b>`);
    return;
  }
  if (data === "check_force_join") {
    if (await joined_channels(env, uid)) {
      try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
      await send(env, chat_id, settings.welcome_message);
      await send(env, chat_id, `${em("home")} <b>PLEASE USE THE BUTTONS BELOW :</b>`, main_keyboard(env, uid));
    } else {
      await answer_callback(env, query.id, "আপনি এখনো সব চ্যানেলে জয়েন করেননি!", true);
    }
    return;
  }
  if (data === "admin_reset_leaderboard" && admin_user) {
    reset_leaderboard(env);
    await answer_callback(env, query.id, "Leaderboard reset successfully!", true);
    await edit(env, chat_id, message_id, leaderboard_text(env));
    return;
  }
  if (data === "profile_withdraw") {
    const fresh = get_user(env, uid);
    if (parseFloat((fresh || {}).balance || 0) < parseFloat(settings.min_withdraw)) {
      await answer_callback(env, query.id, `Minimum withdrawal is \u09F3${gfmt(parseFloat(settings.min_withdraw))}!`, true);
      return;
    }
    withdraw_methods(env, chat_id, message_id, settings.min_withdraw);
    return;
  }
  if (data.startsWith("with_meth_")) {
    const method = data.slice("with_meth_".length);
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    clear_state(env, uid);
    set_state(env, uid, "withdraw_amount", { method });
    await send(env, chat_id,
      `${em("money")} <b>Withdraw Method: ${esc(method)}</b>\n\n`
      + `${em("add")} Please type and send the BDT amount you wish to withdraw:`, cancel_keyboard());
    return;
  }
  if (data === "back_to_profile") {
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    const query_name = String(src.full_name || `${src.first_name || ""} ${src.last_name || ""}`.trim());
    send_profile(env, chat_id, uid, 0, query_name, String(src.username || ""));
    return;
  }
  if (data.startsWith("adm_app_") || data.startsWith("adm_rej_") || data.startsWith("adm:wd:")) {
    if (!admin_user) return;
    let token, approve;
    if (data.startsWith("adm_app_")) {
      token = data.slice("adm_app_".length); approve = true;
    } else if (data.startsWith("adm_rej_")) {
      token = data.slice("adm_rej_".length); approve = false;
    } else {
      const parts = data.split(":");
      token = parts.length > 3 ? parts[3] : "";
      approve = parts[2] === "ok";
    }
    const lookup = token.startsWith("#") ? token.slice(1) : token;
    let row = get_withdrawal_by_payment_id(env, lookup);
    if (!row && /^\d+$/.test(lookup)) row = get_withdrawal(env, parseInt(lookup, 10));
    if (!row) return edit(env, chat_id, message_id, `${em("stop")} Request not found.`);
    const withdraw_id = parseInt(row.id, 10);
    if (approve) {
      if (!approve_withdrawal(env, withdraw_id)) {
        return edit(env, chat_id, message_id, `${em("stop")} Request <code>${esc(token)}</code> was already processed.`);
      }
      try {
        await send(env, row.user_id,
          `${em("done")} <b>WITHDRAWAL APPROVED!</b>\n`
          + "\u2501".repeat(21) + "\n\n"
          + `\u09F3 ${row.amount} has been successfully sent to your ${esc(row.method)} account: <code>${esc(row.account_number)}</code>\n`
          + "Thank you for using our service!");
      } catch (e) { /* ignore */ }
      await edit(env, chat_id, message_id, `${em("done")} Approved Request <code>${esc(token)}</code> successfully!`);
    } else {
      const rejected = reject_withdrawal(env, withdraw_id);
      if (!rejected) return edit(env, chat_id, message_id, `${em("stop")} Request <code>${esc(token)}</code> was already processed.`);
      try {
        await send(env, row.user_id,
          `${em("cross")} <b>WITHDRAWAL REQUEST REJECTED</b>\n`
          + "\u2501".repeat(21) + "\n\n"
          + `Your withdrawal request of \u09F3 ${row.amount} via ${esc(row.method)} has been rejected by Admin. Amount has been refunded to your profile balance.`);
      } catch (e) { /* ignore */ }
      await edit(env, chat_id, message_id, `${em("cross")} Rejected and Refunded Request <code>${esc(token)}</code> successfully!`);
    }
    return;
  }
  if (!admin_user && !data.startsWith("partner_self_")) return;
  if (data.startsWith("partner_approve_") || data.startsWith("partner_reject_")) {
    if (env.tenant !== "main") return;
    const approve = data.startsWith("partner_approve_");
    const target = parseInt(data.replace(/^partner_(approve|reject)_/, ""), 10);
    if (approve) {
      approve_partner(env, target);
      try {
        await send(env, target, `${em("done")} <b>PARTNERSHIP ACCESS GRANTED</b>\n\nOpen the main bot and tap <b>PARTNERSHIP</b> to set up your bot.`);
      } catch (e) { /* ignore */ }
      await edit(env, chat_id, message_id, `${em("done")} Partner request <code>${target}</code> approved.`);
    } else {
      revoke_partner(env, target);
      await edit(env, chat_id, message_id, `${em("cross")} Partner request <code>${target}</code> rejected.`);
    }
    return;
  }
  if (data === "partner_open") {
    return send_partnership(env, chat_id, uid);
  }
  if (data === "partner_self_off" || data === "partner_self_on") {
    const partner = get_partner_by_owner(env, uid);
    if (!partner) return edit(env, chat_id, message_id, `${em("cross")} Partner bot not found.`);
    if (data === "partner_self_off") {
      pause_partner(env, partner.id);
    } else {
      const resumed = resume_partner(env, partner.id);
      if (resumed && resumed.status === "active" && resumed.webhook_secret) {
        const base = (env.public_url || PUBLIC_URL).replace(/\/+$/, "");
        set_partner_webhook(resumed.bot_token,
          `${base}/telegram/partner/${resumed.id}/${resumed.webhook_secret}`,
          resumed.webhook_secret);
      }
    }
    const fresh = get_partner_by_owner(env, uid);
    return send_partner_control(env, chat_id, fresh, message_id);
  }
  if (data === "partner_self_delete") {
    const partner = get_partner_by_owner(env, uid);
    if (!partner) return edit(env, chat_id, message_id, `${em("cross")} Partner bot not found.`);
    return edit(env, chat_id, message_id,
      `${em("delete")} <b>DELETE PARTNER BOT?</b>\n`
      + "\u2501".repeat(20) + "\n"
      + "This will delete your bot configuration and all of its users, balances, numbers and OTP data. This cannot be undone.",
      ikb([[ib("Yes, Delete", "partner_self_delete_yes", "delete", "danger")],
        [ib("Cancel", "partner_self_delete_no", "back", "primary")]]));
  }
  if (data === "partner_self_delete_no") {
    const partner = get_partner_by_owner(env, uid);
    if (!partner) return edit(env, chat_id, message_id, `${em("cross")} Partner bot not found.`);
    return send_partner_control(env, chat_id, partner, message_id);
  }
  if (data === "partner_self_delete_yes") {
    const partner = get_partner_by_owner(env, uid);
    if (!partner) return edit(env, chat_id, message_id, `${em("cross")} Partner bot not found.`);
    delete_partner(env, partner.id);
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    return send(env, chat_id,
      `${em("done")} <b>PARTNER BOT DELETED</b>\n\nYou can create a new bot again from the <b>PARTNERSHIP</b> button.`,
      main_keyboard(env, uid));
  }
  if (data === "partner_add" && env.tenant === "main") {
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    set_state(env, uid, "partner_add");
    return send(env, chat_id, `${em("add")} Send the Telegram ID of the user to add as a partner:`, cancel_keyboard());
  }
  if (data === "partner_remove" && env.tenant === "main") {
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    set_state(env, uid, "partner_remove");
    return send(env, chat_id, `${em("delete")} Send the Telegram ID of the partner to remove:`, cancel_keyboard());
  }
  if (data === "partner_refresh" && env.tenant === "main") return send_partner_manager(env, chat_id, message_id);
  if (data === "partner_back" && env.tenant === "main") {
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    return send(env, chat_id, `${em("home")} <b>ADVANCED ADMIN PANEL</b>`, admin_main_keyboard(env));
  }
  if (data === "panel_cfg_back" && env.tenant !== "main") return send_panel_config(env, chat_id, message_id);
  if (data.startsWith("panel_cfg_") && env.tenant !== "main") {
    return send_panel_detail(env, chat_id, data.slice("panel_cfg_".length), message_id);
  }
  if (data.startsWith("panel_toggle_") && env.tenant !== "main") {
    const panel_id = data.slice("panel_toggle_".length);
    const panel = get_panel(env, panel_id);
    if (!panel) return;
    const nxt = panel.enabled ? "0" : "1";
    set_setting(env, `panel_${panel_id}_enabled`, nxt);
    if (env.panels[panel_id]) env.panels[panel_id].enabled = nxt === "1";
    return send_panel_detail(env, chat_id, panel_id, message_id);
  }
  if (data.startsWith("panel_base_") && env.tenant !== "main") {
    const panel_id = data.slice("panel_base_".length);
    set_state(env, uid, `panel_base:${panel_id}`);
    return send(env, chat_id, `${em("link")} Send the new <b>Base URL</b> for ${esc(panel_id.toUpperCase())} panel:`, cancel_keyboard());
  }
  if (data.startsWith("panel_key_") && env.tenant !== "main") {
    const panel_id = data.slice("panel_key_".length);
    set_state(env, uid, `panel_key:${panel_id}`);
    return send(env, chat_id, `${em("key")} Send the new <b>API Key</b> for ${esc(panel_id.toUpperCase())} panel:`, cancel_keyboard());
  }
  if (data === "admin_back_to_config") {
    clear_state(env, uid);
    send_admin_home(env, chat_id);
    return;
  }
  if (data === "edit_txt_welcome") {
    return ask(env, uid, chat_id, "edit:welcome", `${em("msg")} <b>নতুন Welcome Message-টি টাইপ করে পাঠান:</b>`);
  }
  if (data === "edit_txt_support") {
    return ask(env, uid, chat_id, "edit:support", `${em("setting")} <b>নতুন Support Username-টি পাঠান (@ সহ):</b>`);
  }
  if (data === "fj_add_start") {
    return ask(env, uid, chat_id, "edit:fj_add_channel", `${em("add")} Please send the Channel Username (e.g., <code>@MyChannel</code>) to add:`);
  }
  if (data === "fj_del_start") {
    return ask(env, uid, chat_id, "edit:fj_del_channel", `${em("delete")} Please send the number (index) of the channel you want to delete:`);
  }
  if (data === "fj_clear_all") {
    edit_setting(env, "force_join_channels", []);
    await answer_callback(env, query.id, "All Force Join channels cleared!", true);
    return send_force_join_manager(env, chat_id, message_id);
  }
  if (data === "fj_back_security") {
    try { await delete_message(env, chat_id, message_id); } catch (e) { /* ignore */ }
    return send(env, chat_id, `${em("ban")} <b>Security & Force Join Category:</b>`, admin_security_keyboard());
  }
  if (data.startsWith("full_logs_")) {
    return send_status_check(env, chat_id, parseInt(data.slice("full_logs_".length), 10), message_id, true);
  }
}

// --------------------------------------------------------------------------
// 14.1 OTP পোলার
// --------------------------------------------------------------------------
const OTP_COOLDOWN = new Map();
const POLL_INFLIGHT = new Set();
let LAST_ACTIVE = 0;
let OTP_WAKE_RESOLVE = null;
function OTP_WAKE() { return new Promise((resolve) => { OTP_WAKE_RESOLVE = resolve; }); }
function kick_poller() { if (OTP_WAKE_RESOLVE) { const r = OTP_WAKE_RESOLVE; OTP_WAKE_RESOLVE = null; r(); } }

function active_count() {
  return LAST_ACTIVE;
}

async function poll_panel(env, panel_id, group, otp_reward, referral_amount) {
  const key = `${env.tenant}:${panel_id}`;
  if (Date.now() < (OTP_COOLDOWN.get(key) || 0)) return 0;
  let found;
  try {
    found = await fetch_otps(env, panel_id, group);
    OTP_COOLDOWN.delete(key);
  } catch (err) {
    OTP_COOLDOWN.set(key, Date.now() + 20000);
    log(`Panel ${panel_id} OTP poll failed:`, err.message);
    return 0;
  }
  const panel_label = panel_name(env, panel_id);
  let delivered = 0;
  for (const otp of found) {
    const code = String(otp.code || "").trim();
    const number = String(otp.number || "").trim();
    const msg = String(otp.message || code);
    const service = String(otp.service || "").trim();
    const lang = String(otp.lang || "").trim();
    if (!code || !number) continue;
    const matches = group.filter((row) => numbers_match(row.number, number) && is_fresh(otp, row));
    for (const row of matches) {
      if (row.otp_code) continue;
      let saved;
      try {
        saved = set_number_otp_and_reward(env, row.id, code, msg, String(otp.otp_id || ""),
          row.user_id, otp_reward);
      } catch (err) {
        log("Could not save OTP", err.message);
        continue;
      }
      if (!saved) continue;
      delivered += 1;
      notify_otp(env, row.user_id, panel_label, number, code, msg, service, lang);
      if (referral_amount > 0) {
        _credit_referral_async(env, row.user_id, row.id, referral_amount);
      }
    }
  }
  return delivered;
}

function _credit_referral_async(env, user_id, number_id, amount) {
  try {
    const referral = credit_referral_bonus(env, user_id, number_id, amount);
    if (referral) notify_referral_bonus(env, referral.referrer_id, user_id, referral.amount);
  } catch (err) {
    log("Could not credit referral bonus", err.message);
  }
}

async function do_poll(env) {
  expire_old_numbers(env);
  const orders = active_numbers(env);
  const otp_reward = reward_per_otp(env);
  const refer = referral_bonus(env);
  LAST_ACTIVE = orders.length;
  if (!orders.length) return 0;
  const grouped = {};
  for (const order of orders) {
    const pid = String(order.panel || "");
    (grouped[pid] = grouped[pid] || []).push(order);
  }
  let delivered = 0;
  for (const panel_id of Object.keys(grouped)) {
    try {
      delivered += await poll_panel(env, panel_id, grouped[panel_id], otp_reward, refer);
    } catch (err) {
      log("OTP panel poll failed", err.message);
    }
  }
  return delivered;
}

async function poll_once(env) {
  if (POLL_INFLIGHT.has(env.tenant)) return 0;
  POLL_INFLIGHT.add(env.tenant);
  try {
    return await do_poll(env);
  } finally {
    POLL_INFLIGHT.delete(env.tenant);
  }
}

async function ensure_commands(env) {
  try {
    await set_my_commands(env, [{ command: "start", description: "Start the bot / open the main menu" }]);
  } catch (e) { /* ignore */ }
}

async function handle_update(env, update) {
  try {
    if (update.message) await handle_message(env, update.message);
    else if (update.callback_query) await handle_callback(env, update.callback_query);
  } catch (err) {
    log("Update failed", err.stack || err);
  }
}

module.exports = {
  broadcast, run_broadcast, handle_start, handle_message, handle_callback,
  handle_edit_mode, complete_partner_setup, send_partnership, send_partner_manager,
  send_panel_config, send_panel_detail, withdraw_methods,
  poll_panel, do_poll, poll_once, kick_poller, ensure_commands, handle_update,
  active_count, admin_contact_url,
};

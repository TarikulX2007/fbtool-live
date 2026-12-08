"use strict";
// ==========================================================================
// 11-14. বট UI — কীবোর্ড, স্ক্রিন, নোটিফিকেশন
// ==========================================================================
const {
  get_settings, get_user, ensure_user, profile_extras, referral_stats,
  recent_activity, user_activity_stats, activity_stats, count_users,
  list_users, list_all_users, leaderboard, is_admin,
  admin_ids, get_chat_member, get_withdrawal,
} = require("./db");
const {
  em, esc, money, fmt2, digits, country_for_range, masked_name,
  today_local, auto_format, tg_tag, flag_emoji, normalize_range,
  payment_id,
} = require("./util");
const {
  send, edit, ask, ikb, ib, lb, rkb, rp, copy_btn, card_btn,
  send_document,
} = require("./tgapi");
const { BOT_USERNAME } = require("./config");

// ==========================================================================
// কীবোর্ড
// ==========================================================================
function cancel_keyboard() {
  return rkb([[rp("CANCEL", "cross")]]);
}

function main_keyboard(env, user_id) {
  const rows = [
    [rp("PROFILE", "profile", "primary"), rp("LEADERBOARD", "leader_board", "primary")],
    [rp("API", "key", "primary"), rp("SUPPORT", "msg", "success")],
  ];
  if (env.tenant === "main") rows.push([rp("PARTNERSHIP", "gift_box", "primary")]);
  if (is_admin(env, user_id)) rows.push([rp("ADMIN PANEL", "admin", "danger")]);
  return rkb(rows);
}

function admin_main_keyboard(env) {
  const rows = [
    [rp("SYSTEM CONFIG", "setting", "primary"), rp("USER CONFIG", "status", "primary")],
    [rp("SECURITY & JOIN", "ban", "primary"), rp("NOTICE & B-CAST", "msg", "primary")],
  ];
  if (env.tenant !== "main") rows.push([rp("PANEL CONFIG", "setting", "primary")]);
  else rows.push([rp("PARTNER MANAGER", "gift_box", "primary")]);
  rows.push([rp("BACK TO MAIN", "back", "danger")]);
  return rkb(rows);
}

function admin_system_keyboard() {
  return rkb([
    [rp("SET COOLDOWN", "waiting", "primary"), rp("MAINTENANCE", "stop", "danger")],
    [rp("SET OTP BONUS", "money", "primary"), rp("REFERRAL BONUS", "gift_box", "primary")],
    [rp("BACK TO ADMIN", "back", "danger")],
  ]);
}

function admin_user_keyboard() {
  return rkb([
    [rp("ADD BALANCE", "add", "primary"), rp("REMOVE BALANCE", "delete", "primary")],
    [rp("STATUS CHECK", "status", "primary"), rp("ALL USER ID", "link", "primary")],
    [rp("USER BALANCES", "money", "primary"), rp("BACK TO ADMIN", "back", "danger")],
  ]);
}

function admin_security_keyboard() {
  return rkb([
    [rp("ADD ADMIN", "add", "primary"), rp("REMOVE ADMIN", "delete", "danger")],
    [rp("BAN USER", "ban", "danger"), rp("UNBAN USER", "done", "success")],
    [rp("BAN USER LIST", "status", "primary"), rp("JOIN ALERT", "msg", "primary")],
    [rp("SET FORCE JOIN", "link", "primary"), rp("JOIN ON/OFF", "stop", "primary")],
    [rp("BACK TO ADMIN", "back", "danger")],
  ]);
}

function admin_notice_keyboard() {
  return rkb([
    [rp("BROADCAST", "msg", "primary"), rp("B-CAST + BTN", "link", "primary")],
    [rp("LINKS & TEXTS", "setting", "primary"), rp("BACK TO ADMIN", "back", "danger")],
  ]);
}

const MENU_BUTTONS = new Set([
  "PROFILE", "LEADERBOARD", "SUPPORT", "ADMIN PANEL", "API", "BACK TO MAIN",
  "BACK TO ADMIN", "CANCEL", "LINKS & TEXTS", "BAN USER", "UNBAN USER",
  "BAN USER LIST", "ALL USER ID", "MAINTENANCE", "B-CAST + BTN", "SET COOLDOWN",
  "BROADCAST", "SYSTEM CONFIG", "USER CONFIG", "SECURITY & JOIN", "NOTICE & B-CAST",
  "JOIN ALERT", "ADD BALANCE", "REMOVE BALANCE", "STATUS CHECK", "USER BALANCES",
  "ADD ADMIN", "REMOVE ADMIN", "SET OTP BONUS", "REFERRAL BONUS", "SET FORCE JOIN",
  "JOIN ON/OFF", "PARTNERSHIP", "PARTNER MANAGER", "PANEL CONFIG",
]);

function normalize_button_text(text) {
  const out = String(text || "").toUpperCase().replace(/[^A-Z0-9 &+\/\-]/g, " ");
  return out.replace(/\s+/g, " ").trim();
}

function referral_link(env, user_id) {
  let username;
  if (env.partner && env.partner.bot_username) username = env.partner.bot_username;
  else username = env.username || BOT_USERNAME;
  username = String(username).replace(/@/g, "");
  if (!username) username = BOT_USERNAME;
  return `https://t.me/${username}?start=ref_${parseInt(user_id, 10)}`;
}

// ==========================================================================
// ফোর্স জয়েন
// ==========================================================================
async function joined_channels(env, user_id) {
  const settings = get_settings(env);
  if (!settings.force_join_enabled) return true;
  if (is_admin(env, user_id)) return true;
  const channels = settings.force_join_channels || [];
  if (!channels.length) return true;
  for (const channel of channels) {
    const member = await get_chat_member(env, channel, parseInt(user_id, 10));
    const status = String((member || {}).status || "left");
    if (!["member", "administrator", "creator"].includes(status)) return false;
  }
  return true;
}

function force_join_keyboard(channels) {
  const rows = [];
  for (let index = 0; index < channels.length; index++) {
    const ch = channels[index];
    rows.push([lb(`Join Channel ${index + 1}`, `https://t.me/${String(ch).replace("@", "", 1)}`, "channel", "primary")]);
  }
  rows.push([ib("Check Joined", "check_force_join", "done", "success")]);
  return ikb(rows);
}

// ==========================================================================
// স্ক্রিন
// ==========================================================================
function send_support(env, chat_id, message_id = 0) {
  const settings = get_settings(env);
  const support = String(settings.support_username || "@TarikulEXE").replace("@", "", 1);
  const text = em("msg") + " <b>SUPPORT & HELP CENTER</b> " + em("waiting") + "\n\n"
    + `Support I'd: <code>@${esc(support)}</code>\n`
    + `CLICK THE BUTTON BELOW TO CONTACT SUPPORT ${em("msg")}`;
  const markup = ikb([[lb("SUPPORT", `https://t.me/${support}`, "msg", "primary")]]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_api(env, chat_id, user_id, message_id = 0) {
  const user = ensure_user(env, user_id);
  const text = em("key") + " <b>YOUR API KEY</b> " + em("key") + "\n"
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n"
    + `<code>${esc(user.api_key)}</code>\n\n`
    + `${em("msg")} Open the app \u2192 Panel \u2192 paste this key.\n`
    + `${em("link")} Panels: ArzenSms, Voltx, Stex, Mk, Yesms.`;
  const markup = ikb([[copy_btn("Copy API Key", user.api_key)]]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_profile(env, chat_id, user_id, message_id = 0, first_name = "", username = "") {
  const user = ensure_user(env, user_id, username, first_name);
  const settings = get_settings(env);
  const extras = profile_extras(env, user_id);
  const otp_reward = extras.otpReward;
  const today_otp_earnings = parseFloat(user.today_otp || 0) * otp_reward;
  const total_otp_earnings = parseFloat(user.total_otp || 0) * otp_reward;
  const joined = String(user.created_at || "").replace("T", " ").slice(0, 19);
  const text = em("profile") + " <b>My Profile</b>\n\n"
    + `${em("status")} <b>User ID:</b> <code>${parseInt(user_id, 10)}</code>\n`
    + `${em("profile")} <b>Name:</b> ${esc(user.first_name || first_name || "N/A")}\n`
    + `${em("waiting")} <b>Joined:</b> ${esc(joined)}\n\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("money")} <b>Total Balance:</b> \u09F3 ${fmt2(parseFloat(user.balance || 0))}\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n"
    + `${em("live")} <b>OTP Earnings</b>\n`
    + `<blockquote>${em("up")} Today's OTP Earnings: \u09F3 ${fmt2(today_otp_earnings)}\n`
    + `${em("1st")} Total OTP Earned: \u09F3 ${fmt2(total_otp_earnings)}</blockquote>\n\n`
    + `${em("gift_box")} <b>Commission Earnings</b>\n`
    + `<blockquote>${em("up")} Today's Commission: \u09F3 ${fmt2(extras.commissionToday)}\n`
    + `${em("1st")} Overall Commission: \u09F3 ${fmt2(extras.commissionTotal)}</blockquote>\n\n`
    + `${em("profile")} <b>Total Referred:</b> <code>${extras.referralCount}</code>\n`
    + `${em("link")} <b>Referral Link:</b>\n<code>${esc(referral_link(env, user_id))}</code>\n\n`
    + `${em("link")} <i>Minimum withdrawal: \u09F3${gfmt(parseFloat(settings.min_withdraw))}</i>`;
  const markup = ikb([[ib("Withdraw", "profile_withdraw", "money", "success")]]);
  return edit(env, chat_id, message_id, text, markup);
}

// Python f"{x:g}" — ছোট ফ্লোট প্রিন্ট
function gfmt(n) {
  if (!Number.isFinite(n)) return "0";
  return String(parseFloat(n.toPrecision(12)));
}

function leaderboard_text(env) {
  const rows = leaderboard(env, 10);
  const emoji = em("leader_board");
  let text = `${emoji} <b>TOP 10 LEADERBOARD</b> ${emoji}\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n";
  if (!rows.length) return text + "<i>No activity yet! Be the first on the leaderboard!</i>";
  const medals = [em("1st"), em("2st"), em("3rd"), "4.", "5.", "6.", "7.", "8.", "9.", "10."];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const medal = index < medals.length ? medals[index] : em("profile");
    text += `${medal} <b>${esc(masked_name(row.first_name, row.username))}</b> \u2014 ${parseInt(row.total_otp || 0, 10)} OTPs\n`;
  }
  return text + "\n\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501";
}

function send_leaderboard(env, chat_id, user_id, message_id = 0) {
  const markup = is_admin(env, user_id)
    ? ikb([[ib("Reset Leaderboard", "admin_reset_leaderboard", "delete", "danger")]]) : null;
  return edit(env, chat_id, message_id, leaderboard_text(env), markup);
}

function send_admin_home(env, chat_id, message_id = 0) {
  const users = count_users(env);
  const banned = list_users(env, 0, 10000).filter((u) => parseInt(u.banned || 0, 10)).length;
  const stats = activity_stats(env);
  const text = "\u232C\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u232C\n"
    + `       ${em("admin")} <b>ADVANCED ADMIN PANEL</b> ${em("admin")}       \n`
    + "\u232C\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u232C\n\n"
    + `${em("profile")} <b>Registered Users:</b> <code>${users}</code>\n`
    + `${em("ban")} <b>Banned Users:</b> <code>${banned}</code>\n`
    + `${em("status")} <b>Global Activity Stats:</b>\n`
    + `<blockquote>\u2022 Today: <code>${stats.today_numbers}</code> Numbers | <code>${stats.today_otp}</code> OTPs ${em("live")}\n`
    + `\u2022 7 Days: <code>${stats.week_numbers}</code> Numbers | <code>${stats.week_otp}</code> OTPs ${em("up")}\n`
    + `\u2022 Lifetime: <code>${stats.total_numbers}</code> Numbers | <code>${stats.total_otp}</code> OTPs ${em("1st")}</blockquote>\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501";
  return edit(env, chat_id, message_id, text, admin_main_keyboard(env));
}

function send_force_join_manager(env, chat_id, message_id = 0) {
  const settings = get_settings(env);
  const channels = settings.force_join_channels || [];
  let text = em("link") + " <b>FORCE JOIN CHANNELS MANAGER</b>\n"
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n";
  if (!channels.length) text += "<i>No channels set yet.</i>";
  else {
    for (let i = 0; i < channels.length; i++) text += `<b>${i + 1}.</b> <code>${esc(channels[i])}</code>\n`;
  }
  const markup = ikb([
    [ib("Add Channel", "fj_add_start", "add", "primary")],
    [ib("Delete Channel", "fj_del_start", "delete", "danger")],
    [ib("Clear All", "fj_clear_all", "stop", "danger")],
    [ib("Back", "fj_back_security", "back", "danger")],
  ]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_links_texts(env, chat_id, message_id = 0) {
  const text = em("setting") + " <b>LINKS & TEXTS SYSTEM</b>\n"
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n"
    + "\u09A8\u09BF\u099A\u09C7\u09B0 \u09AC\u09BE\u099F\u09A8\u0997\u09C1\u09B2\u09CB \u09A5\u09C7\u0995\u09C7 \u09B8\u09BF\u09B2\u09C7\u0995\u09CD\u099F \u0995\u09B0\u09C1\u09A8 \u0986\u09AA\u09A8\u09BF \u0995\u09CB\u09A8 \u09B2\u09C7\u0996\u09BE \u09AC\u09BE \u09B2\u09BF\u0999\u09CD\u0995 \u09AA\u09B0\u09BF\u09AC\u09B0\u09CD\u09A4\u09A8 \u0995\u09B0\u09A4\u09C7 \u099A\u09BE\u09A8:";
  const markup = ikb([
    [ib("Edit Welcome Msg", "edit_txt_welcome", "msg", "primary")],
    [ib("Edit Support Username", "edit_txt_support", "setting", "primary")],
    [ib("Back", "admin_back_to_config", "back", "danger")],
  ]);
  return edit(env, chat_id, message_id, text, markup);
}

function send_banned_list(env, chat_id, message_id = 0) {
  const banned = list_users(env, 0, 10000).filter((u) => parseInt(u.banned || 0, 10));
  if (!banned.length) return edit(env, chat_id, message_id, `${em("cross")} <b>No banned users found.</b>`);
  let text = `${em("ban")} <b>BANNED USERS LIST</b>:\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n";
  for (let i = 0; i < banned.length; i++) text += `${i + 1}. <code>${banned[i].telegram_id}</code>\n`;
  return edit(env, chat_id, message_id, text);
}

function send_status_check(env, chat_id, target_id, message_id = 0, full = false) {
  const user = get_user(env, target_id);
  if (!user) return edit(env, chat_id, message_id, `${em("cross")} User not found.`);
  const stats = user_activity_stats(env, target_id);
  const referral = referral_stats(env, target_id);
  const referred_by = env.db.one("SELECT referrer_id FROM referrals WHERE referred_id=?", [parseInt(target_id, 10)]);
  const recent = recent_activity(env, target_id, 10);
  if (full) {
    let text = `${em("status")} <b>ALL DATA</b> \u2014 <code>${parseInt(target_id, 10)}</code>\n`
      + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n";
    for (const row of recent) {
      text += `<code>${esc(String(row.created_at || "").slice(0, 19))}</code> \xB7 ${esc(row.action)} \xB7 ${esc(row.details || "-")}\n`;
    }
    if (!recent.length) text += "<i>No activity recorded.</i>";
    return edit(env, chat_id, message_id, text);
  }
  const d = new Date(Date.now() + 6 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  const text = `${em("profile")} <b>STATUS CHECK</b> ${em("status")}\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n"
    + `${em("key")} <b>User ID:</b> <code>${parseInt(target_id, 10)}</code>\n`
    + `${em("profile")} <b>Username:</b> @${esc(user.username || "N/A")}\n`
    + `${em("status")} <b>Total Referred:</b> <code>${referral.count}</code>\n`
    + `${em("link")} <b>Referred By:</b> <code>${referred_by ? referred_by.referrer_id : "None"}</code>\n\n`
    + `${em("live")} <b>TODAY (${dd}/${mm}/${yyyy})</b>\n`
    + `${em("get_number_btn")} NUMBERS TAKEN : ${stats.today_numbers}\n`
    + `${em("copy")} OTPS RECEIVED : ${stats.today_otp} ${em("live")}\n\n`
    + `${em("up")} <b>LAST 7 DAYS</b>\n`
    + `${em("get_number_btn")} NUMBERS TAKEN : ${stats.week_numbers}\n`
    + `${em("copy")} OTPS RECEIVED : ${stats.week_otp} ${em("up")}\n\n`
    + `${em("link")} <b>ALL TIME RECORD</b>\n`
    + `${em("get_number_btn")} TOTAL NUMBERS : ${stats.total_numbers}\n`
    + `${em("copy")} TOTAL OTPS : ${stats.total_otp} ${em("1st")}\n\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("setting")} <b>Bot | LIVE REAL-TIME DATA</b>`;
  const markup = ikb([[ib("CHECK ALL DATA", `full_logs_${parseInt(target_id, 10)}`, "channel", "primary")]]);
  return edit(env, chat_id, message_id, text, markup);
}

// ==========================================================================
// নোটিফিকেশন
// ==========================================================================
function notify_number(env, user_id, panel, range_id, number) {
  return send(env, user_id,
    `${em("get_number_btn")} <b>New Number Received</b>\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("link")} Panel: <b>${esc(panel)}</b>\n`
    + `${em("custom_range")} Range: <code>${esc(range_id)}</code>\n`
    + `${em("profile")} Number: <code>${esc(number)}</code>\n\n`
    + `${em("waiting")} The OTP will arrive here automatically.`,
    ikb([[copy_btn("Copy Number", number)]]));
}

function app_name_from_message(message, service = "") {
  const raw = String(message || "").trim();
  const text = `${service || ""} ${raw}`.toLowerCase();
  const facebook_apps = {
    h29qfsn4sr: "Facebook Lite",
    laznxcarlw: "Facebook Official",
    jmnxnpjfprl: "Messenger",
  };
  let m = /is your Facebook code\s*([A-Za-z0-9+]{6,})/i.exec(raw);
  if (m) {
    const key = m[1].toLowerCase().replace(/\+/g, "");
    return facebook_apps[key] || "Facebook Official";
  }
  if (/^facebook\s*:/i.test(raw)) return "Chrome";
  const apps = [
    [/facebook\s*lite|fb\s*lite/, "Facebook Lite"],
    [/(facebook|fb).*\blite\b|\blite\b.*(facebook|fb)/, "Facebook Lite"],
    [/messenger\s*lite/, "Messenger Lite"],
    [/whatsapp\s*business/, "WhatsApp Business"],
    [/instagram\s*lite/, "Instagram Lite"],
    [/tiktok\s*lite/, "TikTok Lite"],
    [/\blite\b/, "Lite"],
    [/messenger/, "Messenger"],
    [/whatsapp/, "WhatsApp"],
    [/facebook|m\.facebook|\bfb-/, "Facebook"],
    [/instagram/, "Instagram"],
    [/threads/, "Threads"],
    [/tiktok/, "TikTok"],
    [/paypal/, "PayPal"],
    [/telegram/, "Telegram"],
    [/\bgoogle\b|g-\d{3}/, "Google"],
    [/twitter|\bx app\b|verification code for x\b/, "X (Twitter)"],
    [/microsoft|outlook/, "Microsoft"],
    [/amazon/, "Amazon"],
    [/netflix/, "Netflix"],
    [/discord/, "Discord"],
    [/snapchat/, "Snapchat"],
    [/uber/, "Uber"],
    [/linkedin/, "LinkedIn"],
    [/yahoo/, "Yahoo"],
    [/apple|icloud/, "Apple"],
  ];
  for (const [pattern, name] of apps) {
    if (pattern.test(text)) return name;
  }
  return "SMS";
}

function notify_otp(env, user_id, panel, number, code, message, service = "", lang = "") {
  const language = String(lang || "").trim();
  send(env, user_id,
    `${em("otp_success")} <b>New OTP Received</b>\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("link")} Panel: <b>${esc(panel)}</b>\n`
    + `${em("profile")} Number: <code>${esc(number)}</code>\n`
    + `${em("key")} OTP: <code>${esc(code)}</code>\n\n`
    + `${em("msg")} ${esc(message || code)}`,
    ikb([[copy_btn("Copy OTP", code), copy_btn("Copy Number", number)]]));

  const d = digits(number);
  const country = country_for_range(d);
  const app_name = app_name_from_message(message, service);
  const range_id = d.length >= 5 ? `${d.slice(0, 5)}XXX` : d;
  const masked = d.length >= 9 ? `+${d.slice(0, 5)}${"X".repeat(Math.max(0, d.length - 8))}${d.slice(-3)}` : `+${d}`;
  const lang_line = language ? `\u{1F310} LANGUAGE : <b>${esc(language.toUpperCase())}</b>\n` : "";
  const ico_mirror = "\u{1FAA9}", ico_sat = "\u{1F6F0}\uFE0F", ico_phone = "\u260E\uFE0F", ico_pc = "\u{1F5A5}\uFE0F", ico_bolt = "\u26A1";
  const card = tg_tag("5375407018418904583", ico_mirror) + " <b>FB TOOL \xB7 OTP</b>\n"
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${flag_emoji(country.flag)} COUNTRY : <b>${esc(country.country.toUpperCase())}</b>\n`
    + `${tg_tag("5321304062715517873", ico_sat)} RANGE: ${esc(range_id)}\n`
    + `${tg_tag("5465169893580086142", ico_phone)} NUMBER: ${esc(masked)}\n`
    + `\u{1F4F1} APP : <b>${esc(app_name)}</b>\n`
    + lang_line
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n\n"
    + `${tg_tag("5282843764451195532", ico_pc)} SOURCE : <b>${esc(String(panel || "PANEL").toUpperCase())}</b> ${tg_tag("5431449001532594346", ico_bolt)}`;
  const group_markup = ikb([
    [card_btn("Copy", "5204024191082318452", "success", { copy_text: { text: String(code) } }),
     card_btn("Support", "5352564041581614665", "primary", { url: "https://t.me/TarikulEXE" })],
  ]);
  if (env.group_chat_id) send(env, String(env.group_chat_id), card, group_markup);
}

function notify_referral_bonus(env, referrer_id, referred_id, amount) {
  const friend = get_user(env, referred_id);
  return send(env, referrer_id,
    `${em("gift_box")} <b>LIFETIME REFERRAL BONUS!</b>\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("profile")} ${esc((friend || {}).first_name || "Your friend")} received an OTP.\n`
    + `${em("money")} <b>+${money(amount)}</b> added to your balance.\n`
    + `${em("live")} You keep earning this for every OTP they receive.`);
}

function notify_admin_withdraw(env, withdraw_id) {
  const row = get_withdrawal(env, withdraw_id);
  if (!row) return;
  let request_id = String(row.admin_note || "");
  if (!request_id) {
    request_id = payment_id();
    env.db.execute("UPDATE withdrawals SET admin_note=? WHERE id=?", [request_id, parseInt(withdraw_id, 10)]);
  }
  const text = `${em("money")} <b>NEW WITHDRAWAL REQUEST</b>\n`
    + "\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\n"
    + `${em("profile")} <b>User ID:</b> <code>${row.user_id}</code>\n`
    + `${em("money")} <b>Amount:</b> \u09F3${row.amount}\n`
    + `${em("link")} <b>Method:</b> ${esc(row.method)}\n`
    + `${em("get_number_btn")} <b>Number:</b> <code>${esc(row.account_number)}</code>\n`
    + `${em("status")} <b>Request ID:</b> <code>${esc(request_id)}</code>`;
  const markup = ikb([[ib("Reject", `adm_rej_${request_id}`, "delete", "danger"),
    ib("Approve", `adm_app_${request_id}`, "done", "success")]]);
  for (const admin_id of admin_ids(env)) {
    send(env, admin_id, text, markup);
  }
}

module.exports = {
  main_keyboard, admin_main_keyboard, admin_system_keyboard, admin_user_keyboard,
  admin_security_keyboard, admin_notice_keyboard, MENU_BUTTONS,
  normalize_button_text, referral_link, joined_channels, force_join_keyboard,
  send_support, send_api, send_profile, leaderboard_text, send_leaderboard,
  send_admin_home, send_force_join_manager, send_links_texts, send_banned_list,
  send_status_check, notify_number, app_name_from_message, notify_otp,
  notify_referral_bonus, notify_admin_withdraw,
};

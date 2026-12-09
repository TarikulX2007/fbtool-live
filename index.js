"use strict";
// ==========================================================================
// 18. CLI ও এন্ট্রি পয়েন্ট
// ==========================================================================
const fs = require("fs");
const path = require("path");
const {
  BOT_TOKEN, NOTIFY_TOKEN, ADMIN_ID, GROUP_CHAT_ID, PUBLIC_URL, PORT, DATA_DIR, makeEnv,
  BACKUP_ENABLED,
} = require("./config");
const { log } = require("./util");
const { main_db, ensure_schema } = require("./db");
const { load_panels } = require("./panels");
const { get_me, set_main_webhook } = require("./tgapi");
const { handle_update, poll_once, ensure_commands } = require("./handlers");
const {
  makeServer, restore_backup, backup_loop, poll_loop, keepalive_loop,
  setMainEnv, backup_once,
} = require("./server");
const {
  GH, configured: ghConfigured, restoreGithubDb, githubBackupLoop, saveGithubNow,
} = require("./ghbackup");

async function main() {
  const args = process.argv.slice(2);
  const useSimulate = args.includes("--simulate");

  if (args[0] === "--webhook") {
    const url = args[1] || "";
    if (!url) {
      console.log("usage: node index.js --webhook https://your-public-url");
      return;
    }
    const env = makeEnv({ db: main_db(), tenant: "main", public_url: url, simulate: useSimulate });
    ensure_schema(env);
    env.panels = load_panels(env);
    try {
      fs.writeFileSync(path.join(__dirname, "public_url.txt"), url.replace(/\/+$/, "") + "\n");
    } catch (e) { /* ignore */ }
    await get_me(env);
    if (await set_main_webhook(env, url)) {
      console.log("Webhook set:", url.replace(/\/+$/, "") + "/telegram/webhook");
    } else {
      console.log("Webhook set failed — check BOT_TOKEN / URL");
    }
    return;
  }

  if (args[0] === "--poll") {
    const env = makeEnv({ db: main_db(), tenant: "main", simulate: useSimulate });
    ensure_schema(env);
    env.panels = load_panels(env);
    const delivered = await poll_once(env);
    console.log("delivered:", delivered);
    return;
  }

  // ---------------- run_server ----------------
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // ব্যাকআপ/রিস্টোরের জন্য NOTIFY_TOKEN ব্যবহার (BOT_TOKEN খালি থাকলেও ডেটা স্থায়ী হয়)
  const backupTok = NOTIFY_TOKEN || BOT_TOKEN;
  if (backupTok && !backupTok.includes("PASTE_")) await restore_backup(backupTok, GROUP_CHAT_ID);
  // GitHub snapshot সবচেয়ে authoritative — Telegram fallback-এর পরে রিস্টোর করি
  await restoreGithubDb();

  const db = main_db();
  const env = makeEnv({ db, tenant: "main", public_url: PUBLIC_URL, simulate: useSimulate });
  ensure_schema(env);
  env.panels = load_panels(env);
  setMainEnv(env);

  if (BOT_TOKEN && !BOT_TOKEN.includes("PASTE_")) {
    const me = await get_me(env);
    if (me) log("bot:", me.username, me.id);
    await ensure_commands(env);
    if (PUBLIC_URL) await set_main_webhook(env, PUBLIC_URL);
  } else {
    log("BOT_TOKEN is not set — API will run, bot will stay offline");
  }

  // telebot (npm) — পোলিং দিয়ে update গ্রহণ। PUBLIC_URL সেট থাকলে webhook
  // আমাদের HTTP সার্ভার (/telegram/webhook) হ্যান্ডেল করে।
  const useWebhook = Boolean(PUBLIC_URL);
  if (BOT_TOKEN && !BOT_TOKEN.includes("PASTE_") && !useWebhook) {
    const TeleBot = require("telebot");
    const bot = new TeleBot({
      token: BOT_TOKEN,
      polling: { interval: 1000, timeout: 0, limit: 100 },
      allowedUpdates: ["message", "callback_query"],
    });
    bot.on("text", (msg) => { handle_update(env, { message: msg }); });
    bot.on("callbackQuery", (msg) => { handle_update(env, { callback_query: msg }); });
    bot.start();
    env.bot = bot;
    log("telebot polling started");
  }

  const server = makeServer(env);
  server.listen(PORT, "0.0.0.0", () => log(`listening on 0.0.0.0:${PORT}`));

  // ব্যাকগ্রাউন্ড লুপ
  poll_loop();
  if (BACKUP_ENABLED && backupTok && !backupTok.includes("PASTE_")) backup_loop(env);
  if (ghConfigured()) {
    githubBackupLoop(env);
    log(`[gh] persistence enabled: ${GH.owner}/${GH.repo}@${GH.branch}:${GH.filePath}`);
  }
  if (PUBLIC_URL) keepalive_loop(PUBLIC_URL);

  let shutting = false;
  const shutdown = async () => {
    if (shutting) return;
    shutting = true;
    log("shutting down");
    try { await saveGithubNow(env); } catch (e) { /* ignore */ }
    try { await backup_once(env, true); } catch (e) { /* ignore */ }
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("FATAL", err.stack || err);
  process.exit(1);
});

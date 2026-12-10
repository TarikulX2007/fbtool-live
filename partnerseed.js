"use strict";
// ==========================================================================
// পার্টনার সাব-বট ক্লোন সিড
// পার্টনার DB খোলার সময় মেইন বটের API/Panel সেটিংস একবার কপি হয় —
// এরপর পার্টনার নিজের PANEL CONFIG -> ON/OFF / Edit API দিয়ে বদলাতে পারে।
// ==========================================================================
const KEYS = [
  "min_withdraw", "withdraw_enabled", "reward_per_number", "reward_per_otp",
  "referral_bonus", "otp_bonus", "cooldown_time", "numbers_per_request",
  "force_join_enabled", "force_join_channels", "join_alert_enabled",
  "support_username", "welcome_message", "channel_url", "otp_group_url",
  "maintenance_mode", "allowed_services",
];
const PANELS = ["arzensms", "voltx", "stex", "mk", "yesms"];

function seed_partner_settings(main_env, penv) {
  if (!main_env || !penv || main_env === penv || !main_env.db || !penv.db) return false;
  try {
    if (penv.db.scalar("SELECT COUNT(*) FROM settings WHERE key='cloned_from_main'", [], 0)) return false;
  } catch (e) { return false; }

  let rows = [];
  try { rows = main_env.db.query("SELECT key,value FROM settings"); } catch (e) { rows = []; }
  const allowed = new Set(KEYS);
  for (const panel_id of PANELS) {
    allowed.add(`panel_${panel_id}_enabled`);
    allowed.add(`panel_${panel_id}_base`);
    allowed.add(`panel_${panel_id}_key`);
  }
  for (const row of rows) {
    if (!allowed.has(row.key)) continue;
    try {
      penv.db.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [row.key, row.value]);
    } catch (e) { /* ignore */ }
  }
  // মেইন বটে যেসব প্যানেল চালু আছে — সেগুলোই পার্টনারের ডিফল্ট
  for (const panel_id of PANELS) {
    try {
      const enabled = main_env.db.scalar("SELECT value FROM settings WHERE key=?", [`panel_${panel_id}_enabled`], "1");
      penv.db.execute("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [`panel_${panel_id}_enabled`, String(enabled === null || enabled === undefined ? "1" : enabled)]);
    } catch (e) { /* ignore */ }
  }
  try {
    penv.db.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('cloned_from_main','1')");
  } catch (e) { /* ignore */ }
  return true;
}

module.exports = { seed_partner_settings };

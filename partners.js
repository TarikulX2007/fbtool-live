"use strict";
// ==========================================================================
// 10. পার্টনার (সাব-বট)
// ==========================================================================
const { makeEnv } = require("./config");
const { now_iso } = require("./util");
const {
  partner_db, close_partner_db, ensure_schema,
} = require("./db");
const { load_panels } = require("./panels");
const { set_partner_webhook } = require("./tgapi");
const { seed_partner_settings } = require("./partnerseed");

function safe_tenant(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function get_partner(env, partner_id) {
  return env.db.one("SELECT * FROM partners WHERE id=?", [String(partner_id)]);
}

function get_partner_by_owner(env, owner_id) {
  return env.db.one("SELECT * FROM partners WHERE owner_id=?", [parseInt(owner_id, 10)]);
}

function list_partners(env) {
  return env.db.query("SELECT * FROM partners ORDER BY created_at DESC LIMIT 200");
}

function list_active_partners(env) {
  return env.db.query("SELECT * FROM partners WHERE status='active' ORDER BY created_at DESC");
}

function request_partner(env, owner_id, username, first_name) {
  const pid = `p${Math.abs(parseInt(owner_id || 0, 10))}`;
  const now = now_iso();
  env.db.execute(
    "INSERT INTO partners(id,owner_id,username,first_name,status,created_at,updated_at) "
    + "VALUES(?,?,?,?,'pending',?,?) ON CONFLICT(owner_id) DO UPDATE SET "
    + "username=excluded.username, first_name=excluded.first_name, "
    + "status=CASE WHEN partners.status='active' THEN 'active' ELSE 'pending' END, "
    + "updated_at=excluded.updated_at",
    [pid, parseInt(owner_id, 10), username || "", first_name || "", now, now]);
  return get_partner_by_owner(env, owner_id);
}

function approve_partner(env, owner_id) {
  env.db.execute("UPDATE partners SET status='approved', updated_at=? WHERE owner_id=? AND status!='active'",
    [now_iso(), parseInt(owner_id, 10)]);
  return get_partner_by_owner(env, owner_id);
}

function revoke_partner(env, owner_id) {
  env.db.execute("UPDATE partners SET status='revoked', updated_at=? WHERE owner_id=?",
    [now_iso(), parseInt(owner_id, 10)]);
  return get_partner_by_owner(env, owner_id);
}

function save_partner_bot(env, partner_id, token, bot_username) {
  env.db.execute("UPDATE partners SET bot_token=?, bot_username=?, updated_at=? WHERE id=?",
    [token, bot_username || "", now_iso(), String(partner_id)]);
  return get_partner(env, partner_id);
}

function save_partner_admin(env, partner_id, admin_id) {
  env.db.execute("UPDATE partners SET admin_id=?, updated_at=? WHERE id=?",
    [parseInt(admin_id, 10), now_iso(), String(partner_id)]);
  return get_partner(env, partner_id);
}

function activate_partner(env, partner_id, group_chat_id, secret) {
  env.db.execute("UPDATE partners SET group_chat_id=?, webhook_secret=?, status='active', updated_at=? WHERE id=?",
    [String(group_chat_id), secret, now_iso(), String(partner_id)]);
  return get_partner(env, partner_id);
}

function pause_partner(env, partner_id) {
  env.db.execute("UPDATE partners SET status='paused', updated_at=? WHERE id=?",
    [now_iso(), String(partner_id)]);
  return get_partner(env, partner_id);
}

function resume_partner(env, partner_id) {
  const partner = get_partner(env, partner_id);
  if (!partner) return null;
  const ready = Boolean(partner.bot_token && partner.admin_id && partner.group_chat_id);
  env.db.execute("UPDATE partners SET status=?, updated_at=? WHERE id=?",
    [ready ? "active" : "approved", now_iso(), String(partner_id)]);
  return get_partner(env, partner_id);
}

function delete_partner(env, partner_id) {
  close_partner_db(partner_id);
  env.db.execute("UPDATE partners SET bot_token='', bot_username='', admin_id=0, group_chat_id='', "
    + "webhook_secret='', status='approved', updated_at=? WHERE id=?", [now_iso(), String(partner_id)]);
}

function partner_env(env, partner) {
  const pid = safe_tenant(partner.id);
  const db = partner_db(pid);
  const penv = makeEnv({
    db,
    bot_token: partner.bot_token,
    admin_id: partner.admin_id,
    group_chat_id: partner.group_chat_id,
    tenant: pid,
    partner,
    public_url: env.public_url,
  });
  penv.username = String(partner.bot_username || "");
  // সাব-বটের সব মেসেজ অবশ্যই নিজের টোকেনে যাবে (notify_token = মেইন বট)
  penv.notify_token = String(partner.bot_token || "");
  ensure_schema(penv);
  // মেইন বটের হুবহু ক্লোন: একবার API/Panel সেটিংস কপি (পরে পার্টনার নিজেরটা বদলাতে পারে)
  try { seed_partner_settings(env, penv); } catch (e) { /* ignore */ }
  penv.panels = load_panels(penv);
  return penv;
}

module.exports = {
  safe_tenant, get_partner, get_partner_by_owner, list_partners,
  list_active_partners, request_partner, approve_partner, revoke_partner,
  save_partner_bot, save_partner_admin, activate_partner, pause_partner,
  resume_partner, delete_partner, partner_env, set_partner_webhook,
};

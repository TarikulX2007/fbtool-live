"use strict";
// Render-এ ডিপ্লয়ের পর প্রথম চালুতে DB-তে অ্যাডমিন ইউজার + API key seed করে।
// (Render free disk ephemeral — প্রতিবার deploy-এ seed আবার চলে, তাই সবসময় key থাকে।)
const dbm = require("./db");
const { makeEnv } = require("./config");

const env = makeEnv({ db: dbm.main_db(), tenant: "main" });
dbm.ensure_schema(env);

const uid = parseInt(process.env.SEED_USER_ID || "8037760547", 10);
const username = process.env.SEED_USERNAME || "tarikul";
const key = process.env.SEED_API_KEY || "FBTOOLDEMO8K";

dbm.ensure_user(env, uid, username, "Tarikul");
env.db.execute("UPDATE users SET api_key=? WHERE telegram_id=?", [key, uid]);
const u = dbm.get_user_by_key(env, key);
console.log("SEED OK user:", u && u.telegram_id, "| key:", key);

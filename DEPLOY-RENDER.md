# Render-এ ডিপ্লয় (ফ্রি, কার্ড লাগে না) — ২৪/৭ পাবলিক API লিংক

এটা দিলে **ফোন-নির্ভর না** হয়ে একটা স্থায়ী public link পাবেন।
Render-এ service যতক্ষণ চলবে ততক্ষণ লিংক কাজ করবে; service **Stop** করলে লিংক বন্ধ — অর্থাৎ "বট অফ = লিংক অফ"।

## ধাপ

1. **GitHub account** খুলুন (github.com — ফ্রি) আর এই `fb-tool-js` ফোল্ডারটা একটা public repo-তে push করুন
   (আমি সাহায্য করতে পারি — শুধু GitHub email/password বা repo তৈরি করার সুবিধা দিন)।

2. **render.com**-এ ফ্রি account খুলুন (কোনো কার্ড লাগে না)।

3. **New → Web Service** → আপনার GitHub repo লিংক করুন।
   Render `render.yaml` (Blueprint) দেখলেই নিজে থেকেই সব সেটআপ করবে:
   - name: `fb-tool-api` · free plan
   - start: `node index.js` · health: `/api/health`
   - env: `BOT_TOKEN=""` (শুধু API, Telegram-এর সাথে conflict নেই)

4. Deploy শেষে URL আসবে:
   ```
   https://fb-tool-api.onrender.com
   ```
   Test: `https://fb-tool-api.onrender.com/api/health` → `{"ok":true,...}`

5. **ফ্রি টায়ার ২৪/৭ awake রাখতে** (১৫ মিনিট নিষ্ক্রিয়তায় ঘুমায়):
   - [cron-job.org](https://cron-job.org)-এ ফ্রি account করে একটা job বানান
   - URL: `https://fb-tool-api.onrender.com/api/health` · প্রতি ৫ মিনিটে
   - এতে instance কখনো ঘুমাবে না → লিংক ২৪/৭ কাজ করবে

6. **অ্যাপে বসান:**
   ```
   Link : https://fb-tool-api.onrender.com
   Key  : FBTOOLDEMO8K   (নিচে দেখুন কীভাবে নিজের key বানাবেন)
   ```

## নিজের API key

ডিপ্লয়ের পর সার্ভারের DB-তে ইউজার + key যোগ করতে (local চালালে):

```bash
cd fb-tool-js
BOT_TOKEN="" node -e "
const dbm=require('./db'); const {makeEnv}=require('./config');
const env=makeEnv({db:dbm.main_db(),tenant:'main'});
dbm.ensure_schema(env);
dbm.ensure_user(env, 8037760547, 'tarikul', 'Tarikul');
env.db.execute(\"UPDATE users SET api_key='MYKEY123' WHERE telegram_id=8037760547\");
console.log('done');
"
```

> Render-এ ডিস্ক ephemeral — নতুন deploy হলে DB ফাঁকা হবে। ব্যাকআপ সিস্টেম (Telegram গ্রুপে pinned) চালু থাকলে পুরোনো ডেটা ফিরে আসে; স্থায়ী ডেটার জন্য VPS বা Render persistent disk ভালো।

# FBTOOL OTP Bot — Node.js (telebot)

`app.py`-র (Python) সম্পূর্ণ JavaScript পোর্ট। Telegram update গ্রহণের জন্য **npm `telebot`** লাইব্রেরি ব্যবহার করা হয়েছে, আর Telegram/প্যানেল API কল করা হয়েছে Node-এর বিল্ট-ইন `fetch` দিয়ে (Python-এর `urllib`-এর সমতুল্য)।

- ডাটাবেস: **`node:sqlite`** (বিল্ট-ইন, কোনো native build লাগে না) → Node **>= 22.5** দরকার
- SQLite ফাইল: `data/fbtool.sqlite` (+ partner bot-দের জন্য `data/partner_*.sqlite`)
- টাইমজোন: ঢাকা (UTC+6)

## ইনস্টল

```bash
cd fb-tool-js
npm install        # বা: pnpm install
```

## কমান্ড (run করবেন যেভাবে)

```bash
# সবচেয়ে সহজ — polling মোডে bot চলে (কোনো public URL লাগে না)
node index.js

# public webhook মোডে চালাতে (Render/cloudflared দিয়ে ডিপ্লয়ের পর):
node index.js --webhook https://your-public-url
# শুধু webhook সেট করতে (bot চালায় না):
node index.js --webhook https://your-public-url   # একই কমান্ড
# একবার মাত্র OTP poll করে দেখতে:
node index.js --poll
# সিমুলেট (প্যানেল API ছাড়া টেস্ট):
node index.js --simulate
```

> `public_url.txt`-এ URL লিখে দিলে পরেরবার সেটাই অটো ব্যবহার হবে (`--webhook` দিয়ে সেটও হয়)।

## ফাইল কাঠামো

| ফাইল | কাজ |
|------|-----|
| `config.js` | টোকেন, আইডি, URL, প্যানেল ডিফল্ট, ডাটাবেস স্কিমা |
| `data.js` | দেশ/এমোজি/ভাষার ম্যাপ (app.py থেকে অটো-জেনারেটেড) |
| `util.js` | esc/money/ডেটা, প্রিমিয়াম এমোজি HTML ফরম্যাটিং |
| `db.js` | `node:sqlite` ডাটাবেস, সেটিংস, ইউজার/নাম্বার/উইথড্র/রেফারেল |
| `panels.js` | প্যানেল API (ArzenSms/Voltx/Stex/Mk/Yesms), রেঞ্জ/OTP/অ্যালোকেট |
| `tgapi.js` | Telegram API কল + কীবোর্ড বিল্ডার (rp/ib/lb/ikb) |
| `botui.js` | মেনু কীবোর্ড, প্রোফাইল/অ্যাডমিন স্ক্রিন, OTP নোটিফিকেশন |
| `partners.js` | পার্টনার (সাব-বট) সিস্টেম |
| `handlers.js` | মেসেজ/কলব্যাক হ্যান্ডলার, উইথড্র, ব্রডকাস্ট, OTP পোলার |
| `server.js` | HTTP API সার্ভার, `/telegram/*` ওয়েবহুক, ব্যাকআপ/লুপ |
| `index.js` | এন্ট্রি পয়েন্ট — `telebot` দিয়ে update গ্রহণ, সার্ভার চালু |

## বটের command / বাটন

**ইউজার:**
- `/start` — মেনু চালু
- `PROFILE` — প্রোফাইল, ব্যালেন্স, রেফারেল লিংক, Withdraw
- `LEADERBOARD` — টপ ১০
- `API` — অ্যাপে বসানোর API key
- `SUPPORT` — সাপোর্ট কন্টাক্ট
- `PARTNERSHIP` (main bot-এ) — নিজের সাব-বট

**অ্যাডমিন (ADMIN PANEL):**
- `SYSTEM CONFIG` → `SET COOLDOWN`, `MAINTENANCE`, `SET OTP BONUS`, `REFERRAL BONUS`
- `USER CONFIG` → `ADD BALANCE`, `REMOVE BALANCE`, `STATUS CHECK`, `ALL USER ID`, `USER BALANCES`
- `SECURITY & JOIN` → `ADD/REMOVE ADMIN`, `BAN/UNBAN USER`, `BAN USER LIST`, `JOIN ALERT`, `SET FORCE JOIN`, `JOIN ON/OFF`
- `NOTICE & B-CAST` → `BROADCAST`, `B-CAST + BTN`, `LINKS & TEXTS`
- `PARTNER MANAGER` (main) → partner add/remove
- `PANEL CONFIG` (partner bot-এ) → প্যানেল ON/OFF, Base URL, API Key

## HTTP API (FB TOOL অ্যাপ ব্যবহার করে)

সব রিকোয়েস্টে হেডার `X-API-Key: <key>` (বা `Authorization: Bearer <key>`, বা `?key=`)

- `GET  /api/health` — হেলথ চেক
- `GET  /api/me` — ব্যালেন্স, উইথড্র, রেফারেল, প্যানেল লিস্ট
- `GET  /api/panels` — প্যানেল লিস্ট
- `GET  /api/ranges?panel=voltx&force=1` — রেঞ্জ লিস্ট
- `POST /api/allocate` `{panel, range_id}` — নাম্বার নেওয়া
- `GET  /api/otps?numbers=8801...,8802...&minutes=30` — OTP চেক
- `GET  /api/otp/<number>` — একটা নাম্বারের OTP
- `GET  /api/numbers?limit=20` — নাম্বার ইতিহাস
- `POST /api/withdraw` `{method, account, amount}` — উইথড্র
- `GET  /api/withdrawals` — উইথড্র ইতিহাস

## ওয়েবহুক এন্ডপয়েন্ট

- `POST /telegram/webhook` — main bot (secret: `WEBHOOK_SECRET`)
- `POST /telegram/partner/<id>/<secret>` — partner bot
- `POST /internal/poll` — পোল ট্রিগার (secret: `POLL_SECRET`)

## ডেটা ব্যাকআপ

`BACKUP_ENABLED=true` হলে প্রতি `BACKUP_INTERVAL` (১৮০ সেকেন্ড) সেকেন্ডে পুরো
`data/*.sqlite` tar.gz করে `GROUP_CHAT_ID` গ্রুপে pinned document হিসেবে পাঠায়;
চালু হলে সেখান থেকে অটো রিস্টোর হয়।

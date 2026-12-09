"use strict";
// ==========================================================================
// GitHub-backed persistence — Render free-এর ephemeral disk থেকে ডেটা বাঁচাতে
// পুরো SQLite DB (main + partner DBs) gzip করে GitHub-এর আলাদা branch-এ
// snapshot রাখে। পুরোনো বটের backup branch/path অক্ষত থাকে।
// ==========================================================================
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DATA_DIR, DB_PATH } = require("./config");
const { log, sleep } = require("./util");

const API = "https://api.github.com";

const GH = {
  token: String(process.env.GH_TOKEN || "").trim(),
  owner: String(process.env.GH_OWNER || "").trim(),
  repo: String(process.env.GH_REPO || "").trim(),
  branch: String(process.env.GH_BRANCH || "backup-live").trim(),
  filePath: String(process.env.GH_PATH || "fbtool-live.sqlite.gz").trim(),
  interval: Math.max(10000, parseInt(process.env.GH_BACKUP_INTERVAL_MS || "30000", 10)),
  minGap: Math.max(5000, parseInt(process.env.GH_MIN_SAVE_GAP_MS || "10000", 10)),
};

function configured() {
  return Boolean(GH.token && GH.owner && GH.repo);
}

// ডায়াগনস্টিক স্টেট (token ছাড়া) — /api/health এ দেখানো হয়
const STATUS = { restored: false, at: null, error: null, restored_files: 0 };
function status() {
  return {
    configured: configured(),
    owner: GH.owner, repo: GH.repo, branch: GH.branch, path: GH.filePath,
    has_token: Boolean(GH.token),
    restored: STATUS.restored, restored_files: STATUS.restored_files,
    at: STATUS.at, error: STATUS.error,
  };
}

function headers() {
  return {
    Authorization: `token ${GH.token}`,
    "User-Agent": "fbtool-live-backup",
    Accept: "application/vnd.github+json",
  };
}

async function ghApi(method, suffix, body) {
  const res = await fetch(`${API}/repos/${GH.owner}/${GH.repo}${suffix}`, {
    method,
    headers: body ? { ...headers(), "content-type": "application/json" } : headers(),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404) return { __404: true };
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub ${method} ${suffix} ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

// DATA_DIR-এর সব sqlite snapshot ফাইল — main DB + partner DBs
function listDbFiles() {
  const out = [];
  try {
    for (const name of fs.readdirSync(DATA_DIR)) {
      if (name === "fbtool.sqlite" || /^partner_.*\.sqlite$/.test(name)) {
        out.push(name);
      }
    }
  } catch (e) { /* ignore */ }
  return out;
}

function ghNameFor(name) {
  if (name === "fbtool.sqlite") return GH.filePath;
  return name.replace(/\.sqlite$/, ".sqlite.gz");
}

async function loadTreeEntries() {
  const ref = await ghApi("GET", `/git/ref/heads/${GH.branch}`);
  if (!ref || ref.__404) return [];
  const commit = await ghApi("GET", `/git/commits/${ref.object.sha}`);
  const tree = await ghApi("GET", `/git/trees/${commit.tree.sha}`);
  if (!tree || tree.__404) return [];
  return tree.tree || [];
}

async function restoreGithubDb() {
  if (!configured()) {
    log("[gh] backup not configured — skipping restore");
    return false;
  }
  try {
    const entries = await loadTreeEntries();
    const dbEntries = entries.filter((e) => e.path === GH.filePath || /partner_.*\.sqlite\.gz$/.test(e.path));
    if (!dbEntries.length) {
      log("[gh] no snapshot yet");
      return false;
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    let restored = 0;
    for (const entry of dbEntries) {
      const blob = await ghApi("GET", `/git/blobs/${entry.sha}`);
      if (!blob) continue;
      const raw = Buffer.from(blob.content || "", blob.encoding === "base64" ? "base64" : "utf8");
      let bytes = raw;
      try { bytes = zlib.gunzipSync(raw); } catch (e) { bytes = raw; }
      const target = entry.path === GH.filePath ? DB_PATH : path.join(DATA_DIR, entry.path.replace(/\.gz$/, ""));
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        try { fs.unlinkSync(target + suffix); } catch (e) { /* ignore */ }
      }
      fs.writeFileSync(target, bytes);
      restored += 1;
      log("[gh] restored", target, bytes.length, "bytes");
    }
    STATUS.restored = restored > 0;
    STATUS.restored_files = restored;
    STATUS.at = new Date().toISOString();
    STATUS.error = null;
    log("[gh] restore done:", restored, "file(s)");
    return restored > 0;
  } catch (err) {
    STATUS.restored = false;
    STATUS.at = new Date().toISOString();
    STATUS.error = err.message;
    log("[gh] restore failed:", err.message);
    return false;
  }
}

async function saveSnapshotOfAll(message = "backup") {
  if (!configured()) return false;
  const files = listDbFiles();
  if (!files.length) return false;
  const tree = [];
  for (const name of files) {
    const full = path.join(DATA_DIR, name);
    const raw = fs.readFileSync(full);
    const packed = zlib.gzipSync(raw);
    const blob = await ghApi("POST", "/git/blobs", { content: packed.toString("base64"), encoding: "base64" });
    if (!blob || blob.__404) throw new Error("blob create failed: " + name);
    tree.push({ path: ghNameFor(name), mode: "100644", type: "blob", sha: blob.sha });
  }
  const newTree = await ghApi("POST", "/git/trees", { tree });
  const commit = await ghApi("POST", "/git/commits", { message, tree: newTree.sha, parents: [] });
  let updated = false;
  try {
    const patched = await ghApi("PATCH", `/git/refs/heads/${GH.branch}`, { sha: commit.sha, force: true });
    updated = !(patched && patched.__404);
  } catch (e) {
    updated = false;
  }
  if (!updated) {
    try {
      await ghApi("POST", "/git/refs", { ref: `refs/heads/${GH.branch}`, sha: commit.sha });
    } catch (e) {
      await ghApi("PATCH", `/git/refs/heads/${GH.branch}`, { sha: commit.sha, force: true });
    }
  }
  return true;
}

async function saveGithubNow(env) {
  if (!configured()) return false;
  try {
    await saveSnapshotOfAll(`shutdown backup ${new Date().toISOString()}`);
    log("[gh] shutdown snapshot saved");
    return true;
  } catch (err) {
    log("[gh] shutdown save failed:", err.message);
    return false;
  }
}

async function githubBackupLoop(env) {
  if (!configured()) return;
  let lastDirty = -1;
  let lastAt = 0;
  let saving = false;
  while (true) {
    try {
      if (!saving) {
        const dirty = env && env.db ? env.db.dirty : 0;
        if (dirty !== lastDirty && Date.now() - lastAt >= GH.minGap) {
          saving = true;
          try {
            await saveSnapshotOfAll(`backup ${new Date().toISOString()}`);
            lastDirty = dirty;
            lastAt = Date.now();
            log("[gh] snapshot saved");
          } catch (err) {
            log("[gh] save failed:", err.message);
          } finally {
            saving = false;
          }
        }
      }
    } catch (err) {
      log("[gh] loop error:", err.message);
    }
    await sleep(GH.interval);
  }
}

module.exports = {
  GH, configured, status, restoreGithubDb, saveSnapshotOfAll, saveGithubNow, githubBackupLoop,
};

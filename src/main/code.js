// Code projects: scan a root folder of software projects (default
// C:\Project Folder), report what each one is and its git state, and keep an
// incremental copy of each inside the library at "_Code Projects/<name>/".
// Because that sits in the library, the normal NAS backup carries it too.
//
// What a copy contains
//   <name>/...                 the working tree, minus regenerable folders
//   <name>/_git/<name>.bundle  full git history (all branches and tags) as one
//                              file; restore with: git clone <name>.bundle
//   <name>/.pv-backup.json     when, which commit, counts
// Files that disappear from the source are moved to the library trash, never
// destroyed. Nothing in the source folder is ever modified.
const fs = require("node:fs/promises");
const fss = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const DEST = "_Code Projects";
// Folders that can be rebuilt from the rest and are large.
const EXCLUDE_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "release", "win-unpacked", ".venv", "venv", "env", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".gradle", ".dart_tool", ".pio", ".pioenvs", ".piolibdeps", "target", ".next", ".nuxt", ".cache", ".parcel-cache", "coverage", ".idea", "Pods", ".terraform"]);
const EXCLUDE_FILES = /(^Thumbs\.db$|^desktop\.ini$|^\.DS_Store$|\.pyc$|^npm-debug\.log)/i;

function git(cwd, args, timeout = 20000) {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, ...args], { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

async function readJson(p) {
  try {
    return JSON.parse(await fs.readFile(p, "utf8"));
  } catch {
    return null;
  }
}

async function detectStack(dir) {
  const has = (f) => fss.existsSync(path.join(dir, f));
  const out = { stack: "Other", version: "", description: "" };
  const pkg = await readJson(path.join(dir, "package.json"));
  if (pkg) {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    out.stack = deps.electron ? "Electron" : deps.react ? "React" : "Node";
    out.version = pkg.version || "";
    out.description = pkg.description || "";
  } else if (has("pubspec.yaml") || has("flutter/pubspec.yaml")) {
    out.stack = "Flutter";
    const t = await fs.readFile(path.join(dir, has("pubspec.yaml") ? "pubspec.yaml" : "flutter/pubspec.yaml"), "utf8").catch(() => "");
    out.version = (t.match(/^version:\s*(\S+)/m) || [])[1] || "";
  } else if (has("platformio.ini")) out.stack = "PlatformIO";
  else if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) {
    out.stack = "Python";
    const t = await fs.readFile(path.join(dir, "pyproject.toml"), "utf8").catch(() => "");
    out.version = (t.match(/^version\s*=\s*"([^"]+)"/m) || [])[1] || "";
  } else if (has("Cargo.toml")) out.stack = "Rust";
  else if (has("go.mod")) out.stack = "Go";
  else if (has("index.html")) out.stack = "Web";
  return out;
}

// Walk the working tree, skipping regenerable folders. Returns relative paths with stats.
async function walk(root, onFile) {
  let files = 0, bytes = 0, newest = 0;
  const skipped = new Set();
  const rec = async (dir, rel) => {
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? rel + path.sep + e.name : e.name;
      if (e.isDirectory()) {
        if (EXCLUDE_DIRS.has(e.name)) { skipped.add(e.name); continue; }
        await rec(path.join(dir, e.name), r);
      } else if (e.isFile()) {
        if (EXCLUDE_FILES.test(e.name)) continue;
        let st;
        try {
          st = await fs.stat(path.join(dir, e.name));
        } catch {
          continue;
        }
        files++;
        bytes += st.size;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        if (onFile) await onFile(r, st);
      }
    }
  };
  await rec(root, "");
  return { files, bytes, newest, skipped: [...skipped].sort() };
}

async function gitInfo(dir) {
  if (!fss.existsSync(path.join(dir, ".git"))) return { repo: false };
  const [remote, branch, last, status, refs] = await Promise.all([
    git(dir, ["remote", "get-url", "origin"]),
    git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(dir, ["log", "-1", "--format=%H%x09%cI%x09%s"]),
    git(dir, ["status", "--porcelain"]),
    git(dir, ["for-each-ref", "--format=%(objectname) %(refname)"]),
  ]);
  if (last === null && branch === null) return { repo: true, available: false };
  const [hash, date, subject] = (last || "").split("\t");
  const ahead = remote ? await git(dir, ["rev-list", "--count", "@{u}..HEAD"]) : null;
  const tag = await git(dir, ["describe", "--tags", "--abbrev=0"]);
  return {
    repo: true, available: true, remote: remote || "", github: /github\.com/i.test(remote || ""),
    branch: branch || "", commit: hash || "", commitDate: date || "", subject: subject || "", tag: tag || "",
    dirty: status ? status.split("\n").filter(Boolean).length : 0,
    unpushed: ahead === null ? null : Number(ahead) || 0,
    refsKey: refs || "",
  };
}

async function scanOne(root, name, libRoot) {
  const dir = path.join(root, name);
  const [stack, g, w] = await Promise.all([detectStack(dir), gitInfo(dir), walk(dir)]);
  const dest = path.join(libRoot, DEST, name);
  const rec = await readJson(path.join(dest, ".pv-backup.json"));
  let state = "never";
  if (rec) {
    const changedFiles = w.newest > new Date(rec.finished).getTime() + 2000 || w.files !== rec.files;
    const changedGit = g.repo && g.available && rec.refsKey !== undefined && rec.refsKey !== g.refsKey;
    state = changedFiles || changedGit ? "changed" : "current";
  }
  return {
    name, path: dir, ...stack, git: g, files: w.files, bytes: w.bytes, modified: w.newest ? new Date(w.newest).toISOString() : "", skipped: w.skipped,
    backup: rec ? { finished: rec.finished, commit: rec.commit, files: rec.files, bytes: rec.bytes, bundle: rec.bundle } : null, state, dest,
  };
}

async function scan(root, libRoot, onProgress) {
  let ents;
  try {
    ents = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    throw new Error("Cannot read " + root + ": " + err.message);
  }
  const names = ents.filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$")).map((e) => e.name).sort((a, b) => a.localeCompare(b));
  const out = [];
  let n = 0;
  for (const name of names) {
    out.push(await scanOne(root, name, libRoot));
    if (onProgress) onProgress({ label: "Scanning code projects", done: ++n, total: names.length, current: name });
  }
  return out;
}

// Incremental mirror of one project into the library.
async function backupOne(root, name, libRoot, { onProgress, trashDir } = {}) {
  const src = path.join(root, name);
  const dest = path.join(libRoot, DEST, name);
  await fs.mkdir(dest, { recursive: true });
  const report = { name, copied: 0, unchanged: 0, removed: 0, bytes: 0, errors: [], bundle: false };
  const seen = new Set();
  const w = await walk(src, async (rel, st) => {
    seen.add(rel.toLowerCase());
    const to = path.join(dest, rel);
    try {
      let same = false;
      try {
        const t = await fs.stat(to);
        same = t.size === st.size && Math.abs(t.mtimeMs - st.mtimeMs) < 2000;
      } catch {}
      if (same) report.unchanged++;
      else {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.copyFile(path.join(src, rel), to);
        await fs.utimes(to, st.atime, st.mtime).catch(() => {});
        report.copied++;
        report.bytes += st.size;
        if (onProgress && report.copied % 25 === 0) onProgress({ label: "Copying " + name, done: report.copied, total: 0, current: rel });
      }
    } catch (err) {
      report.errors.push(rel + ": " + err.message);
    }
  });
  // files gone from the source: move the copy to the trash
  const stale = [];
  const rec = async (dir, rel) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const r = rel ? rel + path.sep + e.name : e.name;
      if (!rel && (e.name === "_git" || e.name === ".pv-backup.json")) continue;
      if (e.isDirectory()) await rec(path.join(dir, e.name), r);
      else if (!seen.has(r.toLowerCase())) stale.push(r);
    }
  };
  await rec(dest, "");
  if (stale.length) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    for (const r of stale) {
      const to = path.join(trashDir || path.join(libRoot, ".projectvault", "trash"), stamp, DEST, name, r);
      try {
        await fs.mkdir(path.dirname(to), { recursive: true });
        await fs.rename(path.join(dest, r), to);
        report.removed++;
      } catch (err) {
        report.errors.push("remove " + r + ": " + err.message);
      }
    }
  }
  // git history as one bundle file, rewritten only when any ref moved
  const g = await gitInfo(src);
  const prev = await readJson(path.join(dest, ".pv-backup.json"));
  let bundle = prev?.bundle || "";
  if (g.repo && g.available && g.commit) {
    const file = path.join(dest, "_git", name.replace(/[^\w.-]+/g, "_") + ".bundle");
    if (!prev || prev.refsKey !== g.refsKey || !fss.existsSync(file)) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      const ok = await git(src, ["bundle", "create", tmp, "--all"], 300000);
      if (ok !== null && fss.existsSync(tmp)) {
        await fs.rename(tmp, file);
        report.bundle = true;
        bundle = path.relative(dest, file);
      } else {
        await fs.unlink(tmp).catch(() => {});
        report.errors.push("git bundle failed");
      }
    }
  }
  const finished = new Date().toISOString();
  await fs.writeFile(path.join(dest, ".pv-backup.json"), JSON.stringify({ name, source: src, finished, files: w.files, bytes: w.bytes, commit: g.commit || "", branch: g.branch || "", remote: g.remote || "", refsKey: g.refsKey || "", bundle, skipped: w.skipped }, null, 1));
  return report;
}

async function backup(root, names, libRoot, opts = {}) {
  const reports = [];
  let n = 0;
  for (const name of names) {
    if (opts.onProgress) opts.onProgress({ label: "Backing up code", done: n, total: names.length, current: name });
    reports.push(await backupOne(root, name, libRoot, opts));
    n++;
  }
  return reports;
}

async function detail(root, name) {
  const dir = path.join(root, name);
  const log = await git(dir, ["log", "-8", "--format=%h%x09%cs%x09%s"]);
  const top = (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).map((e) => ({ name: e.name, dir: e.isDirectory(), skipped: e.isDirectory() && EXCLUDE_DIRS.has(e.name) })).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  let readme = "";
  for (const f of ["README.md", "readme.md", "README.txt"]) {
    try {
      readme = (await fs.readFile(path.join(dir, f), "utf8")).slice(0, 1500);
      break;
    } catch {}
  }
  return { log: log ? log.split("\n").map((l) => l.split("\t")) : [], top, readme };
}

module.exports = { scan, backup, backupOne, detail, walk, detectStack, DEST, EXCLUDE_DIRS };

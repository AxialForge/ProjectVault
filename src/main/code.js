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

const VIEW_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "mp4", "webm", "mov", "m4v", "pdf", "stl", "obj", "3mf"]);
const BINARY_EXT = new Set(["exe", "dll", "node", "wasm", "zip", "7z", "rar", "gz", "tar", "bin", "pak", "asar", "ico", "ttf", "otf", "woff", "woff2", "db", "sqlite", "sqlite3", "pyc", "class", "jar", "apk", "aab", "so", "dylib", "o", "a", "lib", "pdb", "bundle", "blockmap", "docx", "xlsx", "pptx", "psd", "mp3", "wav", "flac", "avi", "mkv", "heic", "tif", "tiff", "f3d", "sldprt", "sldasm", "ipt", "iam", "step", "stp"]);

// Resolve <base>/<name>/<rel> and refuse anything that escapes the project folder.
function safe(base, name, rel = "") {
  const root = path.resolve(base, name);
  const p = path.resolve(root, rel);
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error("Path is outside the project");
  if (path.resolve(base) === root) throw new Error("No project given");
  return p;
}

async function list(base, name, rel) {
  const dir = safe(base, name, rel);
  const ents = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const e of ents) {
    if (e.isDirectory()) out.push({ name: e.name, dir: true, skipped: EXCLUDE_DIRS.has(e.name) });
    else if (e.isFile()) {
      let size = 0;
      try {
        size = (await fs.stat(path.join(dir, e.name))).size;
      } catch {}
      const ext = (e.name.includes(".") ? e.name.split(".").pop() : "").toLowerCase();
      out.push({ name: e.name, dir: false, size, viewable: VIEW_EXT.has(ext) || !BINARY_EXT.has(ext) });
    }
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// Text of a file for the built-in viewer. Binary files are reported, not returned.
async function read(base, name, rel, limit = 600000) {
  const p = safe(base, name, rel);
  const st = await fs.stat(p);
  const fh = await fs.open(p, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, limit));
    await fh.read(buf, 0, buf.length, 0);
    const probe = buf.subarray(0, 8000);
    let odd = 0;
    for (const b of probe) if (b === 0) { odd = Infinity; break; } else if (b < 9 || (b > 13 && b < 32)) odd++;
    if (odd > probe.length * 0.02) return { binary: true, size: st.size };
    const utf16 = buf[0] === 0xff && buf[1] === 0xfe;
    return { binary: false, size: st.size, truncated: st.size > limit, text: buf.toString(utf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") };
  } finally {
    await fh.close();
  }
}

// Split a CHANGELOG.md into { version: { date, body } } by its "## [1.2.3] - date" headings.
function parseChangelog(text) {
  const out = {};
  const re = /^##\s+\[?v?(\d+\.\d+\.\d+[^\]\s]*)\]?[ \t]*(?:[-–—(][ \t]*([0-9]{4}-[0-9]{2}-[0-9]{2})\)?)?.*$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ version: m[1], date: m[2] || "", start: m.index, bodyStart: re.lastIndex });
  marks.forEach((k, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : text.length;
    out[k.version] = { date: k.date, body: text.slice(k.bodyStart, end).replace(/^\s*\n/, "").trimEnd() };
  });
  return out;
}

// Every release of a project: git tags (newest first) joined with the
// matching CHANGELOG section; commit subjects since the previous tag as a
// fallback. Works offline; nothing is fetched.
async function releases(base, name) {
  const dir = safe(base, name);
  let text = "";
  for (const f of ["CHANGELOG.md", "changelog.md", "CHANGES.md", "HISTORY.md"]) {
    try {
      text = await fs.readFile(path.join(dir, f), "utf8");
      break;
    } catch {}
  }
  const log = parseChangelog(text);
  const raw = fss.existsSync(path.join(dir, ".git")) ? await git(dir, ["for-each-ref", "refs/tags", "--sort=creatordate", "--format=%(refname:short)%09%(creatordate:iso-strict)%09%(objectname:short)%09%(subject)"]) : null;
  const tags = raw ? raw.split("\n").filter(Boolean).map((l) => { const [tag, date, hash, subject] = l.split("\t"); return { tag, date, hash, subject }; }) : [];
  const out = [];
  const used = new Set();
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const version = t.tag.replace(/^v/i, "");
    const range = i ? `${tags[i - 1].tag}..${t.tag}` : t.tag;
    const commits = ((await git(dir, ["log", range, "--format=%s", "-40"])) || "").split("\n").filter(Boolean);
    used.add(version);
    out.push({ version, tag: t.tag, date: t.date, hash: t.hash, subject: t.subject, notes: log[version]?.body || "", commits });
  }
  for (const [version, v] of Object.entries(log)) if (!used.has(version)) out.push({ version, tag: "", date: v.date, hash: "", subject: "", notes: v.body, commits: [] });
  const key = (v) => v.split(/[.\-+]/).map((x) => (/^\d+$/.test(x) ? x.padStart(8, "0") : x)).join(".");
  out.sort((a, b) => (key(a.version) < key(b.version) ? 1 : -1));
  const head = (text.match(/^##\s+\[?Unreleased\]?.*\n([\s\S]*?)(?=^##\s|\Z)/im) || [])[1] || "";
  const pending = tags.length ? ((await git(dir, ["log", `${tags[tags.length - 1].tag}..HEAD`, "--format=%s", "-40"])) || "").split("\n").filter(Boolean) : [];
  return { releases: out, unreleased: { notes: head.trim(), commits: pending }, hasChangelog: !!text, hasGit: raw !== null };
}

// "https://github.com/Owner/Repo.git" or "git@github.com:Owner/Repo.git" -> "Owner/Repo"
function githubSlug(remote) {
  const m = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote || "");
  return m ? m[1] + "/" + m[2] : "";
}

// Where downloaded release files are kept: inside the backup copy, so they
// travel to the NAS. <Library>/_Code Projects/<name>/_releases/<tag>/<file>
function assetPath(libRoot, name, tag, file) {
  const clean = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, "-");
  return path.join(libRoot, DEST, clean(name), "_releases", clean(tag), clean(file));
}

// Attach "have we already downloaded this" to the asset lists from GitHub.
function markAssets(libRoot, name, byTag) {
  for (const [tag, list] of Object.entries(byTag))
    for (const a of list) {
      const p = assetPath(libRoot, name, tag, a.name);
      let have = false;
      try {
        have = fss.statSync(p).size === a.size;
      } catch {}
      a.saved = have ? p : "";
    }
  return byTag;
}

module.exports = { githubSlug, assetPath, markAssets, releases, parseChangelog, safe, list, read, scan, backup, backupOne, detail, walk, detectStack, DEST, EXCLUDE_DIRS };

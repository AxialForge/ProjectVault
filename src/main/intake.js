// Intake: turn a dropped folder / pile of files into a proposed set of
// projects, then execute the approved plan. Pure planning is side-effect free
// and unit-tested; execution goes through Library.addFile so everything gets
// versions, extraction, and history like a hand-added file.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { kindOf, extOf } = require("./extract");

const JUNK_NAMES = new Set(["thumbs.db", "desktop.ini", ".ds_store", ".gitkeep"]);
const JUNK_PREFIX = ["~$", "._"];
const CAD_KINDS = new Set(["cad-part", "cad-assembly", "drawing", "exchange", "mesh", "ecad", "gcode"]);
const SUBDIR_HINTS = { photo: "Photos", video: "Photos", doc: "Docs", gcode: "Print files", archive: "Archives" };

function isJunk(name, size) {
  const l = name.toLowerCase();
  if (JUNK_NAMES.has(l)) return "system file";
  if (JUNK_PREFIX.some((p) => l.startsWith(p))) return "temporary lock file";
  if (size === 0) return "empty file";
  return "";
}

// "Bracket v2.sldprt" -> { stem: "bracket", ver: 2 }; "Bracket (3).stl" -> 3;
// "Bracket_rev-B.step" -> letters map to numbers. Unversioned -> ver 0.
function parseVersion(filename) {
  const ext = extOf(filename);
  let base = ext ? filename.slice(0, -(ext.length + 1)) : filename;
  let ver = 0;
  const m =
    /^(.*?)[\s_\-]*(?:v|ver|version|rev|r)[\s_\-.]*(\d+)\s*$/i.exec(base) ||
    /^(.*?)[\s_\-]*\((\d+)\)\s*$/.exec(base) ||
    /^(.*?)[\s_\-]*(?:rev|r)[\s_\-.]*([A-Z])\s*$/i.exec(base) ||
    /^(.*?)[\s_\-]+(\d{4}-\d{2}-\d{2}|\d{8})\s*$/.exec(base) ||
    /^(.*?)[\s_\-]*(?:final|latest|new|old|copy)\s*$/i.exec(base);
  if (m) {
    base = m[1];
    const v = m[2];
    if (v === undefined) ver = 1;
    else if (/^[A-Z]$/i.test(v)) ver = v.toUpperCase().charCodeAt(0) - 64;
    else if (v.length >= 8) ver = Number(v.replace(/-/g, "").slice(2)) || 1;
    else ver = Number(v);
  }
  const stem = base.trim().toLowerCase().replace(/[\s_\-]+/g, " ");
  return { stem, ext, ver, key: stem + "." + ext };
}

async function walk(root) {
  const files = [];
  const dirs = [];
  const rec = async (dir, rel) => {
    let ents;
    try {
      ents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) {
        dirs.push(r);
        await rec(full, r);
      } else if (e.isFile()) {
        let st;
        try {
          st = await fsp.stat(full);
        } catch {
          continue;
        }
        files.push({ abs: full, rel: r, name: e.name, size: st.size, mtime: st.mtime.toISOString(), kind: kindOf(e.name), junk: isJunk(e.name, st.size) });
      }
    }
  };
  await rec(root, "");
  return { files, dirs };
}

function titleCase(s) {
  return s.replace(/[_\-]+/g, " ").replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());
}

// Does this folder look like a project of its own? CAD/mesh content directly
// inside it, or its own drawings/photos.
function looksLikeProject(files) {
  const own = files.filter((f) => !f.junk && !f.rel.includes(path.sep));
  return own.some((f) => CAD_KINDS.has(f.kind)) || own.length >= 3;
}

// Suggest a destination folder from the existing tree by word overlap between
// the project name and the names of projects already in each folder.
function suggestFolder(name, existing) {
  const words = new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  let best = "", score = 0;
  for (const [folder, names] of Object.entries(existing)) {
    let s = 0;
    for (const n of names) for (const w of n.toLowerCase().split(/[^a-z0-9]+/)) if (words.has(w)) s++;
    for (const w of folder.toLowerCase().split(/[^a-z0-9]+/)) if (words.has(w)) s += 2;
    if (s > score) { score = s; best = folder; }
  }
  return best;
}

// Group files into items+versions using version parsing. Files in different
// sub-folders with the same stem are versions too (e.g. old/ new/).
function groupVersions(files) {
  const items = new Map();
  for (const f of files) {
    const p = parseVersion(f.name);
    const list = items.get(p.key) || [];
    list.push({ ...f, ver: p.ver, stem: p.stem });
    items.set(p.key, list);
  }
  // Ties on version number: a copy in old/archive/backup/previous loses, then
  // deeper paths lose, then older mtime loses.
  const OLD = /(^|[\\/])(old|archive|archived|backup|backups|previous|prev|superseded)([\\/]|$)/i;
  const rank = (f) => (OLD.test(path.dirname(f.rel)) ? 1 : 0) * 100 + f.rel.split(/[\\/]/).length;
  const out = [];
  for (const [key, list] of items) {
    list.sort((a, b) => a.ver - b.ver || rank(b) - rank(a) || a.mtime.localeCompare(b.mtime));
    out.push({ key, name: list[list.length - 1].name, versions: list.map((v, i) => ({ ...v, version_no: i + 1 })) });
  }
  return out;
}

// Build the plan. `existing` = { folderPath: [projectName...] } from the
// library, `known` = Set of sha1 already in the library (optional).
async function plan(sources, { existing = {}, split = true, sortIntoSubdirs = false, defaultFolder = "" } = {}) {
  const projects = [];
  const skipped = [];
  const addProject = (name, files, sourceRoot) => {
    const clean = files.filter((f) => !f.junk);
    for (const f of files) if (f.junk) skipped.push({ rel: f.rel, reason: f.junk });
    if (!clean.length) return;
    const newest = clean.map((f) => f.mtime).sort().pop();
    const ageDays = (Date.now() - new Date(newest)) / 86400000;
    const groups = groupVersions(clean);
    const items = groups.map((g) => {
      const subdir = sortIntoSubdirs && !CAD_KINDS.has(g.versions[0].kind) ? SUBDIR_HINTS[g.versions[0].kind] || "" : "";
      // keep an original sub-folder if the file came from one and we're not re-sorting
      const orig = path.dirname(g.versions[g.versions.length - 1].rel);
      return { name: g.name, kind: g.versions[0].kind, subdir: sortIntoSubdirs ? subdir : orig === "." ? "" : orig, versions: g.versions.map((v) => ({ abs: v.abs, rel: v.rel, name: v.name, size: v.size, mtime: v.mtime, version_no: v.version_no })), include: true };
    });
    const kinds = {};
    for (const it of items) kinds[it.kind] = (kinds[it.kind] || 0) + 1;
    projects.push({
      id: projects.length + 1,
      name: titleCase(name),
      folder: suggestFolder(name, existing) || defaultFolder,
      status: ageDays < 60 ? "in-progress" : ageDays < 365 ? "on-hold" : "done",
      source: sourceRoot,
      items,
      fileCount: clean.length,
      versionCount: items.reduce((n, i) => n + i.versions.length, 0),
      bytes: clean.reduce((n, f) => n + f.size, 0),
      kinds,
      newest,
      include: true,
    });
  };

  const loose = [];
  for (const src of sources) {
    let st;
    try {
      st = await fsp.stat(src);
    } catch {
      skipped.push({ rel: src, reason: "not found" });
      continue;
    }
    if (st.isFile()) {
      loose.push({ abs: src, rel: path.basename(src), name: path.basename(src), size: st.size, mtime: st.mtime.toISOString(), kind: kindOf(src), junk: isJunk(path.basename(src), st.size) });
      continue;
    }
    const { files, dirs } = await walk(src);
    const rootName = path.basename(src);
    if (!split) { addProject(rootName, files, src); continue; }
    // Split: each top-level sub-folder that looks like a project becomes one.
    const top = dirs.filter((d) => !d.includes(path.sep));
    const claimed = new Set();
    for (const d of top) {
      const inside = files.filter((f) => f.rel.startsWith(d + path.sep)).map((f) => ({ ...f, rel: f.rel.slice(d.length + 1) }));
      if (looksLikeProject(inside)) {
        addProject(d, inside, path.join(src, d));
        claimed.add(d);
      }
    }
    const rest = files.filter((f) => !top.some((d) => claimed.has(d) && f.rel.startsWith(d + path.sep)));
    if (rest.length) addProject(rootName, rest, src);
  }
  // Loose files: group by name stem into projects.
  if (loose.length) {
    const byStem = new Map();
    for (const f of loose) {
      const stem = parseVersion(f.name).stem || "files";
      (byStem.get(stem) || byStem.set(stem, []).get(stem)).push(f);
    }
    if (byStem.size === 1 || loose.length <= 3) addProject(loose.length === 1 ? parseVersion(loose[0].name).stem : "Dropped files", loose, "");
    else for (const [stem, list] of byStem) addProject(stem, list, "");
  }
  return { projects, skipped };
}

async function sha1(p) {
  return new Promise((res, rej) => {
    const h = crypto.createHash("sha1");
    fs.createReadStream(p).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej);
  });
}

// Execute an approved plan against the library.
async function run(lib, planned, { onProgress, skipDuplicates = true } = {}) {
  const known = new Set(skipDuplicates ? lib.db.all("SELECT hash FROM versions").map((r) => r.hash) : []);
  const total = planned.reduce((n, p) => (p.include ? n + p.items.filter((i) => i.include).reduce((m, i) => m + i.versions.length, 0) : n), 0);
  let done = 0;
  const report = { projects: 0, files: 0, versions: 0, duplicates: 0, errors: [] };
  for (const p of planned) {
    if (!p.include) continue;
    let project;
    try {
      project = await lib.createProject({ name: p.name, category: p.folder || "", status: p.status || "idea" });
      report.projects++;
    } catch (err) {
      report.errors.push(`${p.name}: ${err.message}`);
      continue;
    }
    for (const it of p.items) {
      if (!it.include) continue;
      let itemId = null;
      for (const v of it.versions) {
        done++;
        if (onProgress) onProgress({ done, total, current: v.name, label: "Importing " + p.name });
        try {
          if (skipDuplicates) {
            const h = await sha1(v.abs);
            if (known.has(h)) { report.duplicates++; continue; }
            known.add(h);
          }
          const item = await lib.addFile(project.id, v.abs, { intoItemId: itemId, subdir: it.subdir || "", note: it.versions.length > 1 ? `Imported as v${v.version_no} (${v.name})` : "" });
          itemId = item.id;
          report.versions++;
        } catch (err) {
          report.errors.push(`${p.name} / ${v.name}: ${err.message}`);
        }
      }
      if (itemId) report.files++;
    }
    lib.log("project.import", `${p.source || "dropped files"} → ${p.items.filter((i) => i.include).length} files`, project.id);
  }
  return report;
}

module.exports = { plan, run, parseVersion, groupVersions, isJunk, suggestFolder };

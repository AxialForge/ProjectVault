import * as viewer from "./viewer.js";
import { ADDINS } from "./addins/index.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtBytes = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB");
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");
const extOf = (n) => ((/\.([^.]+)$/.exec(n) || [])[1] || "").toLowerCase();
const thumbUrl = (t) => "lib://thumb/" + encodeURIComponent(t);
const fileUrl = (rel) => "lib://file/" + encodeURIComponent(rel);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

const STATUS = {
  idea: ["Idea", "#8791a6"],
  planning: ["Planning", "#7c8cff"],
  "in-progress": ["In progress", "#2fd6c8"],
  "on-hold": ["On hold", "#ffd166"],
  done: ["Done", "#4ade80"],
  archived: ["Archived", "#5b6478"],
};
const KIND_LABEL = { "cad-part": ["PART", "CAD part"], "cad-assembly": ["ASM", "CAD assembly"], drawing: ["DRW", "Drawing"], exchange: ["STEP", "Exchange (STEP/IGES)"], mesh: ["MESH", "Mesh"], ecad: ["PCB", "Electronics"], gcode: ["GCODE", "G-code"], photo: ["IMG", "Photo"], video: ["VID", "Video"], doc: ["DOC", "Document"], archive: ["ZIP", "Archive"], other: ["FILE", "Other"] };
const ACCENTS = { indigo: ["#7c8cff", "#2fd6c8"], teal: ["#2fd6c8", "#7c8cff"], copper: ["#ff9f5a", "#ffd166"], forest: ["#4ade80", "#a3e635"], rose: ["#fb7185", "#f0abfc"], slate: ["#cbd5e1", "#94a3b8"] };

const S = {
  settings: {}, info: null, projects: [], projectId: null, project: null, items: [], itemId: null, versionId: null,
  tab: "files", view: "grid", sort: "name", kindFilter: "", fieldDefs: [], collapsed: new Set(), dispose3d: null, page: "home", folders: [], structSel: "",
};

// ── toasts / progress / modals ─────────────────────────────────
function toast(msg, cls = "") {
  const el = document.createElement("div");
  el.className = "toast " + cls;
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), cls === "err" ? 7000 : 3500);
}
function progress(p) {
  const box = $("#progress");
  if (!p) return box.classList.add("hidden");
  box.classList.remove("hidden");
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  $("#progress-fill").style.width = pct + "%";
  $("#progress-label").textContent = `${p.label || "Working"} ${p.done ?? ""}${p.total ? "/" + p.total : ""} ${p.current ? "· " + p.current : ""}`;
}
function modal(html, { wide = false } = {}) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal ${wide ? "wide" : ""}">${html}</div>`;
  root.classList.remove("hidden");
  const close = () => { root.classList.add("hidden"); root.innerHTML = ""; };
  root.onclick = (e) => { if (e.target === root) close(); };
  $$("[data-close]", root).forEach((b) => (b.onclick = close));
  const first = $("input, textarea, select", root);
  if (first) setTimeout(() => first.focus(), 30);
  return { root, close, el: $(".modal", root) };
}
function confirmReason(title, what) {
  return new Promise((resolve) => {
    const m = modal(`<h2>${esc(title)}</h2><p class="muted">${esc(what)}<br>The file goes to the library's trash folder now and is moved to <b>_Deleted</b> on the NAS at the next backup. Nothing is destroyed. The reason is recorded in the history and in the NAS deletion log.</p>
      <div class="field"><label>Reason (required)</label><textarea id="reason" placeholder="e.g. superseded by v3, wrong tolerance, duplicate export…"></textarea></div>
      <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn danger" id="ok">Delete</button></div>`);
    $("#ok", m.el).onclick = () => {
      const r = $("#reason", m.el).value.trim();
      if (!r) return $("#reason", m.el).focus();
      m.close();
      resolve(r);
    };
    m.root.addEventListener("click", (e) => { if (e.target === m.root) resolve(null); });
    $("[data-close]", m.el).addEventListener("click", () => resolve(null));
  });
}

// ── navigation ─────────────────────────────────────────────────
function showPage(name) {
  S.page = name;
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === "page-" + name));
  $$(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.nav === name));
  $("#top-actions").innerHTML = "";
  if (name !== "project") {
    S.projectId = null;
    renderTree();
    selectItem(null);
  }
}

async function goHome() {
  showPage("home");
  $("#title").textContent = "Home";
  if (!S.info?.open) return;
  const [st, hist] = await Promise.all([api.stats(), api.history(null, 12)]);
  const projects = S.projects;
  const active = projects.filter((p) => p.status === "in-progress").sort((a, b) => b.updated.localeCompare(a.updated));
  const last = projects.find((p) => p.id === S.settings.lastProjectId);
  const total = Object.values(st.byStatus).reduce((a, b) => a + b, 0) || 1;
  const bar = Object.entries(STATUS).map(([k, [label, color]]) => `<div style="width:${((st.byStatus[k] || 0) / total) * 100}%;background:${color}" title="${label}: ${st.byStatus[k] || 0}"></div>`).join("");
  const legend = Object.entries(STATUS).map(([k, [label, color]]) => `<span><span class="dot" style="background:${color}"></span>${label} ${st.byStatus[k] || 0}</span>`).join("");
  const days = S.settings.lastBackup ? Math.floor((Date.now() - new Date(S.settings.lastBackup)) / 86400000) : null;
  const backupCls = days === null || days > 7 ? "bad-badge" : days > 2 ? "warn-badge" : "ok-badge";
  const backupTxt = days === null ? "never backed up" : days === 0 ? "backed up today" : `backed up ${days} day${days === 1 ? "" : "s"} ago`;
  const projCard = (p) => `<div class="pcard" data-p="${p.id}">
      <div class="pcover">${p.cover ? `<img src="${thumbUrl(p.cover)}" loading="lazy">` : `<div class="pcover-empty">${esc(p.name.slice(0, 1).toUpperCase())}</div>`}</div>
      <div class="pbody"><div class="pname" title="${esc(p.name)}">${esc(p.name)}</div>
        <div class="dim small">${esc(p.category ? p.category.replace(/\//g, " › ") : "no category")} · ${p.item_count} file${p.item_count === 1 ? "" : "s"}</div>
        <div class="row" style="margin-top:6px"><div class="blocks mini">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<span class="${p.progress >= n * 10 ? "on" : ""}"></span>`).join("")}</div><span class="small" style="margin-left:6px">${p.progress}%</span><span class="spacer"></span><span class="pill" style="padding:1px 7px"><span class="dot" style="background:${STATUS[p.status]?.[1]}"></span>${STATUS[p.status]?.[0]}</span></div></div></div>`;
  const recent = st.recent.slice(0, 8).map((it) => `<div class="card" data-open="${it.project_id}:${it.id}">
      <div class="thumb">${it.thumb ? `<img src="${thumbUrl(it.thumb)}" loading="lazy">` : kindBadge(it.kind)}</div>
      <div class="body"><div class="nm" title="${esc(it.name)}">${esc(it.name)}</div><div class="sub">${esc(it.project_name)} · ${fmtDate(it.updated)}</div></div></div>`).join("");
  $("#page-home").innerHTML = `
    <div class="home-top">
      <div class="quick">
        <button class="qa" data-qa="new"><span class="qi">＋</span><span><b>New project</b><small>Ctrl+N</small></span></button>
        <button class="qa" data-qa="add"><span class="qi">⇩</span><span><b>Add files</b><small>${last ? "to " + esc(last.name) : "pick a project"}</small></span></button>
        <button class="qa" data-qa="backup"><span class="qi">⇪</span><span><b>Backup to NAS</b><small class="${backupCls}">${backupTxt}</small></span></button>
        <button class="qa" data-qa="sheet"><span class="qi">▤</span><span><b>Drawing sheet</b><small>title or divider PDF</small></span></button>
        <button class="qa" data-qa="code"><span class="qi">&lt;&gt;</span><span><b>Code backup</b><small>projects made in Claude</small></span></button>
        <button class="qa" data-qa="intake"><span class="qi">⇩</span><span><b>Intake</b><small>dump a whole project</small></span></button>
      </div>
      ${S.watch.count ? `<div class="continue watchcard" id="watch-card"><div class="dim small">Drop folder</div><div class="row"><b style="font-size:16px">${S.watch.count} item${S.watch.count === 1 ? "" : "s"} waiting</b></div><div class="dim small mono" title="${esc(S.watch.path)}">${esc(S.watch.path.split(/[\\/]/).pop())}</div><button class="btn small primary" style="margin-top:8px;align-self:flex-start">Review →</button></div>` : ""}
      ${last ? `<div class="continue" data-p="${last.id}"><div class="dim small">Continue where you left off</div><div class="row"><b style="font-size:16px">${esc(last.name)}</b><span class="pill"><span class="dot" style="background:${STATUS[last.status]?.[1]}"></span>${STATUS[last.status]?.[0]}</span></div><div class="dim small">${last.item_count} files · updated ${fmtDate(last.updated)}</div><button class="btn small primary" style="margin-top:8px;align-self:flex-start">Open →</button></div>` : ""}
    </div>
    <div class="tiles">
      <div class="tile"><div class="v">${st.projects}</div><div class="k">projects</div></div>
      <div class="tile"><div class="v">${active.length}</div><div class="k">in progress</div></div>
      <div class="tile"><div class="v">${st.items}</div><div class="k">files</div></div>
      <div class="tile"><div class="v">${st.versions}</div><div class="k">versions</div></div>
      <div class="tile"><div class="v">${fmtBytes(st.bytes)}</div><div class="k">in library</div></div>
    </div>
    <div class="status-bar">${bar}</div><div class="legend">${legend}</div>
    <h3>In progress</h3>
    <div class="pgrid">${active.slice(0, 8).map(projCard).join("") || '<div class="empty small">Nothing in progress. Set a project status to In progress and it shows here.</div>'}</div>
    <div class="home-cols">
      <div><h3>Recently updated files</h3><div class="grid home-recent">${recent || '<div class="empty small">Nothing yet. Create a project and drop some files in.</div>'}</div></div>
      <div><h3>Activity</h3><div class="hist compact">${hist.map(histRow).join("") || '<div class="empty small">No activity yet</div>'}</div></div>
    </div>`;
  const H = $("#page-home");
  $$("[data-open]", H).forEach((c) => (c.onclick = () => { const [p, i] = c.dataset.open.split(":"); openProject(+p, +i); }));
  $$(".pcard, .continue[data-p]", H).forEach((c) => (c.onclick = () => openProject(+c.dataset.p)));
  $("#watch-card", H) && ($("#watch-card", H).onclick = intakeFromWatch);
  $$(".qa", H).forEach((b) => (b.onclick = async () => {
    const a = b.dataset.qa;
    if (a === "new") newProject();
    else if (a === "backup") openBackup();
    else if (a === "intake") goIntake();
    else if (a === "code") goCode();
    else if (a === "sheet") { if (last) S.project = await api.getProject(last.id); goTools("sheets"); }
    else if (a === "add") {
      if (!last) return toast("Open a project first, then add files to it");
      const files = await api.pickFiles({ title: "Add files to " + last.name });
      if (files.length) { await addPaths(last.id, files); openProject(last.id); }
    }
  }));
}

function histRow(h) {
  return `<div class="ev"><span class="ts">${fmtDate(h.ts)}</span><span class="ac">${esc(h.action)}</span><span>${h.project_name ? "<b>" + esc(h.project_name) + "</b> · " : ""}${esc(h.detail)}</span></div>`;
}
function kindBadge(kind) {
  return `<div class="kind-badge k-${kind}">${KIND_LABEL[kind]?.[0] || "FILE"}</div>`;
}

// ── sidebar tree (nested categories: "Furniture/2nd Bedroom") ──
async function loadProjects() {
  [S.projects, S.folders] = await Promise.all([api.listProjects(), api.listFolders()]);
  renderTree();
}
function buildTree() {
  const root = { groups: {}, projects: [] };
  for (const f of S.folders) {
    let node = root;
    for (const s of f.path.split("/")) node = node.groups[s] ||= { groups: {}, projects: [] };
  }
  for (const p of S.projects) {
    const segs = (p.category || "").split(/[\\/]/).filter(Boolean);
    let node = root;
    for (const s of segs) node = node.groups[s] ||= { groups: {}, projects: [] };
    node.projects.push(p);
  }
  return root;
}
function renderTreeNode(node, pathKey) {
  const groups = Object.keys(node.groups).sort((a, b) => a.localeCompare(b));
  const projs = node.projects.map((p) => `<div class="tree-item ${p.id === S.projectId ? "active" : ""}" data-id="${p.id}" draggable="true" title="${esc(p.name)}">
      <span class="dot" style="background:${STATUS[p.status]?.[1] || "#888"}"></span><span class="nm">${esc(p.name)}</span><span class="cnt">${p.item_count}</span></div>`).join("");
  const subs = groups.map((g) => {
    const key = pathKey ? pathKey + "/" + g : g;
    return `<div class="tree-group ${S.collapsed.has(key) ? "collapsed" : ""}" data-cat="${esc(key)}">
      <div class="tree-group-head" data-folder="${esc(key)}"><span class="car">▼</span>${esc(g)}</div>
      <div class="tree-items">${renderTreeNode(node.groups[g], key)}</div></div>`;
  }).join("");
  return projs + subs;
}
function renderTree() {
  const tree = buildTree();
  $("#tree").innerHTML = renderTreeNode(tree, "") || '<div class="empty small">No projects yet</div>';
  $$(".tree-group-head").forEach((h) => {
    h.onclick = () => { const c = h.parentElement.dataset.cat; S.collapsed.has(c) ? S.collapsed.delete(c) : S.collapsed.add(c); h.parentElement.classList.toggle("collapsed"); };
    h.ondblclick = () => goStructure(h.dataset.folder);
    h.ondragover = (e) => { if ([...e.dataTransfer.types].includes("text/pv")) { e.preventDefault(); h.classList.add("drop-target"); } };
    h.ondragleave = () => h.classList.remove("drop-target");
    h.ondrop = async (e) => {
      e.preventDefault(); h.classList.remove("drop-target");
      const d = e.dataTransfer.getData("text/pv");
      if (!d.startsWith("p:")) return;
      try { await api.moveProject(+d.slice(2), h.dataset.folder); await loadProjects(); if (S.projectId === +d.slice(2)) openProject(S.projectId); toast("Moved to " + h.dataset.folder, "ok"); } catch (err) { toast(err.message, "err"); }
    };
  });
  $$(".tree-item").forEach((el) => {
    el.onclick = () => openProject(+el.dataset.id);
    el.ondragstart = (e) => { e.dataTransfer.setData("text/pv", "p:" + el.dataset.id); e.dataTransfer.effectAllowed = "move"; };
    el.ondragover = (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); el.classList.add("drop-target"); } };
    el.ondragleave = () => el.classList.remove("drop-target");
    el.ondrop = (e) => { e.preventDefault(); el.classList.remove("drop-target"); if (e.dataTransfer.files.length) dropFiles(e, +el.dataset.id); };
  });
}
function categoryList() {
  return [...new Set(S.projects.map((p) => p.category).filter(Boolean))].sort();
}

// ── project page ───────────────────────────────────────────────
async function openProject(id, itemId = null) {
  S.projectId = id;
  S.project = await api.getProject(id);
  if (!S.project) return goHome();
  showPage("project");
  S.projectId = id;
  renderTree();
  $("#title").textContent = (S.project.category ? S.project.category.replace(/\//g, " › ") + " › " : "") + S.project.name;
  $("#top-actions").innerHTML = `<button class="btn small" id="btn-open-folder">Open folder</button><button class="btn small danger" id="btn-del-project">Delete project</button>`;
  $("#btn-open-folder").onclick = () => api.openPath(S.project.folder);
  $("#btn-del-project").onclick = async () => {
    const r = await confirmReason("Delete project", `Delete "${S.project.name}" and all ${S.items.length} files in it?`);
    if (!r) return;
    await api.deleteProject(S.project.id, r);
    toast("Project moved to trash");
    await loadProjects();
    goHome();
  };
  renderProjectHead();
  await loadItems();
  const devTab = new URLSearchParams(location.search).get("tab");
  setTab(devTab || (S.tab === "export" || S.tab === "history" ? "files" : S.tab));
  selectItem(itemId);
}

function progressBlocks(value) {
  return `<div class="blocks" id="p-blocks">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button data-n="${n}" class="${value >= n * 10 ? "on" : ""}" title="${n * 10}%"></button>`).join("")}</div><b id="p-progress-v">${value}%</b>`;
}

function renderProjectHead() {
  const p = S.project;
  $("#proj-head").innerHTML = `
    <div class="col">
      <input class="name" id="p-name" value="${esc(p.name)}" />
      <textarea class="desc" id="p-desc" rows="1" placeholder="One-line description…">${esc(p.description)}</textarea>
      <div class="tags" id="p-tags"></div>
    </div>
    <div class="col" style="align-items:flex-end">
      <div class="meta">
        <span class="dim small">Folder</span><select id="p-cat" style="width:220px">${folderOptions(p.category)}</select>
        <select id="p-status">${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}" ${p.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div class="progress-wrap"><span class="dim small">Progress</span>${progressBlocks(p.progress)}</div>
      <div class="dim small">Created ${fmtDate(p.created)} · Updated ${fmtDate(p.updated)}</div>
    </div>`;
  const save = debounce(async (patch) => { S.project = await api.updateProject(p.id, patch); $("#title").textContent = (S.project.category ? S.project.category.replace(/\//g, " › ") + " › " : "") + S.project.name; loadProjects(); }, 400);
  $("#p-name").oninput = (e) => save({ name: e.target.value });
  $("#p-desc").oninput = (e) => save({ description: e.target.value });
  bindFolderSelect($("#p-cat"), (cat) => api.updateProject(p.id, { category: cat }).then((np) => { S.project = np; loadProjects(); $("#title").textContent = (np.category ? np.category.replace(/\//g, " › ") + " › " : "") + np.name; }));
  $("#p-status").onchange = (e) => save({ status: e.target.value });
  $$("#p-blocks button").forEach((b) => (b.onclick = () => {
    const n = +b.dataset.n;
    const cur = Math.round(S.project.progress / 10);
    const val = cur === n ? (n - 1) * 10 : n * 10; // click the top block again to step back
    S.project.progress = val;
    $$("#p-blocks button").forEach((x) => x.classList.toggle("on", val >= +x.dataset.n * 10));
    $("#p-progress-v").textContent = val + "%";
    save({ progress: val });
  }));
  tagEditor($("#p-tags"), p.tags, (tags) => save({ tags }));
  $("#proj-notes").value = p.notes;
  $("#proj-notes").oninput = debounce(() => api.updateProject(p.id, { notes: $("#proj-notes").value }), 500);
}

function tagEditor(el, tags, onChange) {
  const render = () => {
    el.innerHTML = tags.map((t, i) => `<span class="tag">${esc(t)}<button data-i="${i}" title="Remove">×</button></span>`).join("") + `<input type="text" placeholder="+ tag" />`;
    $$("button", el).forEach((b) => (b.onclick = () => { tags.splice(+b.dataset.i, 1); onChange([...tags]); render(); }));
    const inp = $("input", el);
    inp.onkeydown = (e) => {
      if ((e.key === "Enter" || e.key === ",") && inp.value.trim()) {
        e.preventDefault();
        const v = inp.value.trim().replace(/,$/, "");
        if (v && !tags.includes(v)) { tags.push(v); onChange([...tags]); }
        render();
        $("input", el).focus();
      } else if (e.key === "Backspace" && !inp.value && tags.length) { tags.pop(); onChange([...tags]); render(); $("input", el).focus(); }
    };
  };
  render();
}

function setTab(name) {
  S.tab = name;
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  $$(".tab-body").forEach((b) => b.classList.toggle("hidden", b.id !== "tab-" + name));
  if (name === "fields") renderProjectFields();
  if (name === "history") renderHistory();
  if (name === "export") renderExport();
  if (name === "bom") renderBom();
}

async function renderHistory() {
  const rows = await api.history(S.projectId, 300);
  $("#tab-history").innerHTML = `<div class="hist">${rows.map(histRow).join("") || '<div class="empty">No history yet</div>'}</div>`;
}

function renderExport() {
  const total = S.items.reduce((n, i) => n + i.versions.length, 0);
  const bytes = S.items.reduce((n, i) => n + i.versions.reduce((m, v) => m + v.size, 0), 0);
  $("#tab-export").innerHTML = `<div class="card-sec" style="max-width:640px">
    <h2>Export project as a zip</h2>
    <p class="muted small">Makes a single zip you can hand to someone or drop on a share. It contains every file at the top level, older versions under <span class="mono">_versions/</span>, the thumbnails, a <span class="mono">project.json</span> with all notes, tags, fields, extracted data and history, and a plain README.</p>
    <div class="export-opts">
      <label><input type="checkbox" id="ex-versions" checked> Include older versions (${total - S.items.length} extra file${total - S.items.length === 1 ? "" : "s"})</label>
      <label><input type="checkbox" id="ex-thumbs" checked> Include thumbnails</label>
    </div>
    <div class="dim small" style="margin-bottom:10px">${S.items.length} files · ${total} versions · ${fmtBytes(bytes)} before compression</div>
    <button class="btn primary" id="ex-go">Export…</button>
  </div>`;
  $("#ex-go").onclick = async () => {
    const r = await api.exportProject(S.projectId, { includeVersions: $("#ex-versions").checked, includeThumbs: $("#ex-thumbs").checked });
    progress(null);
    if (r) toast(`Exported ${r.files} files to ${r.dest}`, "ok");
  };
}

// ── bill of materials tab ───────────────────────────────────────
async function renderBom() {
  const rows = await api.listBom(S.projectId);
  const total = rows.reduce((n, r) => n + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
  const done = rows.filter((r) => r.done).length;
  const cols = [["ref", "Ref", 60], ["part", "Part", 220], ["qty", "Qty", 60], ["unit", "Unit", 60], ["vendor", "Vendor", 120], ["part_no", "Part no", 120], ["cost", "Unit cost", 90], ["link", "Link", 150], ["notes", "Notes", 200]];
  $("#tab-bom").innerHTML = `<div class="toolbar">
      <button class="btn" id="bom-add">＋ Row</button>
      <button class="btn" id="bom-seed" title="Add a row for every component referenced by the assemblies in this project, plus each CAD part">Seed from files</button>
      <button class="btn" id="bom-csv">Export CSV</button>
      <span class="spacer"></span>
      <span class="muted small">${rows.length} rows · ${done} done · total <b>$${total.toFixed(2)}</b></span></div>
    <div class="bom-wrap"><table class="bom"><thead><tr><th style="width:30px" title="Ordered / on hand">✓</th>${cols.map(([k, l, w]) => `<th style="width:${w}px">${l}</th>`).join("")}<th style="width:90px">Line</th><th style="width:34px"></th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-id="${r.id}" class="${r.done ? "done" : ""}"><td><input type="checkbox" data-k="done" ${r.done ? "checked" : ""} style="width:auto"></td>${cols.map(([k]) => `<td><input type="${k === "qty" || k === "cost" ? "number" : "text"}" data-k="${k}" value="${esc(r[k] ?? "")}" ${k === "cost" ? 'step="0.01"' : ""}></td>`).join("")}<td class="mono line">$${((Number(r.qty) || 0) * (Number(r.cost) || 0)).toFixed(2)}</td><td><button class="icon-btn" data-del title="Remove">✕</button></td></tr>`).join("")}</tbody></table>
      ${rows.length ? "" : '<div class="empty">No parts yet. Add rows by hand, or <b>Seed from files</b> to pull the components your assemblies reference.</div>'}</div>
    <p class="dim small">Ref is a drawing callout or position number. Link opens in your browser. Tick a row when it is ordered or on hand.</p>`;
  const T = $("#tab-bom");
  $("#bom-add", T).onclick = async () => { await api.saveBomRow({ project_id: S.projectId, part: "", qty: 1, unit: "ea", sort: rows.length }); renderBom(); };
  $("#bom-seed", T).onclick = async () => { const n = await api.seedBom(S.projectId); toast(n ? `Added ${n} rows` : "Nothing new to add", n ? "ok" : ""); renderBom(); };
  $("#bom-csv", T).onclick = async () => { const r = await api.exportBom(S.projectId); if (r) toast("Saved " + r, "ok"); };
  $$("tr[data-id]", T).forEach((tr) => {
    const row = rows.find((r) => r.id === +tr.dataset.id);
    const save = debounce(async () => {
      $$("[data-k]", tr).forEach((i) => (row[i.dataset.k] = i.type === "checkbox" ? i.checked : i.value));
      await api.saveBomRow(row);
      tr.classList.toggle("done", !!row.done);
      $(".line", tr).textContent = "$" + ((Number(row.qty) || 0) * (Number(row.cost) || 0)).toFixed(2);
      const tot = rows.reduce((n, r) => n + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
      $(".toolbar .muted b", T).textContent = "$" + tot.toFixed(2);
    }, 350);
    $$("[data-k]", tr).forEach((i) => i.addEventListener("input", save));
    $("[data-del]", tr).onclick = async () => { await api.deleteBomRow(row.id); renderBom(); };
    const link = $("[data-k=link]", tr);
    link.ondblclick = () => { if (/^https?:/.test(link.value)) api.openExternal(link.value); };
  });
}

// ── custom fields ──────────────────────────────────────────────
function fieldInput(def, value) {
  const v = value ?? "";
  switch (def.type) {
    case "number": return `<input type="number" data-f="${def.id}" value="${esc(v)}" />`;
    case "date": return `<input type="date" data-f="${def.id}" value="${esc(v)}" />`;
    case "checkbox": return `<input type="checkbox" data-f="${def.id}" ${v ? "checked" : ""} />`;
    case "dropdown": return `<select data-f="${def.id}"><option value="">—</option>${(def.options || []).map((o) => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    case "project": return `<select data-f="${def.id}"><option value="">—</option>${S.projects.map((p) => `<option value="${p.id}" ${String(v) === String(p.id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>`;
    case "link": return `<input type="text" data-f="${def.id}" value="${esc(v)}" placeholder="https://…" />`;
    case "multiline": return `<textarea data-f="${def.id}" rows="2">${esc(v)}</textarea>`;
    default: return `<input type="text" data-f="${def.id}" value="${esc(v)}" />`;
  }
}
function bindFields(container, defs, values, onChange) {
  $$("[data-f]", container).forEach((inp) => {
    const def = defs.find((d) => String(d.id) === inp.dataset.f);
    const handler = () => { values[def.name] = def.type === "checkbox" ? inp.checked : inp.value; onChange({ ...values }); };
    inp.addEventListener(["text", "multiline", "link", "number"].includes(def.type) ? "input" : "change", debounce(handler, 300));
  });
}
function renderProjectFields() {
  const defs = S.fieldDefs.filter((d) => d.scope === "project");
  const values = { ...S.project.fields };
  $("#tab-fields").innerHTML = `<div class="row" style="margin-bottom:10px"><span class="muted small">Custom fields apply to every project. Values are saved as you type.</span><span class="spacer"></span><button class="btn small" id="btn-manage-fields">Manage fields…</button></div>
    ${defs.length ? defs.map((d) => `<div class="field-row"><label>${esc(d.name)}</label>${fieldInput(d, values[d.name])}</div>`).join("") : '<div class="empty">No project fields yet. Click <b>Manage fields</b> to add some (cost, material, vendor, deadline…).</div>'}`;
  bindFields($("#tab-fields"), defs, values, (f) => api.updateProject(S.project.id, { fields: f }).then((p) => (S.project = p)));
  $("#btn-manage-fields").onclick = manageFields;
}
async function manageFields() {
  const TYPES = ["text", "multiline", "number", "date", "checkbox", "dropdown", "link", "project"];
  const render = () => {
    const rows = (scope) => S.fieldDefs.filter((d) => d.scope === scope).map((d) => `<div class="def" data-id="${d.id}">
        <input type="text" value="${esc(d.name)}" data-k="name" />
        <select data-k="type">${TYPES.map((t) => `<option ${d.type === t ? "selected" : ""}>${t}</option>`).join("")}</select>
        <input type="text" value="${esc((d.options || []).join(", "))}" data-k="options" placeholder="dropdown options, comma separated" ${d.type === "dropdown" ? "" : "disabled"} />
        <button class="icon-btn" data-del title="Remove field">✕</button></div>`).join("");
    return `<h2>Custom fields</h2>
      <h3>Project fields</h3><div class="deflist" id="defs-project">${rows("project")}</div><button class="btn small" data-add="project">＋ Add project field</button>
      <h3>File fields</h3><div class="deflist" id="defs-item">${rows("item")}</div><button class="btn small" data-add="item">＋ Add file field</button>
      <p class="dim small">Types: text, multiline, number, date, checkbox, dropdown (comma-separated options), link (URL), project (link to another project). Removing a field hides its values; they aren't erased.</p>
      <div class="foot"><button class="btn primary" data-close>Done</button></div>`;
  };
  const m = modal(render(), { wide: true });
  const wire = () => {
    $$("[data-add]", m.el).forEach((b) => (b.onclick = async () => { await api.saveFieldDef({ scope: b.dataset.add, name: "New field", type: "text", sort: S.fieldDefs.length }); S.fieldDefs = await api.fieldDefs(); m.el.innerHTML = render(); wire(); }));
    $$(".def", m.el).forEach((row) => {
      const id = +row.dataset.id;
      const save = debounce(async () => {
        const d = S.fieldDefs.find((x) => x.id === id);
        d.name = $("[data-k=name]", row).value.trim() || d.name;
        d.type = $("[data-k=type]", row).value;
        d.options = $("[data-k=options]", row).value.split(",").map((s) => s.trim()).filter(Boolean);
        $("[data-k=options]", row).disabled = d.type !== "dropdown";
        await api.saveFieldDef(d);
      }, 300);
      $$("input, select", row).forEach((i) => i.addEventListener("input", save));
      $("[data-del]", row).onclick = async () => { await api.deleteFieldDef(id); S.fieldDefs = await api.fieldDefs(); m.el.innerHTML = render(); wire(); };
    });
    $$("[data-close]", m.el).forEach((b) => (b.onclick = () => { m.close(); if (S.tab === "fields") renderProjectFields(); if (S.itemId) renderInspector(); }));
  };
  wire();
}

// ── items ──────────────────────────────────────────────────────
async function loadItems() {
  S.items = await api.listItems(S.projectId);
  const kinds = [...new Set(S.items.map((i) => i.kind))].sort();
  const kf = $("#kind-filter");
  kf.innerHTML = `<option value="">All types</option>` + kinds.map((k) => `<option value="${k}" ${S.kindFilter === k ? "selected" : ""}>${KIND_LABEL[k]?.[1] || k}</option>`).join("");
  renderItems();
  runPending();
}
function visibleItems() {
  const list = S.items.filter((i) => !S.kindFilter || i.kind === S.kindFilter);
  const size = (i) => i.versions[0]?.size || 0;
  const sorters = { name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }), updated: (a, b) => b.updated.localeCompare(a.updated), kind: (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name), size: (a, b) => size(b) - size(a) };
  return list.sort(sorters[S.sort] || sorters.name);
}
function renderItems() {
  const list = visibleItems();
  const grid = $("#items");
  grid.className = "grid " + (S.view === "list" ? "list" : "");
  $("#items-empty").classList.toggle("hidden", S.items.length > 0);
  $("#file-count").textContent = `${list.length} of ${S.items.length} files`;
  grid.innerHTML = list.map((it) => {
    const v = it.versions[0];
    const missing = Array.isArray(v?.meta?.["Missing components"]) && v.meta["Missing components"].length;
    return `<div class="card ${it.id === S.itemId ? "active" : ""}" data-id="${it.id}" draggable="false">
      <div class="thumb">${v?.thumb ? `<img src="${thumbUrl(v.thumb)}?${encodeURIComponent(v.added)}" loading="lazy">` : kindBadge(it.kind)}
        ${it.versions.length > 1 ? `<span class="ver">v${v.version_no}</span>` : ""}${missing ? `<span class="warn" title="Missing referenced components">⚠</span>` : ""}</div>
      <div class="body"><div class="nm" title="${esc(it.name)}">${esc(it.name)}</div>
        <div class="sub"><span class="kind">${KIND_LABEL[it.kind]?.[0] || "FILE"}</span><span>${v ? fmtBytes(v.size) : ""}</span>${S.view === "list" ? `<span>${fmtDate(it.updated)}</span><span>${it.versions.length} version${it.versions.length === 1 ? "" : "s"}</span>` : ""}</div></div></div>`;
  }).join("");
  $$(".card", grid).forEach((c) => {
    c.onclick = () => selectItem(+c.dataset.id);
    c.ondblclick = () => { const it = S.items.find((i) => i.id === +c.dataset.id); if (it?.versions[0]) api.openPath(it.versions[0].relpath); };
  });
}

// ── inspector (only shown while a file is selected) ─────────────
function selectItem(id, versionId = null) {
  S.itemId = id;
  S.versionId = versionId;
  $$("#items .card").forEach((c) => c.classList.toggle("active", +c.dataset.id === id));
  $("#app").classList.toggle("no-insp", !id);
  renderInspector();
}
function metaRows(meta, depth = 0) {
  return Object.entries(meta || {}).filter(([k]) => !k.startsWith("_")).map(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return `<details ${depth === 0 ? "" : "open"}><summary>${esc(k)} (${Object.keys(v).length})</summary><div class="kv nested">${metaRows(v, depth + 1)}</div></details>`;
    if (Array.isArray(v)) v = v.length > 12 ? v.slice(0, 12).join(", ") + ` … (+${v.length - 12})` : v.join(", ");
    if (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v)) v = fmtDate(v);
    if (typeof v === "boolean") v = v ? "yes" : "no";
    return `<div class="k" title="${esc(k)}">${esc(k)}</div><div class="v ${/\d/.test(String(v)) && String(v).length < 24 ? "mono" : ""}">${esc(v)}</div>`;
  }).join("");
}
async function renderInspector() {
  if (S.dispose3d) { S.dispose3d(); S.dispose3d = null; }
  const box = $("#inspector");
  const it = S.items.find((i) => i.id === S.itemId);
  if (!it) { box.innerHTML = ""; return; }
  const latest = it.versions[0];
  const v = it.versions.find((x) => x.id === S.versionId) || latest;
  const isLatest = v.id === latest.id;
  const ext = extOf(v.filename);
  const defs = S.fieldDefs.filter((d) => d.scope === "item");
  const missing = Array.isArray(v.meta?.["Missing components"]) ? v.meta["Missing components"] : [];
  const chips = [...it.versions].reverse().map((x, i, arr) => `<span class="vchip ${x.id === v.id ? "sel" : ""} ${x.id === latest.id ? "latest" : ""}" data-v="${x.id}" title="${fmtDate(x.added)}${x.note ? " · " + esc(x.note) : ""}">v${x.version_no}</span>${i < arr.length - 1 ? '<span class="arrow">→</span>' : ""}`).join("");
  box.innerHTML = `
    <div class="preview" id="preview"><button class="icon-btn insp-close" id="i-close" title="Close preview (Esc)">✕</button>${v.thumb ? `<img src="${thumbUrl(v.thumb)}?${encodeURIComponent(v.added)}">` : kindBadge(it.kind)}</div>
    <div class="insp-body"><div class="insp-a">
    <input class="insp-name" id="i-name" value="${esc(it.name)}" />
    <div class="row small muted"><span class="kind">${KIND_LABEL[it.kind]?.[0]}</span><select id="i-kind" style="width:auto;padding:3px 24px 3px 8px;font-size:12px">${Object.entries(KIND_LABEL).map(([k, [, l]]) => `<option value="${k}" ${it.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select><span class="spacer"></span><span>${fmtBytes(v.size)}</span></div>
    <div class="actions">
      <button class="btn small" id="i-open">Open</button>
      <button class="btn small" id="i-reveal">Show in Explorer</button>
      <button class="btn small" id="i-addver">＋ New version</button>
      <button class="btn small ghost" id="i-reextract" title="Re-read the file's metadata and preview">↻</button>
      <span class="spacer"></span>
      <button class="btn small danger" id="i-delete">Delete file</button>
    </div>
    ${missing.length ? `<div class="warnbox">⚠ Assembly references ${missing.length} component${missing.length === 1 ? "" : "s"} not found in its folder: ${esc(missing.slice(0, 6).join(", "))}${missing.length > 6 ? "…" : ""}</div>` : ""}
    <h3>Versions</h3>
    <div class="vtimeline">${chips}</div>
    <div class="vdetail">
      <div class="row"><b class="mono" style="color:var(--accent-2)">v${v.version_no}</b><span class="fn mono small" title="${esc(v.relpath)}">${esc(v.filename)}</span><span class="spacer"></span><span class="dim small">${fmtDate(v.added)}</span></div>
      <input type="text" class="note" id="v-note" placeholder="What changed in this version?" value="${esc(v.note)}" style="margin-top:6px" />
      <div class="row" style="margin-top:6px">${isLatest ? "" : `<button class="btn small" id="v-open">Open this version</button><button class="btn small" id="v-reveal">Explorer</button>`}<span class="spacer"></span>${it.versions.length > 1 ? `<button class="btn small danger" id="v-del">Delete v${v.version_no}</button>` : ""}</div>
    </div>
    </div><div class="insp-b">
    <h3>Tags</h3><div class="tags" id="i-tags"></div>
    ${defs.length ? `<h3>Fields</h3>${defs.map((d) => `<div class="field-row"><label>${esc(d.name)}</label>${fieldInput(d, it.fields[d.name])}</div>`).join("")}` : ""}
    <h3>Notes</h3><textarea id="i-notes" rows="3" placeholder="Notes about this file…">${esc(it.notes)}</textarea>
    <h3>Extracted data <span class="dim">(read-only${isLatest ? "" : ", v" + v.version_no})</span></h3>
    <div class="kv">
      <div class="k">Modified</div><div class="v">${fmtDate(v.mtime)}</div>
      <div class="k">SHA-1</div><div class="v mono" title="${v.hash}">${v.hash.slice(0, 12)}…</div>
      ${metaRows(v.meta)}
    </div></div></div>`;

  const prev = $("#preview");
  const dark = S.settings.theme !== "light";
  const url = fileUrl(v.relpath);
  const closeBtn = $("#i-close");
  const setPreview = (html) => { prev.innerHTML = html; prev.prepend(closeBtn); };
  if (it.kind === "photo" && ["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext)) setPreview(`<img src="${url}">`);
  else if (it.kind === "video" && ["mp4", "webm", "mov", "m4v"].includes(ext)) setPreview(`<video src="${url}" controls preload="metadata"></video>`);
  else if (viewer.canView3D(ext) || v.meta?._mesh) {
    setPreview(`<div class="viewer"></div><span class="hint">drag to orbit · wheel to zoom</span>`);
    viewer.mount($(".viewer", prev), v.meta?._mesh ? thumbUrl(v.meta._mesh) : url, v.meta?._mesh ? "stl" : ext, dark).then((d) => (S.dispose3d = d)).catch((e) => { console.error("3D preview failed", e); setPreview(v.thumb ? `<img src="${thumbUrl(v.thumb)}">` : kindBadge(it.kind)); toast("3D preview failed: " + e.message, "err"); });
  } else if (ext === "pdf") {
    setPreview(`<canvas></canvas><span class="hint">page 1</span>`);
    viewer.renderPdfPage($("canvas", prev), url, 1, 700).catch(() => {});
  }
  prev.ondblclick = () => api.openPath(v.relpath);
  closeBtn.onclick = () => selectItem(null);

  const saveItem = debounce(async (patch) => { const upd = await api.updateItem(it.id, patch); Object.assign(it, upd, { versions: it.versions }); renderItems(); }, 300);
  $("#i-name").oninput = (e) => saveItem({ name: e.target.value });
  $("#i-kind").onchange = (e) => saveItem({ kind: e.target.value });
  $("#i-notes").oninput = (e) => saveItem({ notes: e.target.value });
  tagEditor($("#i-tags"), it.tags, (tags) => saveItem({ tags }));
  bindFields(box, defs, { ...it.fields }, (f) => saveItem({ fields: f }));
  $("#i-open").onclick = () => api.openPath(latest.relpath).then((err) => err && toast(err, "err"));
  $("#i-reveal").onclick = () => api.revealPath(latest.relpath);
  $("#i-addver").onclick = async () => {
    const files = await api.pickFiles({ title: "Choose the new version of " + it.name });
    if (files.length) await addVersion(it.id, files[0]);
  };
  $("#i-reextract").onclick = async () => { await api.reextract(v.id); await loadItems(); renderInspector(); toast("Re-read " + v.filename); };
  $("#i-delete").onclick = async () => {
    const r = await confirmReason("Delete file", `Delete "${it.name}" and all ${it.versions.length} version${it.versions.length === 1 ? "" : "s"}?`);
    if (!r) return;
    await api.deleteItem(it.id, r);
    await loadItems();
    selectItem(null);
    loadProjects();
  };
  $$(".vchip", box).forEach((c) => (c.onclick = () => selectItem(it.id, +c.dataset.v)));
  $("#v-note").onchange = (e) => { api.updateVersionNote(v.id, e.target.value); v.note = e.target.value; };
  $("#v-open") && ($("#v-open").onclick = () => api.openPath(v.relpath));
  $("#v-reveal") && ($("#v-reveal").onclick = () => api.revealPath(v.relpath));
  $("#v-del") && ($("#v-del").onclick = async () => {
    const r = await confirmReason("Delete version", `Delete v${v.version_no} of "${it.name}" (${v.filename})?`);
    if (!r) return;
    await api.deleteVersion(v.id, r);
    await loadItems();
    selectItem(S.items.find((i) => i.id === it.id) ? it.id : null);
  });
}

// ── adding files ───────────────────────────────────────────────
async function addPaths(projectId, paths) {
  if (!paths.length) return;
  const r = await api.addFiles(projectId, paths);
  progress(null);
  for (const e of r.errors) toast(e, "err");
  if (r.items.length) toast(`Added ${r.items.length} file${r.items.length === 1 ? "" : "s"}`, "ok");
  if (projectId === S.projectId) await loadItems();
  else if (S.page === "home") goHome();
  loadProjects();
  runPending();
}
async function addVersion(itemId, filePath) {
  const it = await api.addVersion(itemId, filePath, "");
  toast(`Added v${it.versions[0].version_no} of ${it.name}`, "ok");
  await loadItems();
  selectItem(itemId);
  runPending();
}
function dropFiles(e, projectId) {
  const paths = [...e.dataTransfer.files].map((f) => api.pathFor(f)).filter(Boolean);
  if (!paths.length) return;
  if (projectId === S.projectId && S.itemId && paths.length === 1 && e.target.closest?.(".card")?.dataset.id === String(S.itemId)) return addVersion(S.itemId, paths[0]);
  addPaths(projectId, paths);
}

let pendingBusy = false;
async function runPending() {
  if (pendingBusy || !S.info?.open) return;
  pendingBusy = true;
  try {
    const list = await api.listPending();
    let n = 0;
    for (const p of list) {
      n++;
      progress({ label: "Generating previews", done: n, total: list.length, current: p.relpath.split(/[\\/]/).pop() });
      const ext = extOf(p.relpath);
      const url = fileUrl(p.relpath);
      try {
        let result = null;
        if (p.pending === "mesh") result = { image: await viewer.renderThumb(p.mesh ? thumbUrl(p.mesh) : url, p.mesh ? "stl" : ext) };
        else if (p.pending === "pdf") result = await viewer.pdfThumbAndText(url);
        else if (p.pending === "video") result = await viewer.videoThumb(url);
        await api.completePending(p.id, result || { meta: { Preview: "unavailable" } });
      } catch (err) {
        await api.completePending(p.id, { meta: { "Preview error": String(err.message || err) } });
      }
    }
    if (list.length) {
      progress(null);
      if (S.projectId) { S.items = await api.listItems(S.projectId); renderItems(); if (S.itemId) renderInspector(); }
      loadProjects();
    }
  } finally {
    pendingBusy = false;
  }
}

// ── search ─────────────────────────────────────────────────────
const doSearch = debounce(async (q) => {
  if (!q.trim()) { if (S.page === "search") goHome(); return; }
  const r = await api.search(q);
  showPage("search");
  $("#title").textContent = `Search: ${q}`;
  $("#page-search").innerHTML = `
    <div class="result-group"><h3>Projects (${r.projects.length})</h3>${r.projects.map((p) => `<div class="result" data-p="${p.id}"><div class="thumb"><span class="dot" style="width:10px;height:10px;border-radius:50%;background:${STATUS[p.status]?.[1]}"></span></div><div><b>${esc(p.name)}</b><div class="dim small">${esc(p.category || "no category")} · ${STATUS[p.status]?.[0]} · ${esc(p.description)}</div></div></div>`).join("") || '<div class="dim small">none</div>'}</div>
    <div class="result-group"><h3>Files (${r.items.length})</h3>${r.items.map((i) => `<div class="result" data-p="${i.project_id}" data-i="${i.id}"><div class="thumb">${i.thumb ? `<img src="${thumbUrl(i.thumb)}">` : kindBadge(i.kind)}</div><div><b>${esc(i.name)}</b><div class="dim small">${esc(i.project_name)} · ${KIND_LABEL[i.kind]?.[1] || i.kind}${i.tags.length ? " · " + esc(i.tags.join(", ")) : ""}</div></div></div>`).join("") || '<div class="dim small">none</div>'}</div>`;
  $$(".result", $("#page-search")).forEach((el) => (el.onclick = () => openProject(+el.dataset.p, el.dataset.i ? +el.dataset.i : null)));
}, 250);

// ── tools (add-ins) ────────────────────────────────────────────
function goTools(addinId = null) {
  showPage("tools");
  $("#title").textContent = "Tools";
  const page = $("#page-tools");
  const addin = ADDINS.find((a) => a.id === addinId);
  if (!addin) {
    page.innerHTML = `<p class="muted small" style="margin:4px 0 12px">Add-ins that work on your library. More can be dropped in later.</p><div class="tools-grid">${ADDINS.map((a) => `<div class="tool-card" data-id="${a.id}"><div class="ico">${a.icon}</div><b>${esc(a.name)}</b><div class="dim small" style="margin-top:4px">${esc(a.blurb)}</div></div>`).join("")}</div>`;
    $$(".tool-card", page).forEach((c) => (c.onclick = () => goTools(c.dataset.id)));
    return;
  }
  $("#title").textContent = "Tools › " + addin.name;
  $("#top-actions").innerHTML = `<button class="btn small" id="tool-back">← All tools</button>`;
  $("#tool-back").onclick = () => goTools();
  page.innerHTML = "";
  addin.render(page, { api, project: S.project && S.projects.find((p) => p.id === S.project.id) ? S.project : null, projects: S.projects, toast, refresh: () => loadProjects() });
}

// ── structure page (folder tree editor) ─────────────────────────
function folderOptions(selected) {
  const opts = [`<option value="" ${!selected ? "selected" : ""}>(library root)</option>`];
  for (const f of S.folders) opts.push(`<option value="${esc(f.path)}" ${f.path === selected ? "selected" : ""}>${esc(f.path.replace(/\//g, " › "))}</option>`);
  opts.push(`<option value="__new__">＋ New folder…</option>`);
  return opts.join("");
}
async function promptFolder(parent) {
  return new Promise((resolve) => {
    const m = modal(`<h2>New folder</h2>
      <div class="field"><label>Inside</label><select id="nf-parent">${folderOptions(parent).replace(/<option value="__new__">.*?<\/option>/, "")}</select></div>
      <div class="field"><label>Folder name</label><input type="text" id="nf-name" placeholder="e.g. 2nd Bedroom" /></div>
      <p class="dim small">You can also type a path like <span class="mono">Furniture/2nd Bedroom</span> to make several levels at once.</p>
      <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="nf-ok">Create</button></div>`);
    $("[data-close]", m.el).addEventListener("click", () => resolve(null));
    m.root.addEventListener("click", (e) => { if (e.target === m.root) resolve(null); });
    const ok = async () => {
      const name = $("#nf-name", m.el).value.trim();
      if (!name) return $("#nf-name", m.el).focus();
      try {
        const p = await api.createFolder($("#nf-parent", m.el).value, name);
        m.close();
        await loadProjects();
        resolve(p);
      } catch (err) { toast(err.message, "err"); }
    };
    $("#nf-ok", m.el).onclick = ok;
    m.el.onkeydown = (e) => { if (e.key === "Enter") ok(); };
  });
}
// Wire a <select> built by folderOptions so "New folder…" opens the prompt.
function bindFolderSelect(sel, onChange) {
  let prev = sel.value;
  sel.onchange = async () => {
    if (sel.value === "__new__") {
      const p = await promptFolder(prev);
      sel.innerHTML = folderOptions(p ?? prev);
      sel.value = p ?? prev;
      if (p) { prev = p; onChange(p); }
      return;
    }
    prev = sel.value;
    onChange(sel.value);
  };
}

function structTreeHtml() {
  const kids = (parent) => S.folders.filter((f) => f.parent === parent && f.path !== parent).sort((a, b) => a.name.localeCompare(b.name));
  const projs = (cat) => S.projects.filter((p) => (p.category || "") === cat).sort((a, b) => a.name.localeCompare(b.name));
  const node = (folder) => {
    const key = folder.path;
    return `<div class="st-folder ${S.collapsed.has("st:" + key) ? "collapsed" : ""} ${S.structSel === key ? "sel" : ""}" data-path="${esc(key)}">
      <div class="st-row st-fhead" draggable="true" data-folder="${esc(key)}"><span class="car">▼</span><span class="fico">▰</span><span class="nm">${esc(folder.name)}</span><span class="cnt">${folder.projectsDeep}</span></div>
      <div class="st-kids">${kids(key).map(node).join("")}${projs(key).map(leaf).join("")}</div></div>`;
  };
  const leaf = (p) => `<div class="st-row st-proj ${S.structSel === "p:" + p.id ? "sel" : ""}" draggable="true" data-project="${p.id}"><span class="dot" style="background:${STATUS[p.status]?.[1]}"></span><span class="nm">${esc(p.name)}</span><span class="cnt">${p.item_count}</span></div>`;
  return `<div class="st-root st-fhead st-row ${S.structSel === "" ? "sel" : ""}" data-folder=""><span class="fico">⌂</span><span class="nm">Library</span></div>
    <div class="st-kids">${kids("").map(node).join("")}${projs("").map(leaf).join("")}</div>`;
}

async function goStructure(sel = S.structSel ?? "") {
  showPage("structure");
  $("#title").textContent = "Structure";
  S.structSel = sel;
  $("#top-actions").innerHTML = `<button class="btn small" id="st-new">＋ New folder</button>`;
  $("#st-new").onclick = async () => { const p = await promptFolder(typeof S.structSel === "string" && !S.structSel.startsWith("p:") ? S.structSel : ""); if (p) goStructure(p); };
  const page = $("#page-structure");
  page.innerHTML = `<div class="struct">
    <div class="st-tree" id="st-tree">${structTreeHtml()}</div>
    <div class="st-info" id="st-info"></div></div>`;
  const tree = $("#st-tree");
  $$(".st-fhead .car", tree).forEach((c) => (c.onclick = (e) => { e.stopPropagation(); const el = c.closest(".st-folder"); const k = "st:" + el.dataset.path; S.collapsed.has(k) ? S.collapsed.delete(k) : S.collapsed.add(k); el.classList.toggle("collapsed"); }));
  $$(".st-fhead", tree).forEach((h) => (h.onclick = () => goStructure(h.dataset.folder)));
  $$(".st-proj", tree).forEach((h) => { h.onclick = () => goStructure("p:" + h.dataset.project); h.ondblclick = () => openProject(+h.dataset.project); });
  // drag & drop: projects and folders onto folders (or the root)
  $$("[draggable]", tree).forEach((el) => (el.ondragstart = (e) => {
    e.dataTransfer.setData("text/pv", el.dataset.project ? "p:" + el.dataset.project : "f:" + el.dataset.folder);
    e.dataTransfer.effectAllowed = "move";
  }));
  $$(".st-fhead", tree).forEach((h) => {
    h.ondragover = (e) => { if ([...e.dataTransfer.types].includes("text/pv")) { e.preventDefault(); h.classList.add("drop-target"); } };
    h.ondragleave = () => h.classList.remove("drop-target");
    h.ondrop = async (e) => {
      e.preventDefault(); h.classList.remove("drop-target");
      const data = e.dataTransfer.getData("text/pv");
      const target = h.dataset.folder;
      try {
        if (data.startsWith("p:")) await api.moveProject(+data.slice(2), target);
        else if (data.startsWith("f:")) { const from = data.slice(2); if (from === target) return; await api.moveFolder(from, (target ? target + "/" : "") + from.split("/").pop()); }
        await loadProjects();
        goStructure(target);
        toast("Moved", "ok");
      } catch (err) { toast(err.message, "err"); }
    };
  });
  renderStructInfo();
}

async function renderStructInfo() {
  const box = $("#st-info");
  const sel = S.structSel ?? "";
  if (typeof sel === "string" && sel.startsWith("p:")) {
    const p = S.projects.find((x) => x.id === +sel.slice(2));
    if (!p) return (box.innerHTML = "");
    box.innerHTML = `<div class="card-sec"><h2>${esc(p.name)}</h2>
      <div class="kv"><div class="k">In folder</div><div class="v">${esc(p.category ? p.category.replace(/\//g, " › ") : "(library root)")}</div>
        <div class="k">On disk</div><div class="v mono">${esc(S.info.path + "\\" + p.folder)}</div>
        <div class="k">Status</div><div class="v">${STATUS[p.status]?.[0]} · ${p.progress}%</div><div class="k">Files</div><div class="v">${p.item_count}</div></div>
      <div class="field" style="margin-top:12px"><label>Move to folder</label><select id="st-move">${folderOptions(p.category)}</select></div>
      <div class="row"><button class="btn primary small" id="st-open">Open project</button></div></div>`;
    bindFolderSelect($("#st-move", box), async (cat) => { await api.moveProject(p.id, cat); await loadProjects(); goStructure("p:" + p.id); toast("Moved", "ok"); });
    $("#st-open", box).onclick = () => openProject(p.id);
    return;
  }
  const info = await api.folderInfo(sel);
  const isRoot = !sel;
  const legend = Object.entries(STATUS).filter(([k]) => info.byStatus[k]).map(([k, [l, c]]) => `<span><span class="dot" style="background:${c}"></span>${l} ${info.byStatus[k]}</span>`).join("");
  box.innerHTML = `<div class="card-sec">
    <div class="row"><h2 style="margin:0">${isRoot ? "Library root" : esc(info.path.replace(/\//g, " › "))}</h2><span class="spacer"></span>
      ${isRoot ? "" : `<button class="btn small" id="st-rename">Rename</button><button class="btn small" id="st-sub">＋ Sub-folder</button><button class="btn small danger" id="st-del" ${info.projects.length ? "disabled title='Folder is not empty'" : ""}>Delete</button>`}</div>
    <div class="kv" style="margin-top:10px">
      <div class="k">On disk</div><div class="v mono">${esc(info.disk)}</div>
      <div class="k">On NAS</div><div class="v mono">${esc(S.settings.nasPath ? S.settings.nasPath + (sel ? "\\" + sel.replace(/\//g, "\\") : "") : "(no NAS path set)")}</div>
      <div class="k">Projects</div><div class="v">${info.projects.length} (including sub-folders)</div>
      <div class="k">Files</div><div class="v">${info.files} · ${fmtBytes(info.bytes)}</div>
      ${legend ? `<div class="k">Status</div><div class="v legend">${legend}</div>` : ""}</div>
    ${isRoot ? "" : `<h3>Folder notes</h3><textarea id="st-notes" rows="3" placeholder="What goes in this folder…">${esc(info.notes)}</textarea>`}
    <h3>Projects here</h3>
    <div class="st-plist">${info.projects.map((p) => `<div class="result" data-p="${p.id}"><span class="dot" style="width:9px;height:9px;border-radius:50%;background:${STATUS[p.status]?.[1]};flex-shrink:0"></span><div><b>${esc(p.name)}</b><div class="dim small">${esc(p.category && p.category !== sel ? p.category.slice(sel ? sel.length + 1 : 0).replace(/\//g, " › ") + " · " : "")}${p.progress}% · ${fmtDate(p.updated)}</div></div></div>`).join("") || '<div class="dim small">No projects in this folder yet. Drag one here from the tree, or create one and pick this folder.</div>'}</div>
    <div class="row" style="margin-top:12px"><button class="btn small" id="st-newproj">＋ New project here</button><button class="btn small" id="st-explorer">Show in Explorer</button></div>
  </div>
  <p class="dim small">Drag projects or folders in the tree to move them. Renaming or moving a folder moves it on disk too; every file path is updated. Files always live inside a project, never loose in a folder.</p>`;
  $$(".result", box).forEach((r) => (r.onclick = () => openProject(+r.dataset.p)));
  $("#st-newproj", box).onclick = () => newProject(sel);
  $("#st-explorer", box).onclick = () => api.openPath(sel.replace(/\//g, "\\"));
  if (!isRoot) {
    $("#st-notes", box).oninput = debounce(() => api.folderNotes(sel, $("#st-notes", box).value), 400);
    $("#st-sub", box).onclick = async () => { const p = await promptFolder(sel); if (p) goStructure(p); };
    $("#st-rename", box).onclick = () => {
      const m = modal(`<h2>Rename folder</h2><div class="field"><label>Name</label><input type="text" id="rn" value="${esc(info.path.split("/").pop())}" /></div><div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="rn-ok">Rename</button></div>`);
      const ok = async () => {
        const name = $("#rn", m.el).value.trim();
        if (!name) return;
        const parent = sel.includes("/") ? sel.slice(0, sel.lastIndexOf("/")) + "/" : "";
        try { const np = await api.moveFolder(sel, parent + name); m.close(); await loadProjects(); goStructure(np); toast("Renamed", "ok"); } catch (err) { toast(err.message, "err"); }
      };
      $("#rn-ok", m.el).onclick = ok;
      m.el.onkeydown = (e) => { if (e.key === "Enter") ok(); };
    };
    $("#st-del", box).onclick = async () => {
      try { await api.deleteFolder(sel); await loadProjects(); goStructure(sel.includes("/") ? sel.slice(0, sel.lastIndexOf("/")) : ""); toast("Folder deleted", "ok"); } catch (err) { toast(err.message, "err"); }
    };
  }
}

// ── intake page (dump files, get sorted projects) ───────────────
S.intake = { plan: null, opts: { split: true, sortIntoSubdirs: false, skipDuplicates: true }, sources: [], fromWatch: false };
S.watch = { path: "", count: 0, sources: [] };
async function intakeFromWatch() {
  S.intake.fromWatch = true;
  await intakePlan(S.watch.sources);
  goIntake();
}

async function goIntake() {
  showPage("intake");
  $("#title").textContent = "Intake";
  renderIntake();
}

async function intakePlan(sources) {
  if (!S.watch.sources.includes(sources[0])) S.intake.fromWatch = false;
  S.intake.sources = sources;
  progress({ label: "Scanning", done: 0, total: 0 });
  try {
    S.intake.plan = await api.intakePlan(sources, S.intake.opts);
  } catch (err) {
    toast("Scan failed: " + err.message, "err");
  }
  progress(null);
  renderIntake();
}

function renderIntake() {
  const page = $("#page-intake");
  const P = S.intake.plan;
  const o = S.intake.opts;
  if (!P) {
    page.innerHTML = `<div class="intake-drop" id="in-drop">
      <div class="qi" style="width:52px;height:52px;font-size:26px;margin:0 auto 10px">⇩</div>
      <h2>Drop a project here</h2>
      <p class="muted">Drop a folder, a bunch of files, or a whole tree from your NAS. ProjectVault works out the projects, groups versions, sorts the files, and shows you the plan before anything is copied.</p>
      <div class="row" style="justify-content:center"><button class="btn primary" id="in-folder">Choose folder…</button><button class="btn" id="in-files">Choose files…</button></div>
      <div class="intake-opts">
        <label><input type="checkbox" id="in-split" ${o.split ? "checked" : ""}> Split sub-folders that look like their own project</label>
        <label><input type="checkbox" id="in-sort" ${o.sortIntoSubdirs ? "checked" : ""}> Sort photos, docs and print files into sub-folders (CAD stays at the top)</label>
        <label><input type="checkbox" id="in-dupes" ${o.skipDuplicates ? "checked" : ""}> Skip files already in the library (same content)</label>
      </div>
      <p class="dim small">How it decides: a folder with CAD or mesh files directly inside it is a project. <span class="mono">Bracket v1 / v2 / (3) / rev B</span> become one file with versions. Thumbs.db, lock files and empty files are skipped. Names and destination folders are guesses; fix them on the next screen.</p>
    </div>`;
    const dz = $("#in-drop");
    dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("over"); };
    dz.ondragleave = (e) => { if (!dz.contains(e.relatedTarget)) dz.classList.remove("over"); };
    dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("over"); const paths = [...e.dataTransfer.files].map((f) => api.pathFor(f)).filter(Boolean); if (paths.length) intakePlan(paths); };
    $("#in-folder").onclick = async () => { const f = await api.pickFolder({ title: "Choose a folder to import" }); if (f) intakePlan([f]); };
    $("#in-files").onclick = async () => { const f = await api.pickFiles({ title: "Choose files to import" }); if (f.length) intakePlan(f); };
    $("#in-split").onchange = (e) => (o.split = e.target.checked);
    $("#in-sort").onchange = (e) => (o.sortIntoSubdirs = e.target.checked);
    $("#in-dupes").onchange = (e) => (o.skipDuplicates = e.target.checked);
    return;
  }
  const inc = P.projects.filter((p) => p.include);
  const files = inc.reduce((n, p) => n + p.items.filter((i) => i.include).length, 0);
  const versions = inc.reduce((n, p) => n + p.items.filter((i) => i.include).reduce((m, i) => m + i.versions.length, 0), 0);
  page.innerHTML = `<div class="intake-head row">
      <div><b>${inc.length} project${inc.length === 1 ? "" : "s"}</b> · ${files} files · ${versions} versions${P.skipped.length ? ` · <span class="dim">${P.skipped.length} skipped</span>` : ""}</div>
      <span class="spacer"></span>
      <button class="btn small" id="in-rescan">Re-scan</button><button class="btn small" id="in-back">Start over</button>
      <button class="btn primary" id="in-go" ${inc.length ? "" : "disabled"}>Import ${inc.length} project${inc.length === 1 ? "" : "s"}</button></div>
    <div class="intake-list">${P.projects.map(intakeProjectCard).join("")}</div>
    ${P.skipped.length ? `<details class="card-sec" style="margin-top:10px"><summary class="small">Skipped (${P.skipped.length})</summary><div class="report" style="margin-top:6px">${P.skipped.map((s) => esc(s.rel) + "  —  " + esc(s.reason)).join("\n")}</div></details>` : ""}`;
  $("#in-back").onclick = () => { S.intake.plan = null; renderIntake(); };
  $("#in-rescan").onclick = () => intakePlan(S.intake.sources);
  $("#in-go").onclick = intakeRun;
  $$(".in-proj", page).forEach((card) => {
    const p = P.projects.find((x) => x.id === +card.dataset.id);
    $("[data-inc]", card).onchange = (e) => { p.include = e.target.checked; renderIntake(); };
    $("[data-name]", card).oninput = (e) => (p.name = e.target.value);
    bindFolderSelect($("[data-folder]", card), (v) => (p.folder = v));
    $("[data-status]", card).onchange = (e) => (p.status = e.target.value);
    $("[data-merge]", card).onchange = (e) => {
      const target = P.projects.find((x) => x.id === +e.target.value);
      if (!target) return;
      target.items.push(...p.items);
      P.projects.splice(P.projects.indexOf(p), 1);
      target.fileCount += p.fileCount; target.bytes += p.bytes;
      renderIntake();
    };
    $$("[data-item]", card).forEach((cb) => (cb.onchange = (e) => { p.items[+cb.dataset.item].include = e.target.checked; }));
    $("[data-toggle]", card).onclick = () => card.classList.toggle("open");
  });
}

function intakeProjectCard(p) {
  const P = S.intake.plan;
  const kinds = Object.entries(p.kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span class="pill" style="padding:1px 7px"><span class="kind">${KIND_LABEL[k]?.[0] || k}</span>${n}</span>`).join(" ");
  const others = P.projects.filter((x) => x.id !== p.id);
  return `<div class="in-proj ${p.include ? "" : "off"}" data-id="${p.id}">
    <div class="in-row">
      <input type="checkbox" data-inc ${p.include ? "checked" : ""} style="width:auto" />
      <input type="text" data-name value="${esc(p.name)}" class="in-name" />
      <select data-folder style="width:220px">${folderOptions(p.folder)}</select>
      <select data-status style="width:130px">${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}" ${p.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select data-merge style="width:150px" title="Merge this into another proposed project"><option value="">Merge into…</option>${others.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select>
      <button class="icon-btn" data-toggle title="Show files">▾</button>
    </div>
    <div class="in-sub dim small"><span class="mono">${esc(p.source || "dropped files")}</span> · ${p.fileCount} files · ${fmtBytes(p.bytes)} · newest ${fmtDate(p.newest)} · ${kinds}</div>
    <div class="in-files">${p.items.map((it, i) => `<label class="in-file"><input type="checkbox" data-item="${i}" ${it.include ? "checked" : ""} style="width:auto" /><span class="kind">${KIND_LABEL[it.kind]?.[0] || "FILE"}</span><span class="nm">${esc(it.subdir ? it.subdir + "/" : "")}${esc(it.name)}</span>${it.versions.length > 1 ? `<span class="vchip small" style="padding:1px 8px">${it.versions.length} versions: ${esc(it.versions.map((v) => v.name).join(" → "))}</span>` : ""}<span class="spacer"></span><span class="dim">${fmtBytes(it.versions.reduce((n, v) => n + v.size, 0))}</span></label>`).join("")}</div>
  </div>`;
}

async function intakeRun() {
  const P = S.intake.plan;
  const btn = $("#in-go");
  btn.disabled = true;
  try {
    const r = await api.intakeRun(P.projects, { skipDuplicates: S.intake.opts.skipDuplicates, fromWatch: S.intake.fromWatch });
    progress(null);
    await loadProjects();
    const m = modal(`<h2>Import finished</h2><div class="kv"><div class="k">Projects</div><div class="v">${r.projects}</div><div class="k">Files</div><div class="v">${r.files}</div><div class="k">Versions</div><div class="v">${r.versions}</div><div class="k">Duplicates skipped</div><div class="v">${r.duplicates}</div></div>
      ${r.errors.length ? `<div class="report">${r.errors.map(esc).join("\n")}</div>` : ""}
      <div class="foot"><button class="btn primary" data-close>Done</button></div>`);
    $("[data-close]", m.el).addEventListener("click", () => { S.intake.plan = null; goStructure(); });
    runPending();
  } catch (err) {
    toast("Import failed: " + err.message, "err");
    btn.disabled = false;
  }
}

// ── code projects page ──────────────────────────────────────────
S.code = { list: null, sort: "name", dir: 1, filter: "", stack: "", sel: new Set(), open: null };
const CODE_STATE = { never: ["Never backed up", "bad-badge"], changed: ["Changed since backup", "warn-badge"], current: ["Up to date", "ok-badge"] };

async function goCode(rescan = false) {
  showPage("code");
  $("#title").textContent = "Code";
  $("#top-actions").innerHTML = `<button class="btn small" id="cd-rescan">Re-scan</button><button class="btn small primary" id="cd-all">Back up all changed</button>`;
  $("#cd-rescan").onclick = () => goCode(true);
  $("#cd-all").onclick = () => codeBackup(S.code.list.filter((p) => p.state !== "current").map((p) => p.name));
  if (!S.code.list || rescan) {
    $("#page-code").innerHTML = `<div class="empty">Scanning ${esc(S.settings.codeRoot || "C:\\Project Folder")}…</div>`;
    try {
      S.code.list = await api.codeScan();
    } catch (err) {
      progress(null);
      $("#page-code").innerHTML = `<div class="empty">${esc(err.message)}<br><br>Set the code folder under Settings.</div>`;
      return;
    }
    progress(null);
  }
  renderCode();
}

function codeRows() {
  const C = S.code;
  let list = C.list.filter((p) => (!C.stack || p.stack === C.stack) && (!C.filter || (p.name + " " + p.description + " " + (p.git.remote || "")).toLowerCase().includes(C.filter.toLowerCase())));
  const key = { name: (p) => p.name.toLowerCase(), stack: (p) => p.stack, version: (p) => p.version, commit: (p) => p.git.commitDate || "", modified: (p) => p.modified, size: (p) => p.bytes, state: (p) => ["never", "changed", "current"].indexOf(p.state), git: (p) => (p.git.repo ? (p.git.github ? 2 : 1) : 0), dirty: (p) => (p.git.dirty || 0) + (p.git.unpushed || 0) }[C.sort];
  return list.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * C.dir);
}

function renderCode() {
  const C = S.code;
  const page = $("#page-code");
  const all = C.list;
  const rows = codeRows();
  const stacks = [...new Set(all.map((p) => p.stack))].sort();
  const count = (s) => all.filter((p) => p.state === s).length;
  const noRemote = all.filter((p) => !p.git.repo || !p.git.remote).length;
  const th = (k, label, w) => `<th data-sort="${k}" style="${w ? "width:" + w + "px" : ""}">${label}${C.sort === k ? (C.dir > 0 ? " ▲" : " ▼") : ""}</th>`;
  page.innerHTML = `
    <div class="tiles">
      <div class="tile"><div class="v">${all.length}</div><div class="k">code projects</div></div>
      <div class="tile"><div class="v ${count("current") === all.length ? "ok-badge" : ""}">${count("current")}</div><div class="k">backed up and current</div></div>
      <div class="tile"><div class="v ${count("changed") ? "warn-badge" : ""}">${count("changed")}</div><div class="k">changed since backup</div></div>
      <div class="tile"><div class="v ${count("never") ? "bad-badge" : ""}">${count("never")}</div><div class="k">never backed up</div></div>
      <div class="tile"><div class="v ${noRemote ? "warn-badge" : ""}">${noRemote}</div><div class="k">not on GitHub or any remote</div></div>
      <div class="tile"><div class="v">${fmtBytes(all.reduce((n, p) => n + p.bytes, 0))}</div><div class="k">source size, without rebuildable folders</div></div>
    </div>
    <div class="toolbar">
      <input type="text" id="cd-filter" placeholder="Filter by name, description or remote…" value="${esc(C.filter)}" style="max-width:320px" />
      <select id="cd-stack" style="width:auto"><option value="">All stacks</option>${stacks.map((s) => `<option ${C.stack === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
      <span class="spacer"></span>
      <span class="muted small">${rows.length} shown · ${C.sel.size} selected</span>
      <button class="btn" id="cd-sel" ${C.sel.size ? "" : "disabled"}>Back up selected</button>
    </div>
    <div class="bom-wrap"><table class="bom code"><thead><tr><th style="width:28px"><input type="checkbox" id="cd-allbox" style="width:auto" ${rows.length && rows.every((p) => C.sel.has(p.name)) ? "checked" : ""}></th>
      ${th("name", "Project")}${th("stack", "Stack", 90)}${th("version", "Version", 80)}${th("git", "Git", 110)}${th("dirty", "Uncommitted / unpushed", 150)}${th("commit", "Last commit", 150)}${th("size", "Size", 90)}${th("state", "Backup", 170)}</tr></thead>
      <tbody>${rows.map((p) => {
        const g = p.git;
        const gitCell = !g.repo ? '<span class="warn-badge">no git</span>' : !g.available ? "git unavailable" : g.github ? "GitHub" : g.remote ? "other remote" : '<span class="warn-badge">local only</span>';
        const dirty = !g.repo || !g.available ? "-" : `${g.dirty ? `<span class="warn-badge">${g.dirty} uncommitted</span>` : "clean"}${g.unpushed ? ` · <span class="warn-badge">${g.unpushed} unpushed</span>` : ""}`;
        return `<tr data-name="${esc(p.name)}" class="${C.open === p.name ? "sel" : ""}"><td><input type="checkbox" data-sel style="width:auto" ${C.sel.has(p.name) ? "checked" : ""}></td>
          <td><b>${esc(p.name)}</b>${p.description ? `<div class="dim small ell">${esc(p.description)}</div>` : ""}</td><td><span class="kind">${esc(p.stack)}</span></td><td class="mono">${esc(p.version || g.tag || "")}</td>
          <td>${gitCell}</td><td>${dirty}</td><td class="small">${g.commitDate ? fmtDate(g.commitDate) : fmtDate(p.modified)}</td><td class="mono">${fmtBytes(p.bytes)}</td>
          <td><span class="${CODE_STATE[p.state][1]}">${CODE_STATE[p.state][0]}</span>${p.backup ? `<div class="dim small">${fmtDate(p.backup.finished)}</div>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>
    <div id="cd-detail"></div>
    <p class="dim small">Copies go to <span class="mono">${esc(S.info.path)}\\_Code Projects\\&lt;project&gt;</span> and travel to the NAS with the normal Backup. Each copy holds the working files plus the full git history as one bundle file. Folders that can be rebuilt (node_modules, dist, build, virtual environments, caches) are left out. Nothing in the source folder is changed.</p>`;
  $("#cd-filter").oninput = debounce((e) => { C.filter = e.target.value; renderCode(); const i = $("#cd-filter"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250);
  $("#cd-stack").onchange = (e) => { C.stack = e.target.value; renderCode(); };
  $("#cd-sel").onclick = () => codeBackup([...C.sel]);
  $("#cd-allbox").onchange = (e) => { for (const p of rows) e.target.checked ? C.sel.add(p.name) : C.sel.delete(p.name); renderCode(); };
  $$("th[data-sort]", page).forEach((h) => (h.onclick = () => { if (C.sort === h.dataset.sort) C.dir = -C.dir; else { C.sort = h.dataset.sort; C.dir = 1; } renderCode(); }));
  $$("tr[data-name]", page).forEach((tr) => {
    const name = tr.dataset.name;
    $("[data-sel]", tr).onclick = (e) => { e.stopPropagation(); e.target.checked ? C.sel.add(name) : C.sel.delete(name); renderCode(); };
    tr.onclick = () => { C.open = C.open === name ? null : name; renderCode(); };
    tr.ondblclick = () => goBrowse(name);
  });
  if (C.open) renderCodeDetail(all.find((p) => p.name === C.open));
}

async function renderCodeDetail(p) {
  if (!p) return;
  const d = await api.codeDetail(p.name);
  const g = p.git;
  $("#cd-detail").innerHTML = `<div class="card-sec" style="margin-top:12px">
    <div class="row"><h2 style="margin:0">${esc(p.name)}</h2><span class="spacer"></span>
      <button class="btn small primary" id="cdd-browse">Browse files</button><button class="btn small" id="cdd-rel">Releases</button><button class="btn small" id="cdd-backup">Back up now</button><button class="btn small" id="cdd-src">Open source folder</button><button class="btn small" id="cdd-dest" ${p.backup ? "" : "disabled"}>Open backup copy</button>${g.github ? `<button class="btn small" id="cdd-gh">Open on GitHub</button>` : ""}</div>
    <div class="code-detail">
      <div class="kv">
        <div class="k">Source</div><div class="v mono">${esc(p.path)}</div>
        <div class="k">Backup copy</div><div class="v mono">${esc(p.dest)}</div>
        <div class="k">Remote</div><div class="v mono">${esc(g.remote || (g.repo ? "none (local repository only)" : "not a git repository"))}</div>
        <div class="k">Branch and commit</div><div class="v">${g.repo && g.available ? `${esc(g.branch)} · <span class="mono">${esc((g.commit || "").slice(0, 8))}</span> · ${esc(g.subject || "")}` : "-"}</div>
        <div class="k">Files</div><div class="v">${p.files} · ${fmtBytes(p.bytes)}</div>
        <div class="k">Left out</div><div class="v">${p.skipped.length ? esc(p.skipped.join(", ")) : "nothing"}</div>
        <div class="k">Last backup</div><div class="v">${p.backup ? `${fmtDate(p.backup.finished)} · ${p.backup.files} files${p.backup.bundle ? " · git history bundle included" : ""}` : "never"}</div>
      </div>
      <div><h3 style="margin-top:0">Recent commits</h3><div class="report" style="max-height:170px">${d.log.length ? d.log.map((l) => esc(l.join("  "))).join("\n") : "No git history."}</div></div>
      <div><h3 style="margin-top:0">Top level</h3><div class="report" style="max-height:170px">${d.top.map((t) => esc((t.dir ? "▸ " : "  ") + t.name + (t.skipped ? "   (left out)" : ""))).join("\n")}</div></div>
    </div></div>`;
  $("#cdd-backup").onclick = () => codeBackup([p.name]);
  $("#cdd-browse").onclick = () => goBrowse(p.name);
  $("#cdd-rel").onclick = () => { S.browse.mode = "releases"; goBrowse(p.name, "source", true); };
  $("#cdd-src").onclick = () => api.codeOpen("source", p.name);
  $("#cdd-dest").onclick = () => api.codeOpen("backup", p.name);
  if (g.github) $("#cdd-gh").onclick = () => api.openExternal(g.remote.replace(/\.git$/, "").replace(/^git@github\.com:/, "https://github.com/"));
}

async function codeBackup(names) {
  if (!names.length) return toast("Everything is already backed up");
  try {
    const reports = await api.codeBackup(names);
    progress(null);
    const copied = reports.reduce((n, r) => n + r.copied, 0);
    const errors = reports.flatMap((r) => r.errors.map((e) => r.name + ": " + e));
    toast(`Backed up ${reports.length} project${reports.length === 1 ? "" : "s"}, ${copied} file${copied === 1 ? "" : "s"} copied`, errors.length ? "err" : "ok");
    if (errors.length) modal(`<h2>Backup finished with errors</h2><div class="report">${errors.slice(0, 200).map(esc).join("\n")}</div><div class="foot"><button class="btn" data-close>Close</button></div>`, { wide: true });
    S.code.sel.clear();
    await goCode(true);
  } catch (err) {
    progress(null);
    toast("Code backup failed: " + err.message, "err");
  }
}

// ── code file browser ───────────────────────────────────────────
const BROWSE_IMG = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"]);
const BROWSE_VIDEO = new Set(["mp4", "webm", "mov", "m4v"]);
S.browse = { name: "", which: "source", open: new Set([""]), cache: {}, file: null, dispose: null };

async function goBrowse(name, which = "source", keepMode = false) {
  const B = S.browse;
  if (B.dispose) { B.dispose(); B.dispose = null; }
  Object.assign(B, { name, which, open: new Set([""]), cache: {}, file: null, mode: keepMode ? B.mode : "files" });
  showPage("browse");
  $("#title").textContent = "Code › " + name;
  const p = (S.code.list || []).find((x) => x.name === name);
  $("#top-actions").innerHTML = `<button class="btn small" id="br-back">← Code</button>
    <div class="seg"><button data-w="source" class="${which === "source" ? "active" : ""}">Source folder</button><button data-w="backup" class="${which === "backup" ? "active" : ""}" ${p && !p.backup ? "disabled" : ""}>Backup copy</button></div>
    <div class="seg" id="br-mode"><button data-m="files" class="${B.mode !== "releases" ? "active" : ""}">Files</button><button data-m="releases" class="${B.mode === "releases" ? "active" : ""}">Releases</button></div>
    <button class="btn small" id="br-explorer">Open in Explorer</button>`;
  $$("#br-mode button").forEach((b) => (b.onclick = () => { B.mode = b.dataset.m; goBrowse(name, B.which, true); }));
  $("#br-back").onclick = () => goCode();
  $("#br-explorer").onclick = () => api.codeOpen(B.which, name);
  $$("#top-actions .seg button[data-w]").forEach((b) => (b.onclick = () => goBrowse(name, b.dataset.w, true)));
  if (B.mode === "releases") return renderReleases();
  $("#page-browse").innerHTML = `<div class="browse"><div class="br-tree" id="br-tree"></div><div class="br-view" id="br-view"><div class="empty">Pick a file on the left to look at it here.<br>Folders marked <span class="dim">left out</span> are not part of the backup copy because they can be rebuilt.</div></div></div>`;
  await browseLoad("");
  renderBrowseTree();
}

function mdLite(text) {
  // small, safe Markdown: headings, bullets, bold, inline code
  const inl = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, '<span class="mono">$1</span>');
  let html = "", inList = false;
  for (const ln of text.split("\n")) {
    const b = /^\s*[-*]\s+(.*)/.exec(ln);
    if (b) { if (!inList) { html += "<ul>"; inList = true; } html += "<li>" + inl(b[1]) + "</li>"; continue; }
    if (inList && /^\s{2,}\S/.test(ln)) { html = html.replace(/<\/li>$/, " " + inl(ln.trim()) + "</li>"); continue; }
    if (inList) { html += "</ul>"; inList = false; }
    const h = /^#{3,}\s+(.*)/.exec(ln);
    if (h) html += "<h4>" + inl(h[1]) + "</h4>";
    else if (ln.trim()) html += "<p>" + inl(ln.trim()) + "</p>";
  }
  return html + (inList ? "</ul>" : "");
}

async function renderReleases() {
  const B = S.browse;
  const page = $("#page-browse");
  page.innerHTML = `<div class="empty">Reading releases…</div>`;
  let r;
  try {
    r = await api.codeReleases(B.which, B.name);
  } catch (err) {
    page.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  const A = B.which === "source" ? await api.codeAssets(B.name).catch(() => ({ ok: false, reason: "" })) : { ok: false, reason: "" };
  if (!A.ok && /no GitHub remote/.test(A.reason || "")) A.reason = "";
  const gh = A.slug ? "https://github.com/" + A.slug : "";
  const assetRows = (tag) => {
    const list = (A.ok && A.byTag[tag]) || [];
    if (!list.length) return "";
    return `<div class="rel-assets"><h4>Downloads</h4>${list.map((a, i) => `<div class="rel-asset" data-tag="${esc(tag)}" data-i="${i}"><span class="kind">${esc(extOf(a.name).toUpperCase() || "FILE")}</span><span class="nm mono">${esc(a.name)}</span><span class="dim small">${fmtBytes(a.size)} · ${a.downloads} download${a.downloads === 1 ? "" : "s"}</span><span class="spacer"></span>${a.saved ? `<span class="ok-badge small">saved in backup</span><button class="btn small" data-act="show">Show file</button>` : `<button class="btn small primary" data-act="get">Download</button>`}<button class="btn small" data-act="web">Open link</button></div>`).join("")}</div>`;
  };
  const block = (title, sub, notes, commits, tag) => `<div class="card-sec rel">
      <div class="row"><h2 style="margin:0">${title}</h2><span class="dim small">${sub}</span><span class="spacer"></span>${tag && gh ? `<button class="btn small" data-gh="${esc(tag)}">Release page</button>` : ""}</div>
      ${notes ? `<div class="rel-notes">${mdLite(notes)}</div>` : ""}
      ${commits.length ? `<details ${notes ? "" : "open"}><summary class="small dim">${commits.length} commit${commits.length === 1 ? "" : "s"}${notes ? "" : " (no change log entry for this version)"}</summary><ul class="rel-commits">${commits.map((c) => "<li>" + esc(c) + "</li>").join("")}</ul></details>` : ""}
      ${!notes && !commits.length ? '<div class="dim small">No notes recorded.</div>' : ""}${tag ? assetRows(tag) : ""}</div>`;
  const un = r.unreleased.notes || r.unreleased.commits.length ? block("Unreleased", "work since the last release", r.unreleased.notes, r.unreleased.commits, "") : "";
  const list = r.releases.map((x) => block(esc(x.tag || x.version), [x.date ? fmtDate(x.date).replace(/, \d+:\d+.*/, "") : "", x.hash ? `<span class="mono">${esc(x.hash)}</span>` : "not tagged in git"].filter(Boolean).join(" · "), x.notes, x.commits, x.tag)).join("");
  page.innerHTML = `<div class="rel-wrap">
    <div class="row" style="margin-bottom:10px"><b>${r.releases.length} release${r.releases.length === 1 ? "" : "s"}</b><span class="dim small">from ${[r.hasGit ? "git tags" : "", r.hasChangelog ? "CHANGELOG.md" : ""].filter(Boolean).join(" and ") || "nothing: this project has no git tags and no change log file"}${B.which === "backup" ? " (backup copy: change log only)" : ""}</span><span class="spacer"></span>${A.ok ? `<button class="btn small" id="rel-all">Download every installer not yet saved</button>` : A.reason ? `<span class="dim small">Downloads: ${esc(A.reason)}</span>` : ""}</div>
    ${un}${list || (un ? "" : '<div class="empty">No releases found.</div>')}</div>`;
  $$("[data-gh]", page).forEach((b) => (b.onclick = () => api.openExternal(gh + "/releases/tag/" + encodeURIComponent(b.dataset.gh))));
  const fetchOne = async (tag, a) => { a.saved = await api.codeDownload(B.name, A.slug, tag, a); };
  $$(".rel-asset", page).forEach((row) => {
    const a = A.byTag[row.dataset.tag][+row.dataset.i];
    $$("[data-act]", row).forEach((b) => (b.onclick = async () => {
      if (b.dataset.act === "web") return api.openExternal(a.url);
      if (b.dataset.act === "show") return api.codeShowSaved(a.saved);
      b.disabled = true;
      try { await fetchOne(row.dataset.tag, a); toast("Saved " + a.name, "ok"); renderReleases(); } catch (err) { progress(null); b.disabled = false; toast(err.message, "err"); }
    }));
  });
  if ($("#rel-all")) $("#rel-all").onclick = async () => {
    const want = Object.entries(A.byTag).flatMap(([tag, list]) => list.filter((a) => !a.saved && /\.(exe|msi|zip|dmg|appimage|deb|apk)$/i.test(a.name)).map((a) => [tag, a]));
    if (!want.length) return toast("Every installer is already saved");
    $("#rel-all").disabled = true;
    let n = 0;
    for (const [tag, a] of want) { try { await fetchOne(tag, a); n++; } catch (err) { toast(a.name + ": " + err.message, "err"); } }
    progress(null);
    toast(`Saved ${n} of ${want.length} files`, "ok");
    renderReleases();
  };
}

async function browseLoad(dir) {
  const B = S.browse;
  if (!B.cache[dir]) B.cache[dir] = await api.codeList(B.which, B.name, dir);
  return B.cache[dir];
}

function browseTreeHtml(dir, depth) {
  const B = S.browse;
  const list = B.cache[dir] || [];
  return list.map((e) => {
    const rel = dir ? dir + "/" + e.name : e.name;
    const pad = `style="padding-left:${8 + depth * 14}px"`;
    if (e.dir) {
      const open = B.open.has(rel);
      return `<div class="br-row br-dir ${e.skipped ? "dim" : ""}" data-dir="${esc(rel)}" ${pad}><span class="car">${open ? "▼" : "▶"}</span><span class="nm">${esc(e.name)}</span>${e.skipped ? '<span class="cnt">left out</span>' : ""}</div>${open ? browseTreeHtml(rel, depth + 1) : ""}`;
    }
    return `<div class="br-row br-file ${B.file === rel ? "sel" : ""} ${e.viewable ? "" : "dim"}" data-file="${esc(rel)}" ${pad} title="${e.viewable ? "" : "No built-in preview; opens in its own application"}"><span class="car"></span><span class="nm">${esc(e.name)}</span><span class="cnt">${fmtBytes(e.size)}</span></div>`;
  }).join("") || `<div class="br-row dim" style="padding-left:${8 + depth * 14}px">(empty)</div>`;
}

function renderBrowseTree() {
  const tree = $("#br-tree");
  const top = tree.scrollTop;
  tree.innerHTML = browseTreeHtml("", 0);
  tree.scrollTop = top;
  $$(".br-dir", tree).forEach((el) => (el.onclick = async () => {
    const d = el.dataset.dir;
    if (S.browse.open.has(d)) S.browse.open.delete(d);
    else { S.browse.open.add(d); await browseLoad(d); }
    renderBrowseTree();
  }));
  $$(".br-file", tree).forEach((el) => {
    el.onclick = () => browseView(el.dataset.file);
    el.ondblclick = () => api.codeOpenFile(S.browse.which, S.browse.name, el.dataset.file);
  });
}

async function browseView(rel) {
  const B = S.browse;
  if (B.dispose) { B.dispose(); B.dispose = null; }
  B.file = rel;
  renderBrowseTree();
  const view = $("#br-view");
  const ext = extOf(rel);
  const url = `lib://code-${B.which}/${encodeURIComponent(B.name)}/${rel.split("/").map(encodeURIComponent).join("/")}`;
  const head = (extra = "") => `<div class="br-head"><b class="mono">${esc(rel)}</b><span class="spacer"></span>${extra}<button class="btn small" id="br-open">Open in its application</button><button class="btn small" id="br-reveal">Show in Explorer</button></div>`;
  const wire = () => {
    $("#br-open").onclick = () => api.codeOpenFile(B.which, B.name, rel).then((e) => e && toast(e, "err"));
    $("#br-reveal").onclick = () => api.codeReveal(B.which, B.name, rel);
  };
  if (BROWSE_IMG.has(ext)) { view.innerHTML = head() + `<div class="br-media"><img src="${url}"></div>`; return wire(); }
  if (BROWSE_VIDEO.has(ext)) { view.innerHTML = head() + `<div class="br-media"><video src="${url}" controls></video></div>`; return wire(); }
  if (ext === "pdf") {
    view.innerHTML = head(`<span class="dim small" id="br-pages"></span>`) + `<div class="br-media"><canvas></canvas></div>`;
    wire();
    viewer.renderPdfPage($("canvas", view), url, 1, 900).then((n) => ($("#br-pages").textContent = `page 1 of ${n}`)).catch((e) => ($(".br-media", view).innerHTML = `<div class="empty">Could not show this PDF: ${esc(e.message)}</div>`));
    return;
  }
  if (viewer.canView3D(ext)) {
    view.innerHTML = head(`<span class="dim small">drag to orbit · wheel to zoom</span>`) + `<div class="br-media"><div class="viewer" style="width:100%;height:100%"></div></div>`;
    wire();
    viewer.mount($(".viewer", view), url, ext, S.settings.theme !== "light").then((d) => (B.dispose = d)).catch((e) => ($(".br-media", view).innerHTML = `<div class="empty">Could not show this model: ${esc(e.message)}</div>`));
    return;
  }
  const r = await api.codeRead(B.which, B.name, rel);
  if (B.file !== rel) return;
  if (r.binary) {
    view.innerHTML = head() + `<div class="empty">This is a binary file (${fmtBytes(r.size)}) with no built-in preview.<br>Use <b>Open in its application</b>.</div>`;
    return wire();
  }
  const lines = r.text.split("\n");
  const nums = lines.map((_, i) => i + 1).join("\n");
  view.innerHTML = head(`<span class="dim small">${lines.length} lines · ${fmtBytes(r.size)}${r.truncated ? " · showing the first " + fmtBytes(r.text.length) : ""}</span><button class="btn small" id="br-copy">Copy</button>`) +
    `<div class="br-code"><pre class="ln">${nums}</pre><pre class="src">${esc(r.text)}</pre></div>`;
  wire();
  $("#br-copy").onclick = () => navigator.clipboard.writeText(r.text).then(() => toast("Copied", "ok"));
}

// ── settings page ──────────────────────────────────────────────
async function goSettings() {
  showPage("settings");
  $("#title").textContent = "Settings";
  const s = S.settings;
  const ver = await api.version();
  $("#page-settings").innerHTML = `<div class="settings">
    <div class="card-sec"><h2>Library</h2>
      <div class="field"><label>Library folder (local, the master copy)</label><div class="row"><input type="text" id="s-lib" value="${esc(s.libraryPath)}" /><button class="btn" id="s-lib-browse">Browse…</button><button class="btn" id="s-lib-open">Open</button></div></div>
      <div class="field"><label>NAS mirror folder (backup target)</label><div class="row"><input type="text" id="s-nas" value="${esc(s.nasPath)}" /><button class="btn" id="s-nas-browse">Browse…</button></div><span class="dim small">A UNC path like \\\\192.168.1.204\\share\\folder. Created if missing.</span></div>
      <div class="field"><label>Code projects folder (scanned by the Code page)</label><div class="row"><input type="text" id="s-code" value="${esc(s.codeRoot || "")}" placeholder="C:\\Project Folder" /><button class="btn" id="s-code-browse">Browse…</button></div></div>
      <div class="field"><label>Drop folder (watched; anything placed here is queued for Intake)</label><div class="row"><input type="text" id="s-watch" value="${esc(s.watchPath || "")}" placeholder="e.g. \\\\192.168.1.204\\Apocrypha_Main_Pool\\Libary_Pool\\_Drop for ProjectVault" /><button class="btn" id="s-watch-browse">Browse…</button></div><span class="dim small">Imported items are moved into <span class="mono">_imported/&lt;date&gt;</span> inside it. Leave blank to turn off.</span></div>
      <label class="row" style="margin:0"><input type="checkbox" id="s-boq" ${s.backupOnQuit ? "checked" : ""} style="width:auto" /> Run backup when the app closes</label>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="s-save">Save</button><span class="dim small">Last backup: ${s.lastBackup ? fmtDate(s.lastBackup) : "never"}</span></div>
    </div>
    <div class="card-sec"><h2>Appearance</h2>
      <div class="row" style="gap:24px;align-items:flex-start">
        <div class="field"><label>Theme</label><div class="seg" id="s-theme"><button data-v="dark" class="${s.theme !== "light" ? "active" : ""}">Dark</button><button data-v="light" class="${s.theme === "light" ? "active" : ""}">Light</button></div></div>
        <div class="field"><label>Accent</label><div class="swatches" id="s-accent">${Object.entries(ACCENTS).map(([k, [a, b]]) => `<div class="swatch ${(s.accent || "indigo") === k ? "sel" : ""}" data-v="${k}" title="${k}" style="background:linear-gradient(135deg,${a},${b})"></div>`).join("")}</div></div>
        <div class="field"><label>Layout</label><div class="seg" id="s-layout"><button data-v="right" class="${s.layout !== "bottom" ? "active" : ""}">Preview beside</button><button data-v="bottom" class="${s.layout === "bottom" ? "active" : ""}">Preview below</button></div></div>
      </div>
    </div>
    <div class="card-sec"><h2>Updates &amp; about</h2>
      <div class="kv" style="max-width:520px"><div class="k">Version</div><div class="v">ProjectVault ${esc(ver)}</div><div class="k">Updates</div><div class="v" id="s-upd">checked on launch and every 6 hours; installed silently when you close the app</div><div class="k">Source</div><div class="v"><a href="#" id="s-repo">github.com/AxialForge/ProjectVault</a></div></div>
      <div class="row" style="margin-top:10px"><button class="btn" id="s-check">Check for updates now</button><button class="btn hidden" id="s-install">Restart and install</button></div>
    </div>
    <div class="card-sec"><h2>Library health</h2><div id="s-health"><span class="dim">Checking…</span></div></div>
    <div class="card-sec"><h2>Maintenance</h2>
      <div class="row"><button class="btn small" id="s-reextract">Re-read all files</button><button class="btn small" id="s-deletions">Deletion log</button><button class="btn small" id="s-fields">Custom fields…</button></div>
      <p class="dim small">Re-read rebuilds every preview and all extracted data from the files on disk. Safe to run any time.</p>
    </div>
  </div>`;
  const P = $("#page-settings");
  $("#s-lib-browse", P).onclick = async () => { const p = await api.pickFolder({ title: "Choose the library folder", defaultPath: s.libraryPath }); if (p) $("#s-lib", P).value = p; };
  $("#s-lib-open", P).onclick = () => api.openPath("");
  $("#s-code-browse", P).onclick = async () => { const p = await api.pickFolder({ title: "Choose the folder that holds your code projects", defaultPath: s.codeRoot }); if (p) $("#s-code", P).value = p; };
  $("#s-watch-browse", P).onclick = async () => { const p = await api.pickFolder({ title: "Choose the drop folder", defaultPath: s.watchPath }); if (p) $("#s-watch", P).value = p; };
  $("#s-nas-browse", P).onclick = async () => { const p = await api.pickFolder({ title: "Choose the NAS mirror folder", defaultPath: s.nasPath }); if (p) $("#s-nas", P).value = p; };
  $("#s-save", P).onclick = async () => {
    const libraryPath = $("#s-lib", P).value.trim();
    S.settings = await api.setSettings({ nasPath: $("#s-nas", P).value.trim(), watchPath: $("#s-watch", P).value.trim(), codeRoot: $("#s-code", P).value.trim() || "C:\\Project Folder", backupOnQuit: $("#s-boq", P).checked });
    toast("Saved", "ok");
    if (libraryPath && libraryPath !== S.settings.libraryPath) await openLibrary(libraryPath);
  };
  $$("#s-theme button", P).forEach((b) => (b.onclick = async () => { S.settings = await api.setSettings({ theme: b.dataset.v }); applyTheme(); $$("#s-theme button", P).forEach((x) => x.classList.toggle("active", x === b)); }));
  $$("#s-accent .swatch", P).forEach((b) => (b.onclick = async () => { S.settings = await api.setSettings({ accent: b.dataset.v }); applyTheme(); $$("#s-accent .swatch", P).forEach((x) => x.classList.toggle("sel", x === b)); }));
  $$("#s-layout button", P).forEach((b) => (b.onclick = async () => { await setLayout(b.dataset.v); $$("#s-layout button", P).forEach((x) => x.classList.toggle("active", x === b)); }));
  $("#s-repo", P).onclick = (e) => { e.preventDefault(); api.openExternal("https://github.com/AxialForge/ProjectVault"); };
  $("#s-check", P).onclick = async () => {
    $("#s-upd", P).textContent = "Checking…";
    const r = await api.checkUpdate();
    $("#s-upd", P).textContent = r.state === "dev" ? r.message : r.state === "error" ? "Check failed: " + r.message : r.state === "checked" ? `Latest release is ${r.version}${r.version !== ver ? " (downloading in the background)" : " (you're up to date)"}` : "You're up to date";
  };
  $("#s-install", P).onclick = () => api.installUpdate();
  $("#s-reextract", P).onclick = async () => { await api.reextractAll(); progress(null); toast("Re-read every file", "ok"); runPending(); renderHealth(); };
  $("#s-fields", P).onclick = manageFields;
  $("#s-deletions", P).onclick = async () => {
    const rows = await api.deletions();
    modal(`<h2>Deletion log</h2><div class="report">${rows.map((d) => `${fmtDate(d.ts)}  [${d.nas_state}]  ${esc(d.project_name)} / ${esc(d.item_name)}\n    ${esc(d.relpath)}\n    reason: ${esc(d.reason)}`).join("\n\n") || "No deletions recorded."}</div><div class="foot"><button class="btn" data-close>Close</button></div>`, { wide: true });
  };
  renderHealth();
}
async function renderHealth() {
  const el = $("#s-health");
  if (!el || !S.info?.open) return;
  const h = await api.health();
  const tile = (v, k, cls = "") => `<div class="tile"><div class="v ${cls}">${v}</div><div class="k">${k}</div></div>`;
  const list = (title, arr, fmt = (x) => x) => (arr.length ? `<details style="margin-top:8px"><summary class="small">${title} (${arr.length})</summary><div class="report" style="margin-top:6px">${arr.slice(0, 100).map((x) => esc(fmt(x))).join("\n")}</div></details>` : "");
  el.innerHTML = `<div class="row" style="margin-bottom:10px"><b class="${h.ok ? "ok-badge" : "bad-badge"}">${h.ok ? "✓ Library is consistent" : "⚠ Problems found"}</b><span class="spacer"></span><button class="btn small" id="s-recheck">Re-check</button></div>
    <div class="health-grid">
      ${tile(h.versions, "files on record")}${tile(fmtBytes(h.bytes), "on disk")}${tile(h.missing.length, "missing from disk", h.missing.length ? "bad-badge" : "ok-badge")}
      ${tile(h.orphanCount, "on disk, not catalogued", h.orphanCount ? "warn-badge" : "")}${tile(h.noPreview, "without preview")}${tile(h.pending, "previews pending")}
      ${tile(h.deletionsPending, "deletions awaiting backup")}${tile(fmtBytes(h.trashBytes), "in trash")}${tile(fmtBytes(h.dbSize), "catalogue size")}${tile(fmtBytes(h.thumbBytes), "thumbnail cache")}
    </div>
    ${list("Missing files", h.missing, (m) => `${m.item}  →  ${m.relpath}`)}${list("Project folders missing", h.missingFolders)}${list("Not catalogued", h.orphans)}${list("Broken thumbnails", h.badThumb)}`;
  $("#s-recheck", el).onclick = renderHealth;
}

async function openBackup() {
  const chk = await api.backupCheck();
  const m = modal(`<h2>Backup to NAS</h2>
    <div class="kv"><div class="k">Target</div><div class="v mono">${esc(S.settings.nasPath || "(not set)")}</div>
      <div class="k">Status</div><div class="v" style="color:${chk.ok ? "var(--ok)" : "var(--danger)"}">${chk.ok ? "reachable" : esc(chk.reason)}</div>
      <div class="k">Pending deletions</div><div class="v">${chk.pending ?? 0}</div>
      <div class="k">Last backup</div><div class="v">${S.settings.lastBackup ? fmtDate(S.settings.lastBackup) : "never"}</div></div>
    <p class="muted small">Copies new and changed files from the library to the NAS. Files you deleted (with a reason) are moved into <b>_Deleted</b> on the NAS and logged. Nothing on the NAS is ever overwritten with a deletion or purged.</p>
    <div class="hidden" id="b-prog"><div class="progress-bar"><div class="fill" id="b-fill"></div></div><div class="row small muted"><span id="b-count"></span><span class="spacer"></span><span id="b-pct"></span></div><div class="mono small dim" id="b-cur"></div></div>
    <div class="report hidden" id="b-report"></div>
    <div class="foot"><button class="btn" data-close>Close</button><button class="btn primary" id="b-run" ${chk.ok ? "" : "disabled"}>Run backup</button></div>`);
  $("#b-run", m.el).onclick = async () => {
    $("#b-run", m.el).disabled = true;
    const rep = $("#b-report", m.el);
    $("#b-prog", m.el).classList.remove("hidden");
    $("#b-count", m.el).textContent = "Scanning library…";
    const off = api.on("backup:progress", (p) => {
      if (!p) return;
      const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
      $("#b-fill", m.el).style.width = pct + "%";
      $("#b-pct", m.el).textContent = pct + "%";
      $("#b-count", m.el).textContent = `${p.done} of ${p.total} files checked`;
      $("#b-cur", m.el).textContent = p.current || "";
    });
    try {
      const r = await api.backupRun();
      S.settings = await api.settings();
      $("#b-fill", m.el).style.width = "100%";
      $("#b-pct", m.el).textContent = "100%";
      $("#b-count", m.el).textContent = "Finished";
      $("#b-cur", m.el).textContent = "";
      rep.classList.remove("hidden");
      rep.textContent = `Done.\n${r.copied} copied (${fmtBytes(r.bytes)})\n${r.skipped} unchanged\n${r.deleted} moved to _Deleted\n${r.errors.length ? "\nErrors:\n" + r.errors.join("\n") : ""}`;
      toast("Backup complete", "ok");
    } catch (err) {
      rep.classList.remove("hidden");
      rep.textContent = "Backup failed: " + err.message;
      toast("Backup failed: " + err.message, "err");
    } finally {
      off();
      $("#b-run", m.el).disabled = false;
    }
  };
}

function newProject(presetFolder = "") {
  const preset = presetFolder || (S.project ? S.project.category : "");
  const m = modal(`<h2>New project</h2>
    <div class="field"><label>Name</label><input type="text" id="np-name" placeholder="e.g. Night Stand Tall" /></div>
    <div class="field"><label>Folder</label><select id="np-cat">${folderOptions(preset)}</select></div>
    <div class="field"><label>Status</label><select id="np-status">${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
    <div class="field"><label>Description</label><input type="text" id="np-desc" /></div>
    <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="np-ok">Create</button></div>`);
  const ok = async () => {
    const name = $("#np-name", m.el).value.trim();
    if (!name) return $("#np-name", m.el).focus();
    const p = await api.createProject({ name, category: $("#np-cat", m.el).value.trim(), status: $("#np-status", m.el).value, description: $("#np-desc", m.el).value.trim() });
    m.close();
    await loadProjects();
    openProject(p.id);
  };
  bindFolderSelect($("#np-cat", m.el), () => {});
  $("#np-ok", m.el).onclick = ok;
  m.el.onkeydown = (e) => { if (e.key === "Enter" && e.target.tagName !== "TEXTAREA" && e.target.tagName !== "SELECT") ok(); };
}

// ── theme / layout / boot ──────────────────────────────────────
function applyTheme() {
  document.documentElement.dataset.theme = S.settings.theme === "light" ? "light" : "dark";
  document.documentElement.dataset.accent = S.settings.accent || "indigo";
}
async function setLayout(v) {
  S.settings = await api.setSettings({ layout: v });
  $("#app").dataset.layout = v;
  $("#layout-ico").textContent = v === "bottom" ? "⊟" : "◫";
  if (S.itemId) renderInspector();
}
async function openLibrary(path) {
  try {
    S.info = await api.openLibrary(path);
    S.settings = await api.settings();
    S.fieldDefs = await api.fieldDefs();
    await loadProjects();
    goHome();
    runPending();
  } catch (err) {
    toast("Could not open library: " + err.message, "err");
  }
}

async function boot() {
  S.settings = await api.settings();
  applyTheme();
  $("#app").dataset.layout = S.settings.layout === "bottom" ? "bottom" : "right";
  $("#layout-ico").textContent = S.settings.layout === "bottom" ? "⊟" : "◫";
  $("#app").classList.add("no-insp");
  S.info = await api.libraryInfo();
  api.version().then((v) => ($("#foot-version").textContent = "v" + v));
  $("#setup-path").value = S.settings.libraryPath || "";
  $("#setup-browse").onclick = async () => { const p = await api.pickFolder({ title: "Choose where the library lives" }); if (p) $("#setup-path").value = p; };
  $("#setup-open").onclick = () => { const p = $("#setup-path").value.trim(); if (p) openLibrary(p); };
  $("[data-nav=home]").onclick = goHome;
  $("[data-nav=tools]").onclick = () => goTools();
  $("[data-nav=structure]").onclick = () => goStructure();
  $("[data-nav=intake]").onclick = goIntake;
  $("[data-nav=code]").onclick = () => goCode();
  $("[data-nav=settings]").onclick = goSettings;
  $("#btn-new-project").onclick = newProject;
  $("#btn-backup").onclick = openBackup;
  $("#btn-layout").onclick = () => setLayout($("#app").dataset.layout === "bottom" ? "right" : "bottom");
  $$(".tab").forEach((t) => (t.onclick = () => setTab(t.dataset.tab)));
  $("#btn-add-files").onclick = async () => addPaths(S.projectId, await api.pickFiles());
  $("#btn-add-folder").onclick = async () => { const f = await api.pickFolder({ title: "Add a folder (its files are copied in, subfolders kept)" }); if (f) addPaths(S.projectId, [f]); };
  $("#kind-filter").onchange = (e) => { S.kindFilter = e.target.value; renderItems(); };
  $("#sort").onchange = (e) => { S.sort = e.target.value; renderItems(); };
  $$(".seg button[data-view]").forEach((b) => (b.onclick = () => { S.view = b.dataset.view; $$(".seg button[data-view]").forEach((x) => x.classList.toggle("active", x === b)); api.setSettings({ view: S.view }); renderItems(); }));
  S.view = S.settings.view || "grid";
  $$(".seg button[data-view]").forEach((x) => x.classList.toggle("active", x.dataset.view === S.view));
  const dz = $("#dropzone");
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("over"); };
  dz.ondragleave = (e) => { if (!dz.contains(e.relatedTarget)) dz.classList.remove("over"); };
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("over"); if (S.projectId) dropFiles(e, S.projectId); };
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => e.preventDefault());
  $("#search").oninput = (e) => doSearch(e.target.value);
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#search").focus(); $("#search").select(); }
    if (e.key === "Escape") {
      if (!$("#modal-root").classList.contains("hidden")) { $("#modal-root").classList.add("hidden"); $("#modal-root").innerHTML = ""; }
      else if (document.activeElement === $("#search")) { $("#search").value = ""; goHome(); }
      else if (S.itemId) selectItem(null);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") { e.preventDefault(); newProject(); }
  });
  api.on("progress", progress);
  api.on("watch:state", (s) => { const had = S.watch.count; S.watch = s; if (s.count && s.count !== had) toast(`${s.count} item${s.count === 1 ? "" : "s"} waiting in the drop folder`); if (S.page === "home") goHome(); });
  api.watchState().then((s) => (S.watch = s || S.watch));
  api.on("update:status", (s) => {
    if (s?.state === "ready") { toast("Update downloaded; it installs when you close ProjectVault", "ok"); $("#s-install")?.classList.remove("hidden"); }
  });
  if (S.info.open) {
    S.fieldDefs = await api.fieldDefs();
    await loadProjects();
    const devItem = new URLSearchParams(location.search).get("item");
    const devPage = new URLSearchParams(location.search).get("page");
    if (devPage === "home") goHome();
    else if (devPage === "code") goCode();
    else if (devPage === "browse") { const q = new URLSearchParams(location.search); S.code.list = S.code.list || []; if (q.get("tab") === "releases") S.browse.mode = "releases"; await goBrowse(q.get("sel"), "source", true); if (q.get("src")) { const parts = q.get("src").split("/"); for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join("/"); S.browse.open.add(d); await browseLoad(d); } await browseView(q.get("src")); } }
    else if (devPage === "intake") { const src = new URLSearchParams(location.search).get("src"); goIntake(); if (src) intakePlan([src]); }
    else if (devPage === "structure") goStructure(new URLSearchParams(location.search).get("sel") || "");
    else if (devPage === "settings") goSettings();
    else if (devPage === "tools") goTools("sheets");
    else if (S.settings.lastProjectId && S.projects.find((p) => p.id === S.settings.lastProjectId)) openProject(S.settings.lastProjectId, devItem ? +devItem : null);
    else goHome();
    runPending();
  } else showPage("setup");
}
window.addEventListener("beforeunload", () => { if (S.projectId) api.setSettings({ lastProjectId: S.projectId }); });
boot();

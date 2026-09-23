// Watch folder: anything dropped into <watchPath> is planned by intake once
// the writes settle, and the renderer is told how many items are waiting.
// Nothing is imported until the user reviews the plan on the Intake page.
const chokidar = require("chokidar");
const fs = require("node:fs/promises");
const path = require("node:path");

const IGNORE = new Set(["_imported", "_failed"]);

class Watcher {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.watcher = null;
    this.path = "";
    this.timer = null;
  }
  async start(p) {
    await this.stop();
    if (!p) return;
    this.path = p;
    await fs.mkdir(p, { recursive: true });
    this.watcher = chokidar.watch(p, { ignoreInitial: false, depth: 6, awaitWriteFinish: { stabilityThreshold: 2500, pollInterval: 500 }, ignored: (f) => IGNORE.has(path.basename(f)) || /(^|[\\/])[~$.]/.test(path.basename(f)) });
    const bump = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.emit(), 3000); };
    this.watcher.on("add", bump).on("unlink", bump).on("addDir", bump).on("unlinkDir", bump).on("ready", bump);
  }
  async stop() {
    clearTimeout(this.timer);
    if (this.watcher) await this.watcher.close();
    this.watcher = null;
    this.path = "";
  }
  // Top-level entries in the watch folder are the intake sources.
  async sources() {
    if (!this.path) return [];
    let ents;
    try {
      ents = await fs.readdir(this.path, { withFileTypes: true });
    } catch {
      return [];
    }
    return ents.filter((e) => !IGNORE.has(e.name) && !e.name.startsWith("~$") && !e.name.startsWith(".")).map((e) => path.join(this.path, e.name));
  }
  async emit() {
    const s = await this.sources();
    this.onChange({ path: this.path, count: s.length, sources: s });
  }
  // After a successful import move the sources out of the way, dated.
  async archive(sources) {
    if (!this.path) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = path.join(this.path, "_imported", stamp);
    await fs.mkdir(dest, { recursive: true });
    for (const s of sources) {
      if (!s.startsWith(this.path)) continue;
      let target = path.join(dest, path.basename(s));
      let n = 2;
      while (await fs.access(target).then(() => true, () => false)) target = path.join(dest, `${path.basename(s)} (${n++})`);
      await fs.rename(s, target).catch(() => {});
    }
    this.emit();
  }
}

module.exports = { Watcher };

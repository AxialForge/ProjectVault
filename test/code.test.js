const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const code = require("../src/main/code");

function mk(root, rel, content = "x") {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

test("scan detects stack, backup mirrors without regenerable folders, removed files go to trash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pv-code-"));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), "pv-lib-"));
  mk(root, "App One/package.json", JSON.stringify({ name: "app-one", version: "1.2.3", devDependencies: { electron: "^44" } }));
  mk(root, "App One/src/main.js", "console.log(1)");
  mk(root, "App One/node_modules/big/index.js", "junk");
  mk(root, "App One/dist/out.exe", "junk");
  mk(root, "Py Tool/requirements.txt", "requests");
  mk(root, "Py Tool/tool.py", "print(1)");
  mk(root, "Py Tool/__pycache__/tool.pyc", "junk");

  let list = await code.scan(root, lib);
  assert.deepEqual(list.map((p) => [p.name, p.stack, p.state]), [["App One", "Electron", "never"], ["Py Tool", "Python", "never"]]);
  assert.equal(list[0].version, "1.2.3");
  assert.equal(list[0].files, 2);
  assert.deepEqual(list[0].skipped, ["dist", "node_modules"]);

  const [r] = await code.backup(root, ["App One"], lib);
  assert.equal(r.copied, 2);
  const dest = path.join(lib, code.DEST, "App One");
  assert.ok(fs.existsSync(path.join(dest, "src", "main.js")));
  assert.ok(!fs.existsSync(path.join(dest, "node_modules")));
  assert.ok(!fs.existsSync(path.join(dest, "dist")));
  list = await code.scan(root, lib);
  assert.equal(list[0].state, "current");

  // second run copies nothing; a removed source file moves to trash; a new one is copied
  fs.unlinkSync(path.join(root, "App One", "src", "main.js"));
  mk(root, "App One/src/new.js", "console.log(2)");
  const [r2] = await code.backup(root, ["App One"], lib);
  assert.equal(r2.copied, 1);
  assert.equal(r2.unchanged, 1);
  assert.equal(r2.removed, 1);
  assert.ok(!fs.existsSync(path.join(dest, "src", "main.js")));
  const trash = path.join(lib, ".projectvault", "trash");
  const stamp = fs.readdirSync(trash)[0];
  assert.ok(fs.existsSync(path.join(trash, stamp, code.DEST, "App One", "src", "main.js")));
});

test("git repository gets a bundle that can be cloned", async (t) => {
  try {
    execFileSync("git", ["--version"]);
  } catch {
    return t.skip("git not installed");
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pv-code-"));
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), "pv-lib-"));
  const repo = path.join(root, "Repo");
  mk(root, "Repo/a.txt", "hello");
  const g = (...a) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
  g("init", "-q");
  g("add", "-A");
  g("commit", "-q", "-m", "first");
  const [r] = await code.backup(root, ["Repo"], lib);
  assert.equal(r.bundle, true);
  const bundle = path.join(lib, code.DEST, "Repo", "_git", "Repo.bundle");
  assert.ok(fs.statSync(bundle).size > 0);
  execFileSync("git", ["bundle", "verify", bundle], { cwd: repo });
  const [p] = await code.scan(root, lib);
  assert.equal(p.git.repo, true);
  assert.equal(p.state, "current");
  // unchanged refs: the bundle is not rewritten
  const [r2] = await code.backup(root, ["Repo"], lib);
  assert.equal(r2.bundle, false);
});

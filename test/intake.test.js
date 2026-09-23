const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
require.cache[require.resolve("electron", { paths: [path.join(__dirname, "..")] })] = { exports: { nativeImage: { createFromBuffer: () => ({ isEmpty: () => true }) } } };
const intake = require("../src/main/intake");

test("parseVersion recognises common version spellings", () => {
  assert.deepEqual(intake.parseVersion("Bracket v2.sldprt"), { stem: "bracket", ext: "sldprt", ver: 2, key: "bracket.sldprt" });
  assert.equal(intake.parseVersion("Bracket (3).stl").ver, 3);
  assert.equal(intake.parseVersion("Bracket_rev-B.step").ver, 2);
  assert.equal(intake.parseVersion("Bracket 2026-01-05.f3d").ver, 260105);
  assert.equal(intake.parseVersion("Bracket final.pdf").ver, 1);
  assert.equal(intake.parseVersion("Bracket.stl").ver, 0);
  assert.equal(intake.parseVersion("42U Server Rack v2.ipt").stem, "42u server rack");
});

test("plan splits a dump into projects, groups versions, flags junk", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pv-in-"));
  const mk = (rel, content = "x") => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); };
  mk("Night Stand/Night Stand.f3d");
  mk("Night Stand/Night Stand v2.f3d");
  mk("Night Stand/Night Stand Drawing.pdf");
  mk("Night Stand/photos/IMG_1.jpg");
  mk("Night Stand/Thumbs.db");
  mk("Rack Ears/Rack Ears.stl");
  mk("Rack Ears/~$Rack Ears.docx");
  mk("notes.txt");
  mk("empty.txt", "");
  const { projects, skipped } = await intake.plan([root], { existing: { Furniture: ["Tall Shelf", "Bed Frame"], "3D Printing": ["Rack Dividers"] } });
  const names = projects.map((p) => p.name).sort();
  assert.equal(names.length, 3);
  assert.ok(names.includes("Night Stand") && names.includes("Rack Ears"));
  const ns = projects.find((p) => p.name === "Night Stand");
  const f3d = ns.items.find((i) => i.name.endsWith(".f3d"));
  assert.equal(f3d.versions.length, 2);
  assert.equal(f3d.name, "Night Stand v2.f3d");
  assert.equal(ns.items.find((i) => i.name === "IMG_1.jpg").subdir, "photos");
  assert.equal(projects.find((p) => p.name === "Rack Ears").folder, "3D Printing");
  assert.ok(skipped.some((s) => s.reason === "system file"));
  assert.ok(skipped.some((s) => s.reason === "temporary lock file"));
  assert.ok(skipped.some((s) => s.reason === "empty file"));
});

test("plan without split keeps one project per dropped folder", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pv-in-"));
  fs.mkdirSync(path.join(root, "a"));
  fs.writeFileSync(path.join(root, "a", "part.stl"), "x");
  fs.writeFileSync(path.join(root, "top.pdf"), "x");
  const { projects } = await intake.plan([root], { split: false });
  assert.equal(projects.length, 1);
  assert.equal(projects[0].fileCount, 2);
});

// npx electron scripts/smoke-intake.js <libraryFolder> <dumpFolder>
// Plans and imports a dump without the GUI, prints the result.
const { app } = require("electron");
const { Library } = require("../src/main/library");
const intake = require("../src/main/intake");

app.whenReady().then(async () => {
  const [libDir, dump] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  let failed = false;
  try {
    const lib = await Library.open(libDir);
    const existing = {};
    for (const p of lib.listProjects()) (existing[p.category || ""] ||= []).push(p.name);
    const plan = await intake.plan([dump], { existing });
    for (const p of plan.projects) console.log(`plan: ${p.name} -> ${p.folder || "(root)"} [${p.status}] ${p.fileCount} files, ${p.versionCount} versions`);
    const r = await intake.run(lib, plan.projects, { skipDuplicates: false });
    console.log("run:", JSON.stringify(r));
    if (r.errors.length) failed = true;
    for (const p of lib.listProjects().filter((x) => plan.projects.some((q) => q.name === x.name))) {
      for (const it of lib.listItems(p.id)) console.log(`  ${p.name} / ${it.name}: ${it.versions.length} version(s) thumb=${it.versions[0].thumb || "-"}`);
    }
    lib.close();
  } catch (err) {
    console.error("FAILED", err);
    failed = true;
  }
  app.exit(failed ? 1 : 0);
});

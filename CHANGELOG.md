# Changelog

All notable changes to this project are documented here.

## [Unreleased]

## [0.7.1] - 2026-09-30

- Releases view lists the files attached to each GitHub release (installer and others) with size and download count. Download saves the file into the backup copy under `_releases/<tag>/`, so installers reach the NAS too; one button fetches every installer not yet saved. Public repositories only; nothing is sent but the request.

## [0.7.0] - 2026-09-30

- Code file browser: open any code project and walk its folder tree inside the app. Built-in viewer for code and text (line numbers, copy), images, video, PDF, and STL, OBJ and 3MF models. Anything else opens in its own application. Switch between the source folder and the backup copy.
- Releases view per code project: every git tag with its date and commit, the matching section of CHANGELOG.md, the commits in that release, an Unreleased block for work since the last tag, and a link to the GitHub release page.
- Double-click a project on the Code page to browse it.

## [0.6.0] - 2026-09-30

- Code page: scans a folder of software projects (default `C:\Project Folder`) and lists each with stack, version, git remote, uncommitted and unpushed work, last commit, size, and backup state. Sortable and filterable.
- Code backup: copies each project into the library under `_Code Projects/`, with the full git history as one bundle file. Rebuildable folders (node_modules, dist, build, virtual environments, caches) are left out. Incremental; files removed from the source go to the library trash. The copies travel to the NAS with the normal backup.
- Setting for the code projects folder; Home quick action.
- Bill of materials seed skips identifier-named references.

## [0.5.0] - 2026-09-23

- STEP and IGES files render in the 3D viewer and get real thumbnails (OpenCascade via WebAssembly, no native build). Files added before this release get a mesh after Settings → Re-read all files.
- Bill of materials tab per project: ref, part, qty, unit, vendor, part number, unit cost, link, notes, done tick, line and grand totals. Seed from files pulls the components your assemblies reference plus each CAD part. Export CSV.
- Drop folder: set a watched folder in Settings. Anything placed in it is planned once writes settle; Home shows a card with the count and a Review button that opens Intake with the plan ready. Imported items are moved into _imported/<date> inside the drop folder.

## [0.4.0] - 2026-09-23

- Intake page: drop a folder, files, or a whole NAS tree. Sub-folders with CAD inside become their own projects, name-stem files group into projects, `v1 / v2 / (3) / rev B` and same-name copies in old/ folders become versions, junk (Thumbs.db, lock files, empty files) is skipped, and the destination folder and status are guessed from your existing tree. A review screen lets you rename, re-folder, merge, or uncheck anything before a single file is copied. Duplicates already in the library are skipped by content hash.
- Home quick action for Intake.

## [0.3.0] - 2026-09-12

- Folders are real: any depth, empty folders allowed, notes per folder.
- New Structure page: tree editor with drag and drop for projects and folders, rename, sub-folder, delete (empty only), folder info with disk and NAS paths, counts and status.
- Folder picker on the project header and in New Project replaces the free-text category box; "New folder…" is right in the list.
- Sidebar tree shows empty folders and accepts project drops; double-click a folder to open it in Structure.
- Renaming or moving a folder or project moves it on disk and rewrites every file path in the catalogue.
- Fix: changing a project category previously only changed the label, not the disk folder.

## [0.2.1] - 2026-09-11

- New home dashboard: quick actions (new project, add files, backup, drawing sheet, search), continue-where-you-left-off card, backup age warning, in-progress projects with progress blocks and covers, recent files, activity feed.

## [0.2.0] - 2026-09-11

- Nested category folders in the sidebar (Furniture/2nd Bedroom/Project).
- Settings is a full page: library and NAS paths, theme, six accent colours, layout, updates and about, library health check, maintenance.
- Preview pane hides until a file is selected; close with the X or Esc.
- Layout switch in the top bar: preview beside or below the file grid.
- Tools page with an add-in registry. First add-in: Drawing Sheets, title and divider pages as PDF (Letter or Ledger, portrait or landscape) saved to disk or straight into a project.
- Project progress is ten blocks instead of a slider.
- Export tab: zip the whole project with older versions, thumbnails, project.json and a README.
- Versions shown as a v1 → v2 → v3 timeline; click a version to view it, add a note, open it, or delete it.
- 3MF files from Bambu Studio and PrusaSlicer render in the 3D viewer.
- Backup dialog shows a progress bar.

## [0.1.0] - 2026-09-10

First working build.

- Projects with category folders, status, progress, tags, description, notes,
  custom fields, and history.
- Files copied into the library; versions by re-adding the same filename;
  per-version notes; drag and drop; folder import.
- Previews and extracted data for Fusion 360, Inventor, SolidWorks (unverified),
  FreeCAD, STL/OBJ/3MF (rendered, with interactive 3D viewer), STEP, DXF,
  G-code, KiCad, photos, videos, PDF, Office documents.
- Missing-component warning for assemblies.
- Search across everything, including document text.
- One-way NAS backup with reason-required deletions moved to `_Deleted/` and
  logged; optional backup on quit.
- Silent auto-update from GitHub Releases.

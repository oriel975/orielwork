# Safety App ("שטח בטוח") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A zero-cost, in-house construction-safety PWA (dashboard, defect feed with photo markup, workers/equipment expiry tracking, safety-officer reports) backed by Google Sheets/Drive via Apps Script.

**Architecture:** Static no-build frontend (`safety-app/web`, vanilla ES modules) hosted on GitHub Pages, calling one Apps Script Web App (`safety-app/server/*.gs`) with `POST text/plain {action, token, payload}`. Pure logic lives in `Logic.gs` so Node can test it; `Code.gs` is tested in Node through in-memory fakes of the Apps Script services (`safety-app/dev/gas-fakes.js`), and the same fakes power a local dev server for end-to-end checks.

**Tech Stack:** Google Apps Script (V8), Google Sheets/Drive, vanilla JS ES modules + CSS, Service Worker, Node 22 `node:test`, Playwright (preinstalled) for e2e, GitHub Actions → Pages.

**Spec:** `docs/superpowers/specs/2026-11-29-safety-app-design.md`

## Global Constraints

- Cost 0 ₪: no service that needs a card; no npm dependencies at runtime; no frontend build step.
- Hebrew UI, `dir="rtl"`, mobile-first (iPhone Safari primary), desktop usable.
- Own name/look ("שטח בטוח", navy + amber); never Cemento branding.
- Defaults: `warn_days`=30, `default_due_days`=7, token TTL 180 days, lockout 5 failures / 15 min, photos ≤1600px JPEG q≈0.7, ≤5 photos per post, feed page size 20.
- Score = `floor(100 × nonRed / total)` over workers + equipment + issues; 100 when total = 0; color ≥90 green, 60–89 yellow, <60 red. Dashboard sorted by score ascending.
- Expiry columns = sheet headers starting with `"תוקף "`.
- Every API action except `login` requires a valid token; admin actions require role `admin`.
- No secrets in the repo (public). The secret lives in Script Properties.

## Review Focus

1. Dates typed by hand into the sheet (`31/12/2026`, real Date cells, blanks) → parsed, never crash; unparseable → ignored for color.
2. Phone typed with dashes, `+972`, or as a number that lost its leading zero → still logs in.
3. Text starting with `=`, `+`, `-`, `@` → stored as text, not executed as a formula.
4. Upload fails mid-way (no reception) → draft kept on device with "ממתין לשליחה" and retry; nothing lost.
5. Deactivated user with a still-valid token → rejected on the next call.

Each is pinned by a test in the owning task (Tasks 1, 2, 3, 6).

---

### File structure

```
safety-app/
  package.json            scripts: test, dev, e2e (no dependencies)
  README.md, SETUP.md     Hebrew overview + step-by-step setup
  server/Logic.gs         pure functions (also module.exports for Node)
  server/Code.gs          doPost router, table I/O, setup(), action handlers
  server/appsscript.json  manifest (Asia/Jerusalem, V8, webapp)
  web/index.html, config.js, manifest.webmanifest, sw.js, icons/, css/app.css
  web/js/{app,api,dom,image,drafts,share}.js
  web/js/views/{login,dashboard,project,feed,post,newpost,records,reports,admin}.js
  dev/gas-fakes.js        in-memory SpreadsheetApp/DriveApp/Utilities/... fakes
  dev/load-server.js      loadServer() -> vm context running Logic.gs + Code.gs
  dev/server.js, dev/seed.js   local server: static web/, POST /api, GET /drive/:id
  tests/logic.test.js, tests/server.test.js, tests/e2e.mjs
.github/workflows/deploy-safety-app.yml
```

### Task 1: Pure logic (`server/Logic.gs`)

**Interfaces — Produces:**
- `normalizePhone(v) -> string` digits only; `972…`→`0…`; 9 digits starting `5` → prefix `0`.
- `parseDateValue(v) -> 'YYYY-MM-DD' | ''` accepts `YYYY-MM-DD`, `D/M/YYYY`, `D.M.YYYY`, `D-M-YYYY`, ISO timestamps; else `''`.
- `addDays(ymd, n) -> ymd`, `daysBetween(fromYmd, toYmd) -> int`.
- `expiryColor(dates[], todayYmd, warnDays) -> 'red'|'yellow'|'green'` (blank/unparseable ignored).
- `issueColor({status, due_date}, todayYmd) -> color` (closed→green; open & due < today → red; else yellow).
- `countColors(colors[]) -> {red, yellow, green}`; `projectScore(countsList[]) -> int`; `scoreColor(score) -> color`.
- `expiryColumns(headers[]) -> string[]`.
- `makeToken(userId, expSec, hmacFn) -> string`; `readToken(token, nowSec, hmacFn) -> userId|null` (`hmacFn(str) -> base64url`).
- `sheetSafe(v) -> v` (strings starting `= + - @` get a leading `'`).

- [ ] Write `tests/logic.test.js` covering each function incl. Review Focus 1–3 (e.g. `parseDateValue('31/12/2026')==='2026-12-31'`, `normalizePhone('+972-50-123-4567')==='0501234567'`, `normalizePhone(501234567)==='0501234567'`, `sheetSafe('=IMPORTXML(1)')==="'=IMPORTXML(1)"`, `projectScore([{red:0,yellow:0,green:0}])===100`, `projectScore([{red:701,yellow:0,green:0},{red:29,yellow:0,green:1},{red:0,yellow:0,green:31}])===4`, tampered/expired token → `null`).
- [ ] Run `npm test` → fails (no Logic.gs). Implement. Run → pass. Commit.

### Task 2: Apps Script fakes + server core (setup, tables, auth)

**Interfaces — Consumes:** Task 1. **Produces:**
- `dev/gas-fakes.js`: `createGas({now?}) -> {globals, state}`; `globals` holds `SpreadsheetApp, DriveApp, Utilities, ContentService, LockService, CacheService, PropertiesService, Session, Logger, MimeType`.
- `dev/load-server.js`: `loadServer(opts) -> {ctx, call(action, payload, token) -> {ok,data|error,code}, gas}` (runs Logic.gs + Code.gs in `vm`).
- `Code.gs`: `doPost(e)`, `doGet()`, `setup()` (idempotent: sheets+headers, text formats, settings, categories, Drive root folder, secret, first admin from `SETUP_ADMIN`), table helpers `readRows_(name)`, `insertRow_(name, obj)`, `updateRow_(name, id, patch)`, `deleteRow_(name, id)`; actions `login {phone,pin} -> {token,user}`, `bootstrap -> {user, settings, categories[], users[{id,name}]}`.
- Error contract: `{ok:false, code:'AUTH'|'FORBIDDEN'|'BAD_REQUEST'|'NOT_FOUND'|'LOCKED'|'ERROR', error:'<Hebrew>'}`.

- [ ] Write `tests/server.test.js` (setup idempotent; login ok with formatted phone; wrong pin → `AUTH`; 5 failures → `LOCKED`; no token → `AUTH`; deactivated user token → `AUTH`; member calling admin action → `FORBIDDEN`). Run → fail. Implement. Run → pass. Commit.

### Task 3: Server features

**Produces (actions, all return `data`):**
- Admin: `listUsers`, `saveUser {id?, name, phone, role, active, pin?}`, `listProjects {includeArchived}`, `saveProject {id?, name, address, active, coverBase64?}` (creates per-project Drive folder).
- `dashboard -> {projects:[{id,name,address,coverId,score,scoreColor,workers,equipment,issues,lastReport:{date,fileId}|null}]}` sorted by score asc; `CacheService` 60s, cleared on writes.
- `uploadPhoto {projectId, base64, mime} -> {fileId}` (shared anyone-with-link).
- `listPosts {projectId, filter:'all'|'open'|'closed', category?, offset, limit} -> {posts, hasMore}`; `getPost {id} -> {post, comments}`; `createPost {projectId,type,category,location,description,photoIds,assigneeId,responsible,dueDate}`; `addComment {postId,text,photoIds}`; `closePost {postId,text,photoIds}`; `reopenPost {postId,text}`.
- Post shape: `{id, projectId, type, category, location, description, photoIds[], authorId, authorName, createdAt, assigneeId, assigneeName, responsible, dueDate, status, color, closedBy, closedByName, closedAt, commentCount}`. Comment: `{id, postId, authorId, authorName, createdAt, kind, text, photoIds[]}`.
- Records: `listRecords {kind:'workers'|'equipment', projectId} -> {fields[], expiryColumns[], records:[{id, values{}, expiries{}, color}]}`, `saveRecord {kind, projectId, id?, values, expiries}`, `deleteRecord {kind, id}`.
- Reports: `listReports {projectId}`, `addReport {projectId, reportDate, base64, mime, fileName}`.

- [ ] Tests: issue needs ≥1 photo and ≤5; doc post has no status/color; close/reopen add system comments and flip status; dashboard counts + score match seeded data and Date-cell expiry; formula text round-trips as text; record with new expiry column added in sheet appears in `expiryColumns`. Run → fail. Implement. Run → pass. Commit.

### Task 4: Dev server

- [ ] `dev/server.js` (port `PORT`||8080): serves `web/`, overrides `/config.js` with `{apiUrl:'/api', photoUrl: id => '/drive/'+id}`, `POST /api` → `doPost`, `GET /drive/:id` → blob bytes; `dev/seed.js` seeds admin `0500000000`/`1234`, a member, 3 projects, workers/equipment with mixed expiries, issues/docs with generated JPEGs. Verify: `npm run dev` then `curl -X POST localhost:8080/api -d '{"action":"login","payload":{"phone":"0500000000","pin":"1234"}}'` → `ok:true`. Commit.

### Task 5: Frontend shell, login, dashboard

**Produces:** `api.js`: `api(action, payload) -> Promise<data>` (throws `ApiError{code,message}`; on `AUTH` clears token and routes to login), `getToken/setToken/clearToken`, `photoUrl(id, w)`. `dom.js`: `h(tag, props, ...children)`, `toast(msg)`, `confirmDialog(msg) -> Promise<bool>`, `sheet(contentEl) -> {close}`, `fmtDate(ymd)`, `fmtDateTime(iso)`, `avatar(name)`, `dots({red,yellow,green})`. `app.js`: hash router `#/login`, `#/`, `#/p/:id/{feed|workers|equipment|reports}`, `#/p/:id/new/{issue|doc}`, `#/post/:id`, `#/admin`.
- [ ] Build; verify in dev server at 390×844 that login → dashboard cards render with score badge and three dot rows. Commit.

### Task 6: Feed, post, new post with markup, drafts, share

**Produces:** `image.js`: `compressImage(file) -> Promise<Blob>`, `markupEditor(blob) -> Promise<Blob|null>`, `blobToBase64(blob) -> Promise<string>`. `drafts.js`: `saveDraft(d) -> id`, `listDrafts(projectId)`, `deleteDraft(id)`. `share.js`: `sharePost(post, project)`.
- [ ] New post: photo → markup (draw, undo, clear, done) → fields → send with progress; on failure draft saved (Review Focus 4: e2e test with API blocked shows "ממתין לשליחה", retry succeeds). Feed with filters + pagination; post page with comments, close/reopen with optional photo, share. Commit.

### Task 7: Workers/equipment, reports, admin

- [ ] Records list with color filter chips, search, add/edit form (fixed fields + date input per expiry column), delete with confirm; reports list + upload; admin users/projects. Verify in browser. Commit.

### Task 8: PWA, deploy, docs, e2e

- [ ] `manifest.webmanifest`, icons (PNG via Pillow from SVG design), `sw.js` network-first for same-origin GETs; `.github/workflows/deploy-safety-app.yml` (push to `main` on `safety-app/web/**` → Pages); `SETUP.md` Hebrew guide; `tests/e2e.mjs` Playwright flow (login → dashboard → new issue with markup → close → add worker → screenshots). Run `npm test` and `npm run e2e` → all pass. Commit, push.

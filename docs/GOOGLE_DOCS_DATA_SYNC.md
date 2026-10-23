# Google Docs Data Flow — Create, Load, Edit, Save, Sync, Reload

How the Google Docs web editor ("Kix") is reached and created, where the document comes from on load, what happens when you type, how edits are saved and pushed to other people in the document, how suggestions and comments ride on the same pipeline, and what happens on reload, offline and save failures.

Companion to [GOOGLE_DOCS_EDITOR_INTERNALS.md](GOOGLE_DOCS_EDITOR_INTERNALS.md), which covers the document model, mutation types, OT, canvas rendering, input, toolbar/menus and tabs. The Sheets equivalents are [GOOGLE_SHEETS_DATA_SYNC.md](GOOGLE_SHEETS_DATA_SYNC.md) and [GOOGLE_SHEETS_GRID_INTERNALS.md](GOOGLE_SHEETS_GRID_INTERNALS.md); Docs and Sheets share the same transport (`/save`, `/bind`, `/selection`, `/docos`), so differences are called out where they matter.

---

## 0. Method and evidence

| Item | Value |
|---|---|
| Date | 2026-10-22 |
| Client build | `docs.client_js_prod.en_GB.UA24OO9d7L8.es5.O`; server build header `X-Build: editors.documents-frontend_20261014.00_p3` |
| Browser | Two headless Chrome 155.0.8059.85 instances (separate profiles), macOS UA, 1440×900, DPR 2 |
| Document | A throwaway "Untitled document" owned by the user and shared "Anyone with the link → Editor". It started empty; probe text was added (up to 14 pages: 600 bold `BIGLINE nnnn …` paragraphs). Used as **anonymous editors**. The owner also had the document open in their own signed-in browser during the probe, so a third (signed-in) collaborator shows up in presence. |
| Sessions | Session A and session B, each its own browser, editing the same document at the same time. |

**Instrumentation** (injected before page scripts with `Page.addScriptToEvaluateOnNewDocument`):
- `XMLHttpRequest`/`fetch`/`WebSocket`/`Worker`/`BroadcastChannel` hooks recording method, URL, headers, body, streaming progress chunks and responses, timestamped with `performance.now()`;
- a canvas `fillText` watcher for marker strings (shared clock between network and paint);
- a `MutationObserver` on the "Document status: …" label;
- CDP `Network` events (used alone, without hooks, for the offline runs in §7.3–7.4);
- CDP `Input.dispatchKeyEvent`/`insertText`, `Network.emulateNetworkConditions` and `Network.setBlockedURLs` for fault injection;
- `curl` without cookies for the URL routes (§2).

Static reading: the bundles were exported, beautified with js-beautify and read by hand plus four parallel code-reading passes (boot/load, model/OT, save/sync, rendering/UI/routing). Cross-tab times were aligned with `performance.timeOrigin` (±10 ms).

**Labels:**

| Label | Meaning |
|---|---|
| **[RT]** | Observed at runtime |
| **[CODE]** | Read in the shipped JS, as `module:line` in the js-beautify'd bundles (`kix_core`, `kix_app`, `kix_tertiary`, `kix_pre_tertiary_deps`, `kix_docos`). Minified names are build-specific. |
| **[INF]** | Inferred, with the reasoning given |

Identifiers are redacted: `<id>` is the document id, `<sid>` a 16-hex session id, `ANONYMOUS_…`/`PREF_…` anonymous user ids, `<owner>` the owner's name, `<token>` per-change tokens.

---

## 1. The whole picture in one diagram

```
 docs.new ─302─► /document/u/0/create ──(signed in)──► server creates the doc ─► editor HTML ─► client replaceState → /document/d/<id>/edit
 /document/d/<id>/edit  ──────────────────────────────────────────────────────────────┐
                ┌────────────────── GET /document/d/<id>/edit  (no-cache, no-store) ───┘─────────────────────────┐
                │ 1. server-rendered chrome: menubar + toolbar markup (Closure goog-ui classes)                  │ ← first paint 0.6–0.9 s
                │ 2. _docs_flag_initialData = {…1300 flags…}                                                      │   (chrome, empty page)
                │ 3. <script id=base-js src=…/m=kix_core>  →  KX_startKix() → _createKixApplication(sid, …)     │
                │ 4. DOCS_warmStartDocumentLoader.startLoad(rev, revMac, modelVersion, …)                        │
                │ 5. DOCS_modelChunk = {"chunk":[mutations…],"revision":N}; loadModelChunk(…)   × N chunks        │ ← whole document inline
                │ 6. endLoad()                                                                                     │
                └──────────────────────────────────────────────────────────────────────────────────────────────────┘
   model = empty "\u0003\n" + replay of the chunk mutations → layout → canvas paint (first text ~1.0 s, interactive ~1.0–1.1 s)
        │
        ├─ kix_app, kix_docos, kix_tertiary, … lazily (immutable cache)
        ├─ POST /docos/p/sync      comments/suggestion threads
        ├─ GET  /test ×2, POST /bind count=0, GET /bind (streaming)   realtime channel (BrowserChannel VER 8)
        └─ POST /selection         my caret/selection presence

 Typing:  key → off-screen iframe contenteditable → typeChar → mutation {"ty":"is",…} applied to LOCAL model → canvas repaint (~20–50 ms)
          → "Saving…" (≈35 ms) → POST /save {rev, bundles:[{commands:[…],sid,reqId}], selection}  (200 ms throttle, 1 in flight)
          → ack {revisionRanges:[[n,n]], metadata{needsTransformOnClient, serverRevision}, ackMessages} → "Saved to Drive" (≥2 s after the edit)
          → every other session receives the mutation on its /bind stream, transforms it against its pending edits, repaints
          → the author's own /bind gets {"ty":"null"} for the same revision (~15 ms before its HTTP ack)
```

---

## 2. Creating a document and URL routing

### 2.1 Creating a document [RT redirects][CODE]
| URL (no cookies) | Result [RT] |
|---|---|
| `https://docs.new`, `https://doc.new` | `302 → /document/u/0/create?usp=dot_new` |
| `/document/create`, `/document/u/0/create?usp=docs_home`, `/document/create?title=Hello` | `302 → accounts.google.com/ServiceLogin?service=wise&passive=1209600&osid=1&continue=…&followup=…&ltmpl=docs` |
| `/document/`, `/document/u/0/` (Docs home) | `302 → ServiceLogin` (same) |

- Creating needs a signed-in account; anonymous users are sent to sign-in. Creation was **not** run at runtime: it would have made a document in the user's Drive.
- **File ▸ New ▸ Document** is the action `docs-document` ("New document"). It builds `https://docs.google.com/document/[u/<n>/]create` (or `/fsip/create`) and opens it; other types use `spreadsheets/create`, `presentation/create`, and the client-side-encrypted `…/create?ee=true` / `encrypted/create` [CODE kix_app:78446–78523, kix_core:18884].
- **The editor is served at the `/create` URL, then the client rewrites the address bar.** `Ysf` calls `history.replaceState` with the URL built by `Xsf`, which, when the path ends in `/create` (or `/copy` behind a flag), substitutes the server-provided canonical path `docs-crp` (`/document/d/<newid>/edit`) and query `docs-crq` [CODE kix_core:93977–93995]. [INF] So a new document gets its id on the server during that one request, and the page never reloads to reach `/edit`.
- **Offline / client-id creation** (`OEk`): a document created while offline gets a client-generated id; on reconnect the client sends `POST <base>/create?newDocId=<clientId>&platform=web&offlinesource=fg` with body fields `newDocId`, `title`, `initialCommands` (the JSON mutation list), `folder`, `sourceDocId`, `nestedDrawings`, `escherLegacyControl`; HTTP 434 is handled specially [CODE kix_app:95100–95130].
- **Make a copy**: POST `<doc>/copy` (or `/copyrevision` for a version), params `id`, `title`, `copyComments`, `includeResolvedCommentsOnCopy`, `copiedFromTrash`, `resourcekey`…; the new doc opens at `docs-sup + "/d/" + newId + "/edit"` [CODE kix_app:87525–87640]. Anonymous: `GET /copy` → `302 → ServiceLogin` [RT].

### 2.2 URL routes [RT `curl`, anonymous]
| Path under `/document/d/<id>/` | Status, size | What it is |
|---|---|---|
| `edit` (also `edit?usp=sharing`) | 200, 513 KB | Full editor. `docs-egn:"3"`, `docs-crp:"/document/d/<id>/edit"` |
| `view` | 200, 513 KB | Same editor bundle in view route: `docs-egn:"1"` |
| `comment` | 200, 513 KB | Commenter route: `docs-egn:"8"` |
| `preview` | 200, 461 KB | Chrome-less preview: `docs-egn:"7"`, omnibox off |
| `edit?rm=minimal` / `edit?rm=demo` | 200, 461 / 497 KB | Reduced chrome (`docs-crq:"rm=minimal"`) / demo mode |
| `mobilebasic` | 200, 286 KB | **Server-rendered HTML** of the document (`div.app-container > div.doc-container > div.doc > div.doc-content`) plus a small mobile-web JS chunk. No canvas, no model chunks |
| `export?format=pdf\|docx\|odt\|rtf\|epub\|md\|txt` | `307 → https://doc-…-docstext.googleusercontent.com/export/<signed path>` | Export is rendered on a separate host via a signed URL. Works anonymously for a link-shared doc. `txt` has a BOM and CRLF line ends |
| `export?format=html` | 200, 72 KB, `Content-Disposition: attachment; filename="Untitled document.html"` | Static HTML: `<body class="c2 doc-content"><p class="c1"><span class="c3">…` with generated class CSS |
| `copy`, `template/preview` | `302 → ServiceLogin` | Need sign-in |
| `pub` | 401 | Not published (published docs live at `/document/d/e/<pubId>/pub` [CODE kix_tertiary:244467]) |
| (no suffix) | `302 → /document/d/<id>/` | Redirects towards the editor |
| `htmlview`, `revisions` | 404 | |
| unknown id `/document/d/AAAA…/edit` | 404 | |

Route recognition in the client: `/create`; `/comment`, `/edit`, `/htmlview`, `/preview`, `/view` (with `/r/<rev>` stripped); `/open?id=` → edit; offline routes `/offline/edit|view|comment|viewcomments|error|hs` [CODE kix_core:181688–181709, 97445–97458, 924–929].

### 2.3 Query parameters and fragments
- **`?tab=t.<id>`**: the document tab. The first tab's internal id is `""`, shown as `t.0`; others are `t.<random>` (e.g. `t.hccbso3pt36y` [RT]). Loading `/edit` turns the URL into `/edit?tab=t.0` by `replaceState` [RT][CODE kix_core:90722–90768]. Switching tabs uses **`pushState`** (one history entry per tab switch); heading/bookmark position updates use `replaceState`. An unknown `?tab=t.zzz` still returns 200 [RT]; the client resolves it.
- **Fragments**: `#heading=h.<id>`, `#bookmark=id.<id>`, `#task=<id>` move the caret and scroll [CODE kix_core:92363–92387, 90803–90834].
- **Stripped params**: after load the client removes tracking/one-shot params listed in the flag `docs-uptc` (`usp`, `urp`, `utm_*`, `authuser`, `ouid`, `fromCopy`, `ts`, `invitetoshare`, … 47 names) with `replaceState` [RT flag][CODE kix_core:94013].
- `resourcekey` and `authuser` are carried into requests; `?Debug=true` / `?debug=true|pretty` / `?jsmode=DU` mark debug mode [CODE kix_core:74717–74720].

### 2.4 Same bundle, different modes
`/edit`, `/view`, `/comment` and `/preview` all ship the same `m=kix_core` bootstrap and the same inline model chunks [RT]. What differs is the flag set (`docs-egn`, `docs-crp`, a few feature flags) and therefore which UI the client builds [RT diff of `_docs_flag_initialData`]. Inside the editor the **mode switcher** (Editing / Suggesting / Commenting / Viewing / "Ask to edit") changes behaviour without a reload (see §6 and the editor report §11).

---

## 3. Initial load: where the document comes from

### 3.1 One HTML document carries the whole model [RT]
`GET /document/d/<id>/edit`:
- `Cache-Control: no-cache, no-store`, so every load is a fresh server snapshot.
- Sizes: empty doc 235 KB decoded / 52 KB transferred; the 14-page doc **513 KB decoded / 61 KB transferred**.
- **No server-rendered document text.** Unlike Sheets (which ships an HTML `<table>` of the first 100 rows), Docs ships the chrome markup (menubar, toolbar) as HTML and the document only as data; the text appears when the canvas first paints.

In document order (byte offsets from the empty-doc page [RT][CODE inline scripts]):

| Offset | Content |
|---|---|
| 4,978 | `DOCS_timing = {}` and `pls` mark |
| 6,225 | Web-font `FontFace` creation |
| 9,383 | `<script src=chrome-extension://ghbmnnjooekpmoecnnnilnnbdlolhkhi/page_embed_script.js>` (Docs Offline extension hook) |
| 36,075 | `_docs_flag_initialData = {…1,312 keys…}` (feature flags and config) |
| 103,610 | KixCss, `<link rel=preload …m=kix_core>` |
| 165,956–202,485 | **server-rendered toolbar/menubar DOM** (`sdb`/`edb` marks) |
| 206,351 | `<script id="base-js" src="/_/docs/_/js/k=…/m=kix_core">` |
| 206,547 | `DOCS_initializeModules(…,'kix_core',…)`; if `_createKixApplication` is missing, a `sendBeacon('/document/jserror?error=JS+binary+load+failure…')` and the "Loading issue" dialog |
| 208,650 | `KX_startKix()` → `_createKixApplication(sid, config, …33 args)` |
| 230,580 | `DOCS_warmStartDocumentLoader.startLoad(2.0, '<revMac>', 45.0, 0.0, [45,""], null, null)` |
| 230,808 | `DOCS_modelChunk = {"chunk":[…],"revision":2}; DOCS_warmStartDocumentLoader.loadModelChunk(DOCS_modelChunk); DOCS_modelChunk = undefined` (one script per chunk) |
| 233,390 | `DOCS_warmStartDocumentLoader.endLoad()` |
| 234,497 | `setServerValues({slbc, slce, …})` server latency breakdown |

`startLoad` arguments [CODE kix_core:129368, 17285]:

| Arg | Example | Meaning |
|---|---|---|
| 1 | `16.0` | model revision the chunks represent |
| 2 | `'<revMac>'` | revision MAC, echoed later as `arat=` (with `ar=<rev>`) on `/test` and `/bind`, and as `revMac` on `/scripts/uiready` |
| 3, 4 | `45.0`, `0.0` | modelVersion, featureVersion |
| 5 | `[45,""]` | feature bitset `[version, base64 bits]` (`[2147483647,"AAE="]` on the 14-page doc; why it changed was not established) |
| 6 | `null` | last-modified server timestamp |
| 7 | `null` | unknown |

The first argument of `_createKixApplication` is the **session id** (`sid`) used on every later request (`/save?…&sid=`, `/bind`, `/selection`, `/docos/p/sync`) [RT value match]. Arg 24 is the initial tab (`"t.0"`).

### 3.2 Model chunks [RT][CODE kix_core:31894–31921]
A chunk is a **list of the same mutations the editor sends when you type**, replayed onto an empty model (`"\u0003\n"`). The whole empty document at revision 2 is five style mutations, and they only carry **differences from the built-in defaults** (`_i: true` = inherit):
```js
DOCS_modelChunk = {"chunk":[
  {"ty":"as","st":"document","si":0,"ei":0,"sm":{"ds_lhs":1,"ds_ulhfl":false}},
  {"ty":"as","st":"headings","si":0,"ei":0,"sm":{"hs_t":{"sdef_ps":{"ps_sa":3,"ps_sb":0,…},"sdef_ts":{"ts_fs":26,…}},
                                                "hs_h3":{"sdef_ps":{"ps_sb":16,…},"sdef_ts":{"ts_fgc2":{"hclr_color":"#434343","clr_type":0},…}},…}},
  {"ty":"as","st":"language","si":0,"ei":0,"sm":{"lgs_l":"en"}},
  {"ty":"as","st":"paragraph","si":1,"ei":1,"sm":{"ps_al_i":true,"ps_ls_i":true,"ps_sb_i":true,…}},
  {"ty":"as","st":"text","si":0,"ei":1,"sm":{"ts_ff_i":true,"ts_bd_i":true,"ts_fs_i":true,…}}],"revision":2};
```
With content, each chunk starts with **one insert of the next slice of text** (paragraphs separated by `\n`), followed by the style runs inside that slice:
```js
{"ty":"is","ibi":1,"s":"PROBE alphaBBBAAA\nSecond line SYNC1\nBIGLINE 0001 lorem ipsum …"},   // 4,011 characters
{"ty":"as","st":"document",…}, {"ty":"as","st":"headings",…}, {"ty":"as","st":"language",…},
{"ty":"as","st":"paragraph","si":18,"ei":18,"sm":{…}}, {"ty":"as","st":"paragraph","si":36,"ei":36,"sm":{…}}, …, {"ty":"as","st":"text",…"sm":{"ts_bd":true,…}}, …
```
- **Large documents are split into several chunks, all inline.** The 14-page doc had **12 chunks of ~4,050 text characters (61–65 mutations) each**, every chunk tagged with the same `revision` [RT]. There is no follow-up fetch for more document data (no equivalent of Sheets' `/streamrows`) [RT][CODE: no chunk-fetch endpoint in any bundle].
- The client checks that the first chunk's revision equals the `startLoad` revision (`cj` error otherwise) and can merge queued parts before applying [CODE kix_core:33845–33915].
- The only other model fetch is a "last viewed revision" snapshot (`lvr`/`lvrat`, response `chunkedSnapshot`) for "see what changed" features [CODE kix_tertiary:343759–343772].

### 3.3 Boot order and timing [RT][CODE]
- kix_core runs `KX_startKix()`, which creates the app; kix_app is preloaded at creation (flag `kix-epamikf`) and loaded at `coe`; kix_docos, kix_tertiary and kix_pre_tertiary_deps are flag-driven preloads; smaller modules (`datetimeresources`, `voice`, `kix_explore`, `kix_approvals`, `peoplehovercard`, `emojidata`) are lazy [CODE kix_core:188115–188247, 108062–109169].
- Every JS module URL is derived from the `#base-js` URL by changing `m=` and is served `Cache-Control: public, max-age=31536000, immutable`, so warm reloads take them from disk cache [RT][CODE kix_core:105991–106015].

`performance.mark` timeline (ms from navigation; empty doc cold / 14-page doc warm) [RT]:

| Mark | Empty | 14 pages | Meaning [CODE where set; meaning INF] |
|---|---|---|---|
| TTFB | 439 | 415 | |
| first-paint / FCP | 740 / 860 | 592 / 612 | chrome only (menus, toolbar, empty page frame) |
| `soa` | 892 | 915 | sync objects available |
| `lsi` | 940 | 935 | local store initialised (none here) |
| `pqc` | 946 | 939 | pending-command queue created |
| `eac` | 1006 | 966 | end of app creation (inline `setTime('eac')`) |
| `mmr` | 1069 | 969 | model metadata received (`startLoad`) |
| `fmpr` / `afmps` | 1071 | 971 | first model part received / apply start |
| `sfr` → `efr` | 1077 → 1082 | 977 → 1000 | start / end of first render (first layout + canvas paint) |
| `icov` | 1084 | 1001 | initial content visible |
| `mlc` | 1090 | 1018 | model load complete (`endLoad`) |
| `crt` | 1093 | 1018 | content render time (next frame) |
| `coe` = `mark_interactive` | **1112** | **1028** | editor interactive |
| `alc` | 1343 | 1396 | kix_app controllers built |
| `fcoe` = `mark_fully_loaded` | 1410 | 1433 | |
| DOMContentLoaded | 1092 | 1034 | |

So the full 14-page document is in memory and painted ~1.0 s after navigation; only the visible pages are drawn (editor report §4).

### 3.4 Requests after boot [RT]
Warm reload, CDP Network log, ms from the navigation request:

| t | Request | Purpose |
|---|---|---|
| 52 → 515 | `GET /edit` | HTML + inline model |
| 586 | `m=kix_core` (cache) | |
| 596 | `GET /document/manifest.json` | PWA manifest |
| 817–818 | `m=kix_nestedsketchycore`, `m=kix_app` | drawings core, app |
| 818 | `POST /docos/p/sync` body `p=[[]]` → `[["sr",null,<ts>],["di",20]]` | comment/suggestion threads (empty) |
| 821 | `GET ssl.gstatic.com/docs/common/netcheck.gif` | connectivity probe (flag `docs-obsImUrl`) |
| 1127–1128 | `m=kix_docos`, `m=kix_pre_tertiary_deps`, `m=kix_tertiary` | comments UI, the rest of the editor |
| 1176 | `POST /document/font/getmetadata` `families=Amatic SC,Caveat,…&useAllSubsets=true&format=woff2` | font menu metadata |
| 1176 / 1534 | `GET /test` ×2 | BrowserChannel connectivity test |
| 1176 | `GET /trash/read` → `{"TRASHED":false}`, `GET /peruserchrome` → `{}` | trash state; per-user star/badges/owner info |
| 1994 | `GET /drivesharing/clientmodel` | Share dialog model |
| 2042 | `GET /scripts/getitems` → `[["ger"],["di",15]]`, `POST /scripts/uiready?ctx={smId,cur,rng,rev,revMac,ssid,docId,app:"KIX"}` | Extensions menu items; Apps Script "UI ready" |
| 2074 | `POST /bind count=0`, then `GET /bind` (streaming) | realtime channel |
| later | `POST /selection` | publish caret |
| 2042–2098 | `m=datetimeresources`, `voice`, `kix_explore`, `kix_approvals`, `peoplehovercard`, `emojidata` | lazy modules |
| — | third party: `content-espresso-pa.googleapis.com/v1/prewarm`, `appsgenaiserver-pa…/genai/getSettings`, `…/quotaSummary`, `peoplestack…` (401 anonymous), `ogads-pa…GetAsyncData` (Google bar), `contacts.google.com/widget/hovercard`, `play.google.com/log`, `csp.withgoogle.com` HEARTBEAT | AI features, people, logging |

### 3.5 Local storage [RT][CODE]
- Anonymous session: **no service worker controlling the page, no IndexedDB, no workers**. localStorage only holds `kx-e-v`, `kx-e-f`, `kx-e-n`, which are a store of **pending JS error reports**, not document data [RT][CODE kix_core:109910–109921].
- The offline store is an IndexedDB database `"GoogleDocs"`, opened only when config `ecso` is set **and** Chrome, IndexedDB, BroadcastChannel/SharedWorker and a secure context are available (schema version flag `lssv:7`, open timeout `docs-localstore-iort:10000`). Offline opt-in is `localStorage['docs-oiouid']` matching flag `docs-offline-lsuid` [CODE kix_core:95732–95753, 74657–74669]. Not testable anonymously.
- A reload-loop guard (`docs-safereloader-count-<docId>`, max 5) stops automatic reload loops [CODE kix_core:97912–98348].

---

## 4. Typing: from keystroke to "Saved to Drive"

### 4.1 Timeline [RT]
Typing `PROBE alpha` (60 ms between keys) into the empty document, session A:

| t (ms) | Event |
|---|---|
| 0 | first key `P` |
| ~20–50 per key | canvas repaints the whole line run (`fillText("‭PROBE a‬")` …) **before any network traffic**: the mutation is applied to the local model first |
| 33 | status **"Saving…"** |
| 230 | **`POST /save`** #1: `is ibi:1 "PRO"` (everything typed in the 200 ms window) |
| 621 | ack: revision 3 |
| 663 | `POST /save` #2: `is ibi:4 "BE alp"` (typed during the round trip) |
| 1038 | ack: revision 4 |
| 1125 | `POST /save` #3: `is ibi:10 "ha"` |
| 1533 | ack: revision 5 |
| 3343 | status **"Saved to Drive"** (1.8 s after the last ack) |

- **One `/save` in flight at a time.** Keys typed while waiting are batched into the next bundle, sent 40–90 ms after the previous ack. Round trips were 370–630 ms.
- **One revision per bundle**, not per mutation: three Backspaces went out as one bundle of three `ds` mutations and became one revision [RT]. (Sheets assigns one revision per command.)

### 4.2 The `/save` request [RT]
`POST /document/d/<id>/save?id=<id>&sid=<sid>&vc=1&c=1&w=1&flr=0&smb=[…]&includes_info_params=true&cros_files=false&nded=false&tab=t.0`, form-encoded:

| Field | Example | Meaning |
|---|---|---|
| `rev` | `2` | the client's **base revision**: the last server revision applied locally |
| `bundles` | `[{"commands":[{"ty":"is","ibi":1,"s":"PRO"}],"sid":"<sid>","reqId":0}]` | the batched mutations; `reqId` increments per bundle |
| `selection` | `{"ty":"mc","cl":{"loc_type":0,"si":4,"aps":false,"sbi":false},"sr":[],"csr":null,"asr":null,"al":null,"osr":[],"ns":null}` | caret/selection after the edit (presence piggybacks on saves) |
| `blobIdMap`, `syncReason` | — | optional [CODE kix_app:95338–95354] |

Mutations seen while typing [RT] (full catalogue in the editor report §8):

| Action | Mutations |
|---|---|
| Type text | `{"ty":"is","ibi":1,"s":"PRO"}`: insert `s` **before** index `ibi`. Text starts at index 1 (index 0 is the section start `\u0003`) |
| Enter | `{"ty":"is","ibi":12,"s":"\n"}` + `{"ty":"as","st":"paragraph","si":12,"ei":12,"sm":{"ps_al":0,"ps_ls":1.15,"ps_hd":0,…,"ps_al_i":false,…,"ps_ts":{"cv":{"op":"set","opValue":[]}}}}`: a new paragraph mark plus its full paragraph style |
| Backspace ×3 | `{"ty":"ds","si":23,"ei":23}`, `{"ty":"ds","si":22,"ei":22}`, `{"ty":"ds","si":21,"ei":21}`: inclusive ranges, not merged |
| Bold (⌘B) on a selection | `{"ty":"as","st":"text","si":13,"ei":24,"sm":{"ts_ff_i":true,"ts_bd_i":false,"ts_bd":true,"ts_tw":400}}` |
| Undo (⌘Z) | `{"ty":"mlti","mts":[{"ty":"is","ibi":21,"s":"i"},{"ty":"as","st":"bookmark_range",…"brs_id":{"cv":{"op":"set","opValue":[]}}},{"ty":"as","st":"comment",…"cs_cids":…},{"ty":"as","st":"doco_anchor",…},…]}`: the re-insert plus an explicit reset of every style type on the re-inserted text |

### 4.3 The `/save` response (ack) [RT]
```
)]}'
{"revisionRanges":[[3,3]],
 "metadata":{"needsTransformOnClient":false,"serverRevision":2},
 "ackMessages":[{"c":[[{"ty":"null"},1792672974685,"ANONYMOUS_…",3,"<sid>",0,null,null,false]],
                 "mv":0,"fv":0,"mfb":[0,""],"t":"<token>"}]}
```
- `)]}'` is the anti-JSON-hijacking prefix.
- `revisionRanges`: the revision(s) this bundle became. `serverRevision` is the head before it; equal to the sent `rev` means nobody edited in between.
- `ackMessages` has exactly the shape of a `/bind` type-0 change message (§5.2), with the author's own commands replaced by `{"ty":"null"}`. The client processes whichever of the HTTP ack and the `/bind` echo arrives first and drops the second as stale [CODE kix_app:93605–93632].
- `mv`/`fv`/`mfb` are model/feature version fields; they were 0 in these acks until the add-tab bundle, from which on they read 60 (§6.5).

### 4.4 Batching rules [CODE][RT]
- **200 ms throttle** (`sIi`, THROTTLE mode): the first edit starts a 200 ms timer which later edits do *not* restart; everything typed inside goes in one bundle [CODE kix_app:33852–33890, 112912]. The first save at +230 ms matches.
- **Early send**: if the timer has been running more than 400 ms when an edit arrives, send immediately (flag `docs-etsonc`) [CODE kix_app:33880].
- **One request in flight**: no send while a bundle is unacknowledged or a request is outstanding; re-checked every 200 ms [CODE kix_app:33999–34011, kix_core:33764, kix_app:154051].
- **`reqId`** is a counter; all edits between two sends share one `reqId`, which is why a bundle becomes one revision [CODE kix_core:33777, 130540].
- **Selection-only changes** wait 200 ms too and go to `/selection` (§4.6).

### 4.5 The status indicator [CODE][RT]
- "Saving…" appears immediately (33–35 ms after the key [RT]) and is **held at least 2,000 ms**, restarting on each new edit; then an in-flight state is held 300 ms before **"Saved to Drive"** [CODE kix_core:98637–98692]. Observed: "Saved to Drive" ~2.3 s after the last keystroke and ~1.8 s after the last ack.
- The caption collapses to the cloud icon 3 s later [CODE kix_app:89431]. Clicking the icon shows "All changes saved to Drive — Every change that you make is automatically saved to Drive" [RT].
- Labels: "Saving…", "Saved to Drive", "Saved to this device" (offline store), "Working offline"/"Trying to connect…", "Waiting to save…" (encrypted file offline). The aria label is `"Document status: " + label + "."` [CODE kix_app:88959–89562].

### 4.6 Presence: `/selection` [RT]
Moving the caret or changing a selection without editing sends `POST /selection` with `rev=<base>&selection={…}` and gets `)]}'{}` back. Example after Shift+Home: `{"ty":"mc","cl":{"loc_type":0,"si":13,…},"sr":[[13,23]],"csr":[13,23],"asr":[13,23],"al":{"loc_type":0,"si":24,…},"osr":[],"ns":null}`. Field meanings are in the editor report §6.

### 4.7 Large edits: `/upload/blob/document` [RT][CODE]
Inserting ~600 bold paragraphs at once (`Input.insertText`) did **not** use `/save`:
```
POST /upload/blob/document?includes_info_params=true&cros_files=false&nded=false&tab=t.0&upload_protocol=multipart
Content-Type: multipart/form-data; boundary=scotty-…        X-Same-Domain: 1   X-Rel-Id: …   X-Build: editors.documents-frontend_…
body: Blob (the same rev/bundles payload)
```
- The ack had the same `revisionRanges`/`ackMessages` shape (it became revision 16).
- The author's own `/bind` echo carried the **full `mlti`** (a 601 KB frame), not a `null`.
- Threshold: request bodies over `docs-net-udmi` = 500,000 characters take the upload path; the deadline is 40 s instead of 20 s [CODE kix_app:153923–153975].

### 4.8 Server-originated mutations [RT]
After an edit settles, the server pushes its own changes on `/bind` to every session:
- **Spellcheck** results: `{"ty":"as","st":"spellcheck","si":13,"ei":28,"sm":{"sc_ow":null,"sc_id":"","sc_sm":{"cv":{"op":"set","opValue":[]}},"sc_sl":null,"sc_sugg":{"cv":{"op":"set","opValue":[…]}}}}`, about 0.3 s after the edit's ack (0.8 s after the save was sent), one per paragraph after a large insert. They do **not** create a revision: the message carries the revision of the edit it annotates (`…,"ANONYMOUS_…",12,null,…` for the edit that became revision 12), no session id, the same `t` token as that edit, and `"cem":{"as":["0",12]}`. Such transient messages are expected at the current revision rather than the next one [CODE kix_app:34471]. `spellcheck` is a *transient* style: the client never sends it, and inserting inside its range drops it [CODE kix_core:23055, kix_app:117905].
- **Language detection**: `{"ty":"as","st":"language","sm":{"lgs_l":"en"}}`.

### 4.9 `assistwriting` (Smart Compose) [RT][INF]
Every keystroke also POSTs to `content-espresso-pa.googleapis.com/v1/assistwriting` with the paragraph text up to the caret, e.g. `[["PROBE alpha\nSecond line S",null,"en-GB",null,1,["Untitled document"],"5",null,"<id>","<token>",[1,5,6,7],null,1],[2]]` → `[null,[null,null,19],"en"]` (no suggestion). [INF from the consumer code] This is Smart Compose: a suggestion is offered only at the end of a word and drawn as inline ghost text; the client rate-limits it to 10 calls per 2 s [CODE kix_app:46130–46170, 20007–20035]. It is separate from saving.

---

## 5. Real-time sync: how other people see changes

### 5.1 The `/bind` channel [RT][CODE]
- Closure **BrowserChannel VER 8**, the same transport as Sheets:
  1. `GET /test?MODE=init`, then `GET /test?TYPE=xmlhttp` (detects buffering proxies);
  2. `POST /bind?…&RID=…` with `count=0` opens the channel;
  3. `GET /bind?…&RID=rpc&SID=<channel>&AID=<last array id>&CI=0&TYPE=xmlhttp` is a long-lived streaming response, re-issued as it completes.
- Extra query params on every `/bind`: `id`, `sid` (document session), `tab=t.0`, `lsq` (last sequence processed), `u=PREF_…`, `vc=1&c=1&w=1`, `flr=0`, `gsi`, `smb=[2147483647, "<bits>"]`, `cimpl=0`, `ar`/`arat` (revision + revision MAC), `X-Same-Domain: 1` header [RT][CODE kix_app:153652–153718].
- **Framing**: each chunk is `<length>\n<JSON>` with JSON `[[arrayId,[type, <sequence>, payload]]]`. The first frame is `[[0,["c","<SID>",null,8]]]`; keep-alives are `[[n,["noop"]]]` [RT].
- The second element is a per-message **sequence number**, not a timestamp (it starts at a timestamp-like base and increases by 1–2 per message). Messages with a sequence ≤ the last seen are dropped; the last one is sent back as `lsq` on reconnect [CODE kix_app:94746–94752, 153676].
- Reconnects back off 7 s → 45 s with ±15 % jitter; an `online` event resets the delay. Back-channel timeout 45 s; forward-channel 10–20 s [CODE kix_app:94711, kix_core:102243].
- Hibernation: after 20 min hidden and idle with nothing pending the channel pauses and pings `/hibernatestat` every 30 min [CODE kix_app:95177–95241] (not exercised for Docs; verified for Sheets).

### 5.2 Message types
[RT where an example is shown; otherwise CODE kix_app/kix_docos/kix_tertiary as cited]

| Type | Payload | Meaning |
|---|---|---|
| `0` | `{"c":[[<command>, <ts>, "<userId>", <revision>, "<sid>", <reqId>, null, null, false]], "mv", "fv", "mfb", "t":"<token>"}` [RT] | **document changes**. Others get the full command; the author gets `{"ty":"null"}` (except for blob uploads, §4.7) |
| `1` | `{"FILE_SIZE":7648,"THUMBNAIL":true,"INDEXABLE_TEXT_MODEL_REVISION":true,"LAST_DIFFABLE_REVISION":true,"HEAD_REVISION_SIZE":7648}` [RT] | document metadata after saves; also `TITLE`, `ACL`, `QUOTA_STATUS`, `CONTENT_LOCK_TYPE` [CODE kix_app:96438] |
| `5` | `{sid, userId, displayName:"Anonymous Wombat", givenName, userType:2, isAgent, color, isActive, isNew, isMe, photoUrl, chatImplementation:0, writeContentBit:1, profileId}` [RT] | collaborator **joined** (own join = channel connected) |
| `6` | `{sid}` | collaborator left |
| `7` | `{sid, msg}` | chat |
| `8` | — | size/post/emoji limits |
| `9`, `12` | — | comments updated / changed → `/docos/p/sync` [CODE kix_docos:20326, 9315] |
| `10` | `{"selection":[<selection>, <ts>, "<userId>", <rev>, "<sid>", …]}` [RT] | a collaborator's caret/selection |
| `13` | — | Apps Script messages |
| `15` | `gaiaSessionIdentifier` | |
| `25` | `{fileLockedReason}` | file locked |
| `26` | — | blob/Office export state |
| `33`, `34` | — | tasks changed / task limit |
| `43` | — | change too large → reload flow (§7.5) |
| `45` | — | agent (AI) error |

### 5.3 Applying a remote change [RT][CODE]
Session A typed ` SYNC1` while B watched (clocks aligned):

| t (ms) | Session | Event |
|---|---|---|
| 0 | A | starts typing |
| 196 | A | canvas shows `Second line SYNC` (local, before the network) |
| 218 | A | `POST /save` `is ibi:24 " SYNC"`, `rev=11` |
| 666 | A | own `/bind`: `{"ty":"null"}` for revision 12 |
| **675** | B | `/bind`: `{"ty":"is","ibi":24,"s":" SYNC"}`, revision 12 |
| **676** | B | B's canvas paints `Second line SYNC` (**458 ms after A sent it**) |
| 681 | A | HTTP ack: revision 12 |
| 1009–1011 | A + B | server spellcheck `as` for the paragraph |
| 1200 / 1222 | B | revision 13 (`"1"`) received / painted |

Pipeline in code [CODE kix_app:93273–93744, 34406–34471]:
1. Parse each change, push it on one ordered queue; consecutive changes from the same session are merged.
2. Check revision continuity: start < current+1 → stale, drop; start > current+1 → **gap → `POST /delta` catch-up**; otherwise apply.
3. **Transform** the incoming mutations against every pending local bundle (sent, then unsent), and rewrite the pending bundles against them; transform the local selection too.
4. Apply through the normal model path (not queued for saving), fire change events, re-layout and repaint the affected tiles.
5. Own-session messages retire the oldest sent bundle (matching `reqId` and `sid`) and advance the revision; a 30 s watchdog requires the ack's revision to also appear on the channel, else catch-up reason 2 [CODE kix_app:93318, 105726–105767].

### 5.4 Two people typing at the same place at the same moment [RT]
A typed `AAA` and B typed `BBB` at the same instant, both at the end of line 1 (`ibi:12`):

| t (ms) | Event |
|---|---|
| 213 / 219 | A and B both `POST /save` with **`rev=13`**: A `is 12 "AAA"`, B `is 12 "BBB"` |
| 594 | A's ack: revision **14**, `serverRevision:13` |
| 598 | B's `/bind` delivers A's `is 12 "AAA"` (untransformed) **before B's own ack**; B transforms it against its pending `BBB` |
| 638 | B's ack: revision **15**, `serverRevision:14`, `needsTransformOnClient:false`: the server transformed B's insert itself |
| 641 | A's `/bind` delivers B's insert as `is 12 "BBB"` |
| end | Both sessions **and** the server export read `PROBE alphaBBBAAA` |

- The server imposes one total order of revisions and transforms later bundles past earlier ones. **On an insert/insert tie at the same index, the later-sequenced insert lands to the left** (`BBB` before `AAA`).
- The client rule matches [CODE kix_app:117874, 34406]: when B rebases, its pending (local) ops get priority, so its `BBB` stays at 12 and the incoming `AAA` shifts to 15; when A applies B's server-transformed `is 12 BBB`, the result is the same.
- **`needsTransformOnClient:true`** makes the client block sending, wait (up to 5 s) until it has applied `serverRevision`, move all sent bundles back to unsent and resend them rebased; after 5 s it falls back to `/delta` [CODE kix_app:95500, 30861–30918]. Not observed: for plain-text documents the server transforms.

### 5.5 Presence [RT][CODE]
- **Remote carets are DOM elements**, one `div.kix-cursor` per collaborator inside `.kix-appview-clipped-ui-elements-container`, positioned with `left/top` in page pixels: a `div.kix-cursor-caret` (border in the user colour, height = line height), a small `div.kix-cursor-top` flag and a `div.kix-cursor-name` label (hidden until they move or you hover). The local caret is the same widget with `id="kix-current-user-cursor-caret"` and `docs-text-ui-cursor-blink` [RT]. The name flag fades in on movement and hides 1.3 s later [CODE kix_core:87736, 81154].
- **Remote selections** are painted on the canvas (UI layer `collaborator-cursor`/`selection`), not DOM [CODE kix_core:77080].
- Colours come from an 11-colour palette, de-duplicated per profile id on the client [CODE kix_core:133077]. The owner's caret was magenta `rgb(184,6,114)` [RT].
- Avatars of people in the document appear in the title bar; the screen-reader live region announced "`<owner>` has joined the document." [RT].
- **Activity**: `POST /active` with `active=false` after a period of inactivity and `active=true` on the next interaction [RT].
- **Identity**: both anonymous browsers got the **same** `userId` (`ANONYMOUS_…`), with different display names; sessions are told apart only by `sid` [RT].

---

## 6. Suggestions, comments and tabs ride the same pipeline

### 6.1 Suggesting mode [RT]
Switching the toolbar mode switcher to **Suggesting** and typing ` SUG` produced, in order:
1. `POST /docos/p/sync` creating a **suggestion thread** with a client id (`suggest.qqnowdl9z1dq`) and the author;
2. `POST /save` with `{"ty":"iss","sugid":"suggest.qqnowdl9z1dq","ibi":22,"s":" SU"}`, then `{"ty":"iss",…,"ibi":25,"s":"G"}`: **suggested inserts** become real text in the model, tagged with the suggestion id;
3. `/docos/p/sync` responses carrying the server thread id (`doco.<base64>`), a structured summary `["application/vnd.google-apps.docs.mds",null,[{"59954552":[null,null,[[["SUG",1,false],1]]]}]]` and the rendered card HTML ("**Add:** "SUG"").

Backspace over suggested text produced `{"ty":"msfd","sugid":"suggest.pi0ehvtn6vxp","si":22,"ei":22}` (**mark for deletion**: the character stays, struck through) and a second thread "Delete space". The tab tree showed a badge with the pending-suggestion count (2), and each suggestion appeared as a card with ✓ / ✕ [RT]. The plain-text export did not include the pending suggested text [RT].

### 6.2 Accepting / rejecting [RT][CODE]
- **Reject** (✕) on the insertion sent `{"ty":"dss","si":22,"ei":25}` (delete the suggested span) plus a `/docos/p/sync` that resolves the thread; the dependent "Delete space" suggestion disappeared with it [RT].
- Accept/reject use ordinary mutations; no dedicated "accept" command was found [CODE/INF]. Suggestion mutation family: `iss`, `dss`, `msfi`, `msfd`, `usfd`, `sas`/`ras`/`astss` (styles), `ase`/`mefd`/`uefd`/`sue`/`rue`/`use`/`ste`/`rte`/`tse` (entities) [CODE kix_core:62403, 150257–150680].

### 6.3 Comments [RT]
Selecting line 1 and pressing ⌘⌥M, typing `probe comment` and clicking **Comment**:
1. `POST /save` `{"ty":"as","st":"doco_anchor","si":1,"ei":25,"sm":{"das_a":{"cv":{"op":"insert","opIndex":0,"opValue":"kix.30hoj7k9zmdi"}}}}`: the **anchor is a style on the text**, holding the anchor id in a collection value;
2. `POST /docos/p/sync` with the comment: client id, body as `["text/html","probe comment"]` and `["text/plain","probe comment"]`, author, created time, the quoted text `["text/plain","PROBE alphaBBBAAA ONB RLD"]`, and the anchor id `kix.30hoj7k9zmdi`;
3. the server assigns `doco.<id>`.

- Comment content is **not** in the document model: only the anchor is. Comments live in the separate "docos" store and sync through `/docos/p/sync` (a poll with the last timestamp, `p=[null,<ts>]`, plus pushes of type 9/12 on `/bind`).
- **Resolve** ("Mark as resolved and hide discussion") is a `/docos/p/sync` that adds a reply with a resolve action; the anchor stays in the model [RT].
- An anonymous user could not delete the comment (the ⋮ menu offered only "Get link to this comment") [RT].
- The comment draft box is `div.docos-input-textarea[contenteditable][aria-label="Comment draft"]`; cards are `div.docos-anchoreddocoview` in the `#docos-stream-view` list [RT].

### 6.4 Version history [CODE only]
"Version history" is disabled in the File menu for anonymous editors [RT], so it was not run. The endpoint table (`vQm`) [CODE kix_pre_tertiary_deps:8440–8467, kix_tertiary:349821]:

| Action | Request |
|---|---|
| list versions ("history") | `GET /revisions/tiles` (60 s) |
| show one version | `GET /showrevision` (360 s) |
| head version name | `GET /getheadrevisionname` |
| restore this version | `POST /revisions/revert` (360 s); element-level `POST /revisions/revertelement` |
| name / rename / delete a version | `POST /createnamedrevision`, `/renamenamedrevision`, `/deletenamedrevision` |
| copy a version | `POST /copyrevision` |
| approvals diff, truncate | `GET /revisions/approvals/viewdiff`, `POST /revisions/truncate` |
| recover a broken load | `POST /revisions/recover` (§7.5) |

[INF] A restore reaches other sessions as a `rvrt`/`rplc` mutation carrying a full snapshot (`{"ty":"rvrt","snapshot":[…]}`); anything transformed against it is nulled [CODE kix_core:179398–179413, 108787].

### 6.5 Document tabs [RT]
Clicking **Add tab** sent one bundle:
```json
{"ty":"mlti","mts":[
  {"ty":"mkch","d":[[1,"Tab 1"]]},                                   // make the doc "chaptered"; title the first tab
  {"ty":"ac","d":["t.hccbso3pt36y",[1,"Tab 2"],[1]]},               // add chapter: id, props, position
  {"ty":"nm","nmc":{"ty":"as","st":"text",…},"nmr":["ksm","t.hccbso3pt36y"]},
  {"ty":"nm","nmc":{"ty":"as","st":"paragraph",…},"nmr":["ksm","t.hccbso3pt36y"]},
  {"ty":"nm","nmc":{"ty":"as","st":"document",…},"nmr":["ksm","t.hccbso3pt36y"]},
  {"ty":"nm","nmc":{"ty":"as","st":"column_sector",…},"nmr":["ksm","t.hccbso3pt36y"]},
  {"ty":"nm","nmc":{"ty":"as","st":"headings",…},"nmr":["ksm","t.hccbso3pt36y"]}]}
```
- The URL moved to `?tab=t.hccbso3pt36y`. **Each tab is its own model** with its own `"\u0003\n"` index space; mutations for a non-first tab are wrapped as `nm` ("nested model") with the reference `["ksm", tabId]`, while the first tab's mutations are sent bare [RT][CODE kix_core:73515, 179414].
- Undo sent the inverse styles followed by `{"ty":"dc","d":["t.hccbso3pt36y",[1],0]}` (delete chapter) and the URL went back to `?tab=t.0`. `mkch` was not undone [RT].
- The ack's `mv`/`fv` read 60 from this bundle on (0 before) [RT]; whether tabs cause it was not established.

---

## 7. Reload, offline and failures

### 7.1 Normal reload [RT]
A reload returns a **new server snapshot at the head revision** (the page reloaded in §7.2 booted at revision 30, including the edit sent during unload); nothing is restored from a local cache for anonymous users. Edits by others during the load arrive on the new `/bind` stream, which the server resumes from the `sid` issued with the snapshot (same mechanism as Sheets; Docs-specific timing not measured).

### 7.2 Reloading with unsaved edits [RT]
Typing ` RLD` and calling `Page.reload` **30 ms later** (before the 200 ms save timer fired):

| t (ms) | Event |
|---|---|
| 0 | type ` RLD` |
| 82 | reload requested |
| **87** | `beforeunload` dialog opens ("Leave site?") |
| 1583 | "Leave" accepted |
| 1597 | `GET /edit` (the new page) |
| **1604** | `POST /save` `rev=29` with `is ibi:22 " RLD"`: the pending bundle is still sent as the page unloads |
| end | the server export contains ` RLD`; the reloaded page booted at revision 30 |

- The prompt text in code is "This document has unsaved changes. Do you want to leave the page and discard your changes?" (browsers show their generic text). It is returned when there are **unsent (bit 4) or sent-but-unacked (bit 8) commands**, or, with an offline store, pending local writes (bit 64) [CODE kix_core:93944–93964].
- The client listens to `beforeunload`, `pagehide`, `freeze` and `resume` [CODE kix_core:93926–93943].

### 7.3 Going offline (anonymous session) [RT]
`Network.emulateNetworkConditions({offline:true})` on an idle editor, then typing ` OFF7`:
- Within 16 ms: status **"Trying to connect…"** and a "Trying to connect…" snackbar; `netcheck.gif` and `GET /tasks` probes fail with `ERR_INTERNET_DISCONNECTED` and are repeated.
- **The editor becomes read-only.** The formatting part of the toolbar is removed (only Search, Undo/Redo greyed, Print, Spelling, Paint format, Zoom, Comment remain) and **typed text is not applied** at all: no local change, nothing queued, nothing saved [RT screenshot and export]. [INF] Without a local store (anonymous, `ecso:false`), the client refuses edits it could lose; signed-in users with Docs Offline get "Saved to this device" instead.
- Back online: `netcheck.gif` succeeds (70 ms) and the status returns to **"Saved to Drive"** about 90 ms after the network came back; editing works again. The open `/bind` stream was not dropped (CDP offline emulation does not abort open requests).
- An edit whose `/save` was already on the wire when the network dropped still completed normally (CDP emulation does not abort in-flight requests either) [RT].

### 7.4 A save that keeps failing [RT][CODE]
Blocking only `*/save?*` (`Network.setBlockedURLs`) and typing ` RTY`:

| t (s) | Event |
|---|---|
| 0.17 | `POST /save` fails → immediate `netcheck.gif` probe (200) |
| 5.7, 11.3, 16.9 | retries (≈5.56 s apart), each followed by a `netcheck.gif` probe |
| 16.9–18.0 | after the 4th failure the client **rebuilds the BrowserChannel** (`/test` ×2, `POST /bind count=0`, new `GET /bind`) and retries `/save` once more as soon as it is up |
| 18.0 → 5 min | **no further `/save` attempts**, even after unblocking at 30 s; status "Saving…", snackbar "Trying to connect…"; `/bind` long-polls continue |
| 2 s offline, then online | the toggle wakes the parked save: one attempt while still offline (fails), another 130 ms after the `online` event, acked 0.4 s later; status "Saved to Drive"; the server has ` RTY` |

- [CODE kix_app:93988–94047, kix_core:177454, 89947] `/save` and `/delta` use retry policy 3 ("retry indefinitely"): backoff from 5 s × U(0.75, 1.25), doubling to a 30 s cap; requests that fail as transport errors are **parked** and replayed one at a time when the network state recovers. `/selection` and `/active` retry up to 4 times.
- [INF] The parked state ends on an `online` event or a net-state recovery; a server that fails while the browser stays online leaves the edit parked. With real outages the browser fires `offline`/`online`, so this replays as soon as connectivity returns.
- HTTP status mapping: 435 → document too large, 445 → client-side-encryption blocked, other errors → save error (permanent failures disable editing with reason "undeliverable") [CODE kix_app:95485–95534].
- "Saving your changes is taking longer than usual. Editing is temporarily disabled." is coded for 120 s of unsaved changes (`docs-mstm`) [CODE kix_app:88301–88585]; it was not shown during the 5-minute stall above.

### 7.5 Catch-up, stale clients and forced reloads [CODE]
- **Catch-up**: `POST /delta?cr=<reason>&catchupMode=3[&msfi=…][&arm=…]` with `reqId`, `startRev`, `mac`; response `{ts, mu:[revision records], me:{metadata}, mv, fv, mb, a}`; the records are queued like `/bind` messages. Reasons: 1 gap in own ack, 2 30 s watchdog, 3 gap in a remote change, 4 gap in a remote selection, 15 `needsTransformOnClient` timeout [CODE kix_app:95378–95412, 93318–93434, 30896].
- **Reload prompts**: `/delta` HTTP 412, bind type 43, or processing a batch for more than 9 s (`docs-mmpt`) → disable editing, flush pending saves, then "Wow! This doc has changed a lot. To sync to the latest version, reload." (or reload immediately if the tab is hidden) [CODE kix_app:153181, 20328].
- **Status banners** (`usk`): 6/13 "Trying to connect…" (13 = loaded without a local store), 7 "Reconnecting…", 9 "Trying to reconnect.", 11 "Editing is temporarily unavailable…", 3/22 save errors, 4/23 "This application is out of date and must be restarted", 15 locked, 17 too large to edit offline, 18 "To edit offline in this tab, please reload." [CODE kix_app:87915–87990].
- **Recoverable load error**: `confirm("Can't load document. This appears to be a recoverable error…")` → `POST …/revisions/recover` [CODE kix_core:187533–187548].
- **JS failed to load**: beacon to `/document/jserror` and the "Loading issue" dialog (inline script).

### 7.6 Probe pitfall: a synthetic `beforeunload` ends the session [RT]
Dispatching `new Event('beforeunload')` in the page (to read the prompt state) made the client send **`POST /leave`** and close its `/bind` channel, as on a real unload. The tab then stayed on "Trying to connect…" with only `netcheck.gif` probes for 18 minutes, never reopening the channel, until an idle timeout (`POST /active active=false`) flipped the label to "Saved to Drive" while its model stayed stale. Treat this as a test artefact, not product behaviour.

---

## 8. Requests and messages reference

| Endpoint (under `/document/d/<id>/` unless absolute) | Method | Body | Response | When |
|---|---|---|---|---|
| `edit` (also `view`, `comment`, `preview`) | GET | — | HTML: chrome markup, flags, **all model chunks inline** | navigation (no-store) |
| `/document/u/0/create` | GET | — | signed in: new doc's editor, URL rewritten to `/d/<new>/edit` [INF]; anonymous: 302 sign-in | File ▸ New, docs.new |
| `save` | POST form | `rev, bundles, selection[, blobIdMap, syncReason]` | `)]}'{revisionRanges, metadata{needsTransformOnClient, serverRevision}, ackMessages}` | 200 ms after the first unsent edit, one in flight |
| `/upload/blob/document` | POST multipart Blob | same payload | same ack | bodies > 500,000 chars |
| `selection` | POST form | `rev, selection` | `)]}'{}` | caret moves without edits |
| `test` | GET | — | BrowserChannel test | channel (re)connect |
| `bind` | POST | `count=0` / queued maps | handshake | channel open |
| `bind` | GET stream | — | `<len>\n[[id,[type,seq,payload]]]` | always open |
| `delta` | POST form | `reqId, startRev, mac` | `)]}'{mu, me, ts, mv, fv, mb, a}` | revision gap, watchdog, reconnect |
| `leave` | POST | — | — | page unload |
| `active` | POST | `active=true\|false` | `)]}'{}` | idle / active |
| `docos/p/sync` | POST form | `p=[[threads…],<lastTs>]` | `)]}'[["sr",[threads…],<ts>],["di",n]]` | boot, polling, comment/suggestion changes |
| `/document/font/getmetadata` | POST form | `families=…&useAllSubsets=true&format=woff2` | font metadata | boot |
| `trash/read`, `peruserchrome` | GET | — | `{"TRASHED":false}`, `{}` | boot |
| `scripts/getitems`, `scripts/uiready` | GET / POST | `ctx={…revMac…}` | `[["ger"],["di",15]]` | Extensions menu, Apps Script |
| `tasks` | GET | — | `{"gdtr_tie":[],"gdtr_tpse":[]}` | assigned tasks; also polled when offline |
| `/drivesharing/clientmodel` | GET | — | Share dialog model | after boot |
| `export?format=…` | GET | — | 307 to signed `…docstext.googleusercontent.com/export/…` (html: 200 attachment) | Download |
| `revisions/tiles`, `showrevision`, `revisions/revert`, … | GET/POST | | | version history (§6.4) |
| `ssl.gstatic.com/docs/common/netcheck.gif?zx=…` | GET image | — | 200 (no-store) | connectivity probe at boot, after each failed request, and repeatedly (10–90 s apart) while disconnected |
| `content-espresso-pa.googleapis.com/v1/assistwriting` | POST | paragraph text | suggestion or none | every keystroke (Smart Compose) |

---

## 9. Code-level internals

### 9.1 Boot path [CODE]
1. Inline `KX_startKix()` → `_createKixApplication(sid, config, …)` (kix_core:188115) builds the flag registry (`jw()` over `window._docs_flag_initialData`, accessors `Na` bool / `qw` number / `rw` string / `sw` array), the error reporter, timing, the local-store decision, and the app (`jYf(…).initialize()`).
2. It returns `getWarmStartDocumentLoader` (a `ZOc`), which the inline scripts call: `startLoad` → `loadModelChunk` × N → `endLoad` (kix_core:129368–129412).
3. Each chunk is deserialised mutation by mutation (`qYb`) and queued; parts are applied in order onto the empty model; the first layout/paint happens at `sfr`/`efr`.

### 9.2 Local edit → save pipeline [CODE]
```
key → iframe keypress → typeChar (kix_core:81833) → command (is/ds/as…) applied to the local model → re-layout → rAF canvas paint
    → pending-command queue enqueue (kix_core:130344)
    → transport initiator sIi (kix_app:33852): THROTTLE 200 ms from the first unsent command; early send after 400 ms
    → command buffer EIi.GIi (kix_app:33999): only if no ack pending and transporter idle; else poll every 200 ms
    → dequeue ALL unsent → one bundle {commands, sid, reqId}
    → kFk/hFk (kix_app:95338–95484): form rev/bundles/selection → POST /save  (or /selection, or /upload/blob/document)
    → mFk response: revisionRanges + ackMessages (handled like /bind type 0) → retire bundle, revision := end of range
    → save-state model nCf (kix_core:98637) → "Saved to Drive"
```

### 9.3 Constants
| Constant | Value |
|---|---|
| command send window | 200 ms throttle from the first unsent edit, not restarted; immediate if the timer is older than 400 ms |
| selection send window | 200 ms |
| `/save` in flight | 1; bundles share a `reqId` → one revision per bundle |
| request deadline | 20 s (40 s for uploads; `/delta` +5 s), header `X-Client-Deadline-Ms` |
| retry backoff | 5 s × U(0.75, 1.25), ×2 after 4 attempts, cap 30 s; `/save` and `/delta` forever, `/selection`/`/active` 4 attempts |
| own ack must appear on the channel | within 30 s, else catch-up |
| `needsTransformOnClient` wait | 5 s, else `/delta` |
| "Saving…" minimum | 2,000 ms (+300 ms in-flight); caption hidden after 3 s |
| upload threshold | 500,000 characters (`docs-net-udmi`) |
| BrowserChannel reconnect | 7 → 45 s, ±15 % |
| batch processing → reload prompt | 9 s (`docs-mmpt`) |
| "saving takes too long" banner | 120 s (`docs-mstm`) |
| hibernate hidden tab | 20 min; ping every 30 min |
| Smart Compose rate limit | 10 calls / 2 s |
| model chunk size | ~4,050 text characters (observed) |

### 9.4 Docs vs Sheets
| | Sheets | Docs |
|---|---|---|
| First paint | server-rendered HTML table of the first 100 rows | chrome only; text appears with the canvas |
| Initial data | `bootstrapData` (first chunk) + `/streamrows` for the rest | **all** model chunks inline in the HTML |
| Command format | `[protobufFieldNumber, "<JSPB JSON>"]` | named JSON mutations `{"ty":"is",…}` |
| Revisions | one per command | one per bundle |
| Typing surface | hidden contenteditable over the cell; canvas untouched until Enter | off-screen iframe; every keystroke is a model mutation and a canvas repaint |
| Conflict model | per-field last writer wins on the same cell | OT on character indices; later-sequenced insert wins ties (lands left) |
| Offline anonymous | edits blocked | editor read-only |

---

## 10. Not verified / open
- **Creation at runtime**: `/document/u/0/create` and the `/create` → `/d/<id>/edit` rewrite need a signed-in account; only the anonymous redirects and the code were checked.
- **Version history**: disabled for anonymous editors; endpoints are from code only (§6.4).
- **Signed-in offline mode**: IndexedDB `"GoogleDocs"`, "Saved to this device", offline document creation (`newDocId`), the service worker (no `register()` call was found in these bundles).
- **Catch-up at runtime**: `/delta`, the 30 s watchdog, the 412/type-43 reload bar and hibernation were verified for Sheets, not re-run for Docs.
- **`needsTransformOnClient: true`**: never returned in these runs.
- **Server transform rules**: inferred from the BBBAAA result and the client's own rules.
- **Undo grouping**: undo after three separate Backspaces restored only the last character; the exact grouping rule for deletions (`ypd`, 2 s / "typing" merge) was not tested further.
- **Unknown fields**: `startLoad` arg 7, `cem.as`/`arm`, `mci`, `sgd`, bind params `u`, `xld`, `smb`, the numeric bind type for active/idle, multi-range `revisionRanges`.
- **Real outages**: offline was emulated with CDP, which neither aborts open streams nor in-flight requests.

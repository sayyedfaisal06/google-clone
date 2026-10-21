# Google Sheets Data Flow — Load, Edit, Save, Sync, Refresh

How the Google Sheets web client gets data on load, what happens when you type, how edits are saved and pushed to other viewers, and why loading and reloading feel instant with no blank screen or flicker.

Companion to [GOOGLE_SHEETS_GRID_INTERNALS.md](GOOGLE_SHEETS_GRID_INTERNALS.md), which covers rendering, virtualization and input. The formula/calculation engine is out of scope.

---

## 0. Method and evidence

| Item | Value |
|---|---|
| Date | 2026-10-21 |
| Client build | `spreadsheets.waffle_js_prod.en_GB.wAOnMzTn1tI.es5.O` |
| Browser | Headless Chrome 155, macOS UA, DPR 2 (plus Windows/Linux emulation where noted) |
| Sheet | A throwaway sheet shared "Anyone with the link → Editor", with 30,000 rows of generated data in P:S plus small test cells. Used as **anonymous editors**. |
| Sessions | Two editor sessions on the same sheet, in two separate browser windows (both visible), so one session's edits could be timed arriving at the other. |

**Instrumentation** (injected before page scripts):
- `XMLHttpRequest`/`fetch` hooks that record method, URL, request body (FormData serialized), streaming progress and response, timestamped with `performance.now()`;
- a canvas `fillText` watcher for marker strings, giving a shared clock between network and paint;
- a "Saving…/Saved" indicator observer;
- a DOM-mutation and first-paint hook for the server-rendered table → canvas swap;
- a screencast filmstrip of page load;
- `Worker.postMessage` hooks;
- **CDP logpoints** (conditional breakpoints that only log) inside the client's own row-chunk request/apply functions.

Cross-tab timestamps were aligned with `performance.timeOrigin`. They are accurate to roughly ±10 ms.

**Labels:**

| Label | Meaning |
|---|---|
| **[RT]** | Observed at runtime |
| **[CODE]** | Read in the shipped JS, as `module:line` in the js-beautify'd bundles. Minified names are build-specific. |
| **[INF]** | Inferred, with the reasoning given |

---

## 1. The whole picture in one diagram

```
                ┌────────────────────────── GET /spreadsheets/d/<id>/edit  (no-store) ──────────────────────────┐
                │ 1. inline <style> for cell classes s0..sN                                                    │
 Browser  ◄─────┤ 2. SERVER-RENDERED <table class="waffle grid-minimized"> (first 100 rows × all columns)        │ ← first paint ≈ 0.7–1.5 s
                │ 3. performance.mark('mark_fully_visible')                                                     │
                │ 4. bootstrapData = { firstchunk (cells), topsnapshot (sheet meta), revision, sid, … }         │
                └──────────────────────────────────────────────────────────────────────────────────────────────┘
   JS boots (core/ritzmain from immutable cache) → builds model from bootstrapData → paints canvas → removes table (same task)
        │
        ├─ POST /streamrows        rest of the rows, ONE streamed response (1000-row batches, ≤ 5 MB)
        ├─ POST /bind  + GET /bind realtime channel (Closure BrowserChannel, VER=8): replays revisions after the snapshot,
        │                          then pushes every other user's changes + cursors; long-lived streaming GET
        ├─ POST /selection         my cursor/selection presence
        └─ POST /externaldata/fetchData, /docos/p/sync, …  (protected ranges, custom functions, comments)

 Typing:   keys → hidden contenteditable editor (DOM only) → Enter → command applied to LOCAL model → canvas repaint (~35 ms)
           → "Saving…" → POST /save {rev, bundles:[{commands:[…]}], selection} (~250 ms later, batched)
           → server ack {revisionRanges, serverRevision, needsTransformOnClient} → "Saved to Drive"
           → other sessions receive the command on their /bind stream and repaint just those cells (no reload)
```

---

## 2. Initial load: where the data comes from

### 2.1 One HTML document carries the first screen of data [RT]
`GET /spreadsheets/d/<id>/edit` returns the page:
- `Cache-Control: no-store`, so every load is fresh from the server.
- About **68 KB gzip / 326 KB** decoded for the 30k-row test sheet.
- The server's response ended at 1.37 s; with warm scripts the full load took about 0.7 s.

In document order it contains:

1. **Cell style classes.** A `<style>` block with deduplicated classes:
   ```css
   .ritz .waffle .s0{background-color:#ffffff;text-align:right;color:#000000;white-space:nowrap;padding:2px 3px 2px 3px;}
   .ritz .waffle .s5{…;font-weight:bold;…}
   ```
2. **A server-rendered HTML grid** (`<table class="waffle grid-minimized">`), about 36 KB:
   - the column headers with widths (`<th id="0C0" style="width:100px;">A</th>`);
   - the **first 100 rows × all 26 columns**, with row headers `<th id="0R0"><div>1</div></th>`;
   - cells using the classes above (`<td class="s0">1</td>`);
   - text overflow already resolved as a "softmerge" div:
     ```html
     <td class="s1 softmerge"><div class="softmerge-inner" style="width:498px;left:-1px">This is a long text that should overflow…</div></td>
     ```
3. `performance.mark('mark_fully_visible')`, placed right after the table.
4. **`bootstrapData`**, the data the JS model is built from:
   ```js
   var bootstrapData = {"structure":{},"gridId":0,"changes":{
     "firstchunkid":"0",
     "firstchunk":[[341438337,"[{\"2\":[{\"1\":[\"0\",0,31,0,22], … cell values …}]}]"], [25104121,"…"], …],
     "topsnapshot":[[55992331,"[{\"1\":99}]"],[21350203,"[0,0,\"0\",[{\"1\":[[0,0,\"Class Data\"],…]}],101,22]"], …],
     "revision":89, "modelVersion":99, "featureVersion":99, "sid":"…", "revisionhmac":"…",
     "firstchunklength":10126, "topsnapshotlength":…, "initialCellCount":780000 }};
   function loadWaffle(){ trixApp.load(mergedConfig, bootstrapData); bootstrapData = null; }
   ```
   - Each entry is `[commandTypeId, "<JSON args>"]`. The snapshot is literally a list of model commands to replay.
   - `topsnapshot` holds sheet metadata: name, row and column counts, default row height 21, default column width, frozen counts, and so on.
   - `firstchunk` holds cell data for a grid range given as a half-open range `["0", r0, r1, c0, c1]`. Values are stored **column-major and run-length encoded**, for example `{"4":[["Student Name","Alexandra",…],0],"5":31}`.
   - **`revision`** is the document revision the snapshot represents. The session id **`sid`** is issued along with it.

### 2.2 What the user sees first [RT]
The screencast filmstrip of a load (headless Chrome, 2026-10-21):

| Time after navigation | Screen |
|---|---|
| ~0.37 s | blank |
| **1.54 s** (first paint; 0.72 s on a warm reload) | **cell values already visible**: the server-rendered table, with no toolbar, headers or JS yet |
| ~2.45 s | full editor: toolbar, headers and canvas grid with the **same content in the same place** |
| ~3.0 s | "Saved to Drive" status, active-cell border |

### 2.3 How the switch to the canvas avoids flicker [RT]
Measured on a warm reload:

| t (ms) | Event |
|---|---|
| 715 | server table parsed and added; **first paint at 716** |
| 751 | `mark_fully_visible` |
| 1004 | canvas paints its first text (the canvas is fully painted while the table is still shown) |
| 1027 | the table's container (`.ritz.grid-container`) is **removed and the canvas inserted in the same JS task** (one mutation batch) |
| 1159 | `DOMContentLoaded` |

How the swap happens in code [CODE core:103741, 94040, 23292]:
- The grid component **decorates** the server DOM: it reuses `#0-grid-container` and the header-background divs.
- Its constructor empties `#0-grid-table-container` with a single `while (firstChild) removeChild(...)`. That removes the whole server-rendered `.ritz.grid-container > table.waffle` subtree.
- It then appends the new containers and the `<canvas>` in the same synchronous call.
- No JS module contains the strings `grid-minimized` or `softmerge`. That markup exists only on the server.

Removal, insertion and the first canvas paint all happen **inside one long JS task** [RT]: the canvas was already connected when it drew its first text at 1004 ms, and the mutation records were delivered at the end of that task. The browser cannot render a frame in the middle of a task, so **no frame ever shows an empty grid**. The server table and the canvas also use the same column widths, row heights, padding and overflow rules, so the swap is visually seamless.

### 2.4 Requests after boot [RT]
Times are from navigation start, cold load:

| t | Request | Purpose |
|---|---|---|
| 1.37–1.40 s | JS bundles `core`, `ritzmain`, `edit`, … | `Cache-Control: public, max-age=31536000` with a versioned URL, so they come from the **disk cache** on repeat visits (0 bytes transferred) |
| 1.61 s | calc worker script | formula engine (out of scope) |
| 1.82 s | `POST /docos/p/sync` | comments |
| 2.33 s | `POST /font/getmetadata` | web font metadata for the font menu and cells |
| 3.02 → 4.52 s | **`POST /streamrows`** | **all remaining rows** (one streamed response, 292 KB gzip for 30k rows × 4 columns) |
| 3.03 s | `POST /externaldata/fetchData` | custom function map, protected ranges, DB execution info |
| 3.47 s | **`POST /bind`** (`count=0`), then **`GET /bind`** (streaming, stays open) | realtime channel |
| 4.23 s | `POST /selection` | publishes this session's cursor |

**No service worker, no Cache Storage and no IndexedDB** were used for this anonymous session [RT]. Only three `ritz-e-*` keys exist in localStorage. Flags such as `docs-localstore-*` and `docs-sw-*` exist in the page config [RT], but offline storage applies to signed-in users with offline enabled, which was not testable here.

### 2.5 `streamrows`: the rest of the rows [RT][CODE ritzmain:160513–160620]
- Request body, form-encoded:
  ```
  snapshotAt=84&chunks=["0"]&firstChunkHighWatermark=100&cutoffBytesReturned=5242880&cutoffRowsReturned=-1
  &rowsPerBatch=1000&snapshotType=decomposed|channel&snapshotRevisionHmac=…&preCalculateModel=false
  ```
- `snapshotAt` equals the bootstrap revision, so the rows are consistent with the inline snapshot.
- The response is read progressively (`XMLHttpRequest` with `readyState 3` chunks, 11–27 network chunks for 30k rows). Rows are appended in **1000-row batches** that raise a "highwater mark" (loaded rows are always a prefix).
- **Inside the page** (CDP logpoints on the client's own chunk functions [RT]), the grid view asks the in-memory model for row windows:

  | When | `REQUEST_CHUNK` rows | Answered |
  |---|---|---|
  | boot | 0–100 | immediately |
  | +0.5 s | 100–10,100 | after ~1.1 s (rows still streaming) |
  | after a jump to row 20,000 | 15,005–30,000 (centred on the target, widened to the end) | in **~4 ms** (rows already in the model) |

  - Rows not yet loaded are painted as grey `#FAF9F9` placeholders until their chunk arrives (see the grid report §4.6).
- The view also mirrors loaded rows to the calc worker in about 1000-row steps (`postMessage [5,{ranges:…}]`) [RT].

---

## 3. Typing a value: from keystroke to "Saved to Drive"

Measured: typing `SYNCTEST1` into B20 in session A while session B watched [RT]. Times are relative to the first keystroke.

| t (ms) | Session | Event |
|---|---|---|
| 0 … 400 | A | 9 keydowns. Characters go into the **hidden contenteditable** `#waffle-rich-text-editor`, which has been moved over the cell. **The canvas is not touched while typing.** |
| 235 | A | `POST /selection` (cursor presence; FormData `{rev, selection}`) |
| 578 | B | `/bind` delivers A's cursor: `[[10,[10,<ts>,{"selection":[[30710966,{…B20…}]],…}]]]` |
| **753** | A | **Enter** |
| **788** | A | **canvas paints "SYNCTEST1"** in B20, **35 ms after Enter**, before any network traffic: the edit is applied to the local model optimistically |
| 808 | A | status changes to **"Saving…"** |
| **1002** | A | **`POST /save`** (about 250 ms after Enter: edits are batched) |
| 1445 | A | `/save` response, the ack (below) |
| **1437–1448** | B | `/bind` delivers the command, and **B's canvas paints "SYNCTEST1"** in the same instant (B's handler applies and paints before my logger runs) |
| 1445 | A | A's own `/bind` stream also receives a compact echo of its change |
| **3102** | A | status **"Saved to Drive"** |
| 3402 | A+B | `/bind` metadata message `{"THUMBNAIL":true,"INDEXABLE_TEXT_MODEL_REVISION":true}` |

### 3.1 The `/save` request [RT]
`POST /spreadsheets/d/<id>/save?id=…&sid=<session>&vc=1&c=1&w=1&flr=0&smb=…&includes_info_params=true…` with a **FormData** body:

| Field | Example | Meaning |
|---|---|---|
| `rev` | `85` | the client's **base revision**, the last server revision it has applied |
| `bundles` | `[{"commands":[[21299578,"[…]"],…],"sid":"4c3b…","reqId":1}]` | batched commands, each `[commandTypeId, "<JSON args>"]`, with an increasing `reqId` per request |
| `selection` | `[30710966,"[[[\"0\",21,2],[[\"0\",21,22,2,3]],…]]"]` | current selection, piggybacked |

**Three edits typed in quick succession** (Tab, Tab, Enter within about 120 ms) went out as **one** `/save` with three commands [RT]:
```json
[21299578,"[[\"0\",20,21,2,3],[132274236,3,[2,\"ROW21-A\"],null,null,0],[null,[[null,513,[0],…]]]]"]
[21299578,"[[\"0\",20,21,3,4],[132274236,3,[2,\"ROW21-B\"],…]]"]
[21299578,"[[\"0\",20,21,4,5],[132274236,3,[2,\"ROW21-C\"],…]]"]
```
- Command `21299578` is a **"set range"** command: target range `["0", r0, r1, c0, c1]`, value `[2, "text"]` (2 = string), plus format arguments.
- **Bold** used the same command type with only a format part: `[["0",20,21,2,5],[null,2,…],[null,[[null,16384,…,1]]]]` (format mask 16384, field 17 = bold).

### 3.2 The `/save` response (ack) [RT]
```
)]}'
{"revisionRanges":[[86,88]],
 "metadata":{"needsTransformOnClient":false,"serverRevision":85},
 "ackMessages":[{"c":[[[14830763],<ts>,"ANONYMOUS_…",86,"<sid>",1,…],[[14830763],…,87,…],[[14830763],…,88,…]],
                 "mv":90,"fv":90,"mfb":[90,""],"t":"<hmac>"}]}
```
- `)]}'` is an anti-JSON-hijacking prefix the client strips.
- **One new revision per command** (86, 87, 88).
- `serverRevision` equals the client's `rev`, so nobody else edited in between and `needsTransformOnClient:false`: nothing to rebase.
- The ack echoes each command as a placeholder (`[14830763]`) with its revision, author, session id and request id.

### 3.3 Why it feels instant
1. **The keystroke never waits for the network.** Typing happens in a real DOM editor positioned over the cell.
2. **Commit is local first.** On Enter the command is applied to the in-browser model and only the affected cells are repainted (35 ms), before `/save` is even sent.
3. **Saves are batched and asynchronous.**
   - A **200 ms throttle window** starts at the first unsent command and is *not* restarted by later ones. Everything committed inside it goes into one bundle [CODE core:62342, 62402]. The ~250 ms measured is 200 ms plus apply time.
   - **Only one `/save` is ever in flight.** While waiting for an ack, the sender re-checks every 200 ms [CODE core:62535, 162160].
4. **The status indicator is deliberately smoothed** [CODE core:78291–78365, edit:218598]:
   - "Saving…" stays up for **at least 2,000 ms**, plus 300 ms in the "sent" state. That is why "Saved to Drive" appeared 2.35 s after Enter even though the ack arrived at +0.69 s.
   - The "Saved to Drive" caption is removed after **3 s**, leaving only the cloud icon.
   - Worse states ("Trying to connect…", "Can't save your changes") are shown immediately.
5. **No reload and no re-fetch.** The server's answer is just an ack with revision numbers. Nothing needs re-rendering in the editing session.

---

## 4. Real-time sync: how other viewers see changes

### 4.1 The `/bind` channel [RT]
- Protocol: Closure **BrowserChannel** (`VER=8`).
  - `POST /bind?…&RID=…&CVER=…` with `count=0` opens the session.
  - `GET /bind?…&RID=rpc&SID=…&AID=…&CI=…&TYPE=xmlhttp` is a **long-lived streaming response** read chunk by chunk (XHR `readyState 3`).
  - Other query parameters include `sid` (the document session from bootstrap), `lsq` (last sequence seen), `u`, `vc`, `c`, `w`, `flr`, `smb`, `cimpl`.
- **Framing:** each chunk is `<length>\n<JSON>`, where the JSON is `[[seq,[type, <ts-ish>, payload]]]`, for example:
  ```
  730
  [[21,[0,1792562671223,{"c":[[[21299578,[null,[null,"0",20,21,2,3],[null,132274236,3,[null,2,"ROW21-A"],…]]],<ts>,"ANONYMOUS_…",86,"<sid>",1,…]],"mv":90,"fv":90,…}]]]
  ```
- Implementation details [CODE core:160846–161425]:
  - **Connection test** `GET /test?MODE=init`, then a second test that checks for the body `"11111"`. This detects buffering proxies; the result sets `CI=0` (streaming) or `CI=1` (buffered).
  - **Forward channel** `POST /bind` with `count=N&ofs=…&req0_…=…`, at most 1,000 maps per POST, 10–20 s timeout, and an `X-Same-Domain: 1` header.
  - **Back channel** `GET /bind?RID=rpc&SID=…&AID=<last array id>&CI=…&TYPE=xmlhttp`. It is parsed on `readyState` 3 and 4: the client reads `<len>\n` and then `len` characters per frame.
  - The first frame is `["c", SID, null, 8]`, followed by "noop"/"stop" control messages.
  - Reconnects use a 7–45 s backoff.
  - Each payload is an envelope `{type, sequence, data}`. Messages whose `sequence` is ≤ the last seen are **dropped**, which dedups replays after reconnect. `lsq` tells the server where to resume.
- Message types (`type`) [RT where a payload is shown, otherwise CODE core:50137–50180, 135048, 159894–160040]:

| `type` | Payload | Meaning |
|---|---|---|
| `0` | `{"c":[[command, ts, user, revision, sid, reqId, …], …], "mv", "fv", "t"}` [RT] | **document changes**. Other sessions get the full command; the author gets the compact `[14830763]` (null command) echo |
| `1` | `{"THUMBNAIL":true,"INDEXABLE_TEXT_MODEL_REVISION":true}` [RT] | document metadata flags (server bookkeeping after a save) |
| `3` | — | external data refreshed |
| `5` | `{sid,userId,displayName,…,isMe,isNew}` | collaborator **joined**. The own "isMe" join marks "channel (re)connected" |
| `6` | `{"sid":"…","userId":"ANONYMOUS_…"}` [RT] | collaborator **left** |
| `7` | `{sid,msg}` | chat message |
| `10` | `{"selection":[[30710966,{range…}]], …}` [RT] | a collaborator's cursor/selection. Field `"5"` was `1` while they were typing and `0` after commit [RT], so it is the "is typing" flag |
| `14` | `{sid,active}` | collaborator active/idle |
| `25` | — | file locked reason |
| `43` | — | "change too large", which forces the reload flow (§5.4–5.5) |

### 4.2 Applying a remote change [RT]
- Session B received A's three-command batch about 10 ms after A's ack.
- It **applied the commands to its model and repainted only those cells**. The canvas `fillText` for the new values fired inside the `/bind` progress handler, with no full reload and no re-fetch.
- Each remote command carries its revision. B advances its base revision accordingly. Its next `/save` therefore sends that `rev`.
- **Pipeline in code** [CODE core:160004, 159724, 64777, 159678, 64589, 54360]:
  1. Version-check the message.
  2. Parse each revision record.
  3. Queue the records and **coalesce** consecutive ones from the same session.
  4. Classify each revision against the local revision: *already have* (drop), *gap* (catch-up, §5.4–5.5) or *apply*.
  5. For *apply*: **operationally transform** the incoming commands against all local pending commands (sent and unsent), and rewrite the pending queue in place.
  6. Apply the transformed commands through the **same apply path as a local edit**, but without enqueuing them for saving.
  7. Fire the renderer's change hook, which repaints canvas regions.
- **Own revisions** (same `sid`) take the ack path instead. They retire the sent bundle and advance the revision. A 30 s timer requires that an HTTP ack also shows up on the channel, otherwise it triggers catch-up.
- `needsTransformOnClient` is honoured **only for client-side-encrypted documents** (`CSE_NATIVE`), where the server cannot read the commands [CODE core:162199, 40914]. For normal documents the server transforms incoming bundles itself, which matches what was observed.

### 4.3 Two people editing the same cell at the same moment [RT]
Sessions A and B typed different values into H70 and pressed Enter in the same instant:

| t (ms) | Event |
|---|---|
| 191 / 195 | A and B both `POST /save` with **`rev=122`** (same base revision), each carrying a set-range command for H70 |
| 759 | A's ack: `revisionRanges [[123,123]]`, `serverRevision 122`. A's command became **revision 123** |
| 795 | B's `/bind` delivers **A's command (revision 123)** before B's own ack |
| 970 | B's ack: `revisionRanges [[124,124]]`, **`serverRevision 123`**. B's command was ordered **after** A's and became **revision 124** |
| end | Both tabs, and the server snapshot, show **`FROM-B`** |

- The server assigns a **single total order** of revisions. For the same cell, the **later revision wins** (last writer by arrival order). There is no conflict dialog.
- B received revision 123 over `/bind` before its ack, so it rebased its pending edit locally.
- **Merge rule** [CODE ritzmain:130641, 100924, 83155]:
  - Two "set range" commands that don't overlap, or that touch **different fields** (e.g. one sets the value, the other sets bold), are both kept unchanged.
  - Where both set the same field of the same cell, the server-ordered later write wins. The OT is done per field over an n×m client/server operation grid.

### 4.4 Presence [RT]
- Moving the cursor triggers `POST /selection` with FormData `{rev, selection}`. Other sessions get a type-10 message and draw the collaborator's coloured selection border.
- Selection changes are throttled to 200 ms. When edits are pending, the selection rides along inside the `/save` instead [CODE core:62411, 46836].
- Rendering [CODE core:94457–94905, ritzmain:166058; RT]:
  - the collaborator's **range highlight is painted on the canvas**;
  - a DOM `div.waffle-collab-cell-presence-indicator` (in the collaborator's colour) and a `div.waffle-collab-presence` name tag show "NAME" or "NAME is typing" with `waffle-collab-typing-indicator-dots`.
  - [RT] Session B's green cursor box was visible in session A's screenshots.
- Avatars of active anonymous viewers appear top-right.

---

## 5. Refresh and reload

### 5.1 Normal reload [RT]
- A fresh load returns a **new server snapshot at the latest revision**.
  - [RT] After the edits above, the HTML had `"revision":89`, contained `SYNCTEST1`/`ROW21-*` in both the server table and `firstchunk`, and had a `font-weight:bold` class for the bolded cells.
  - Nothing is reconstructed from a local cache.
- **Catch-up:** edits made by others **while the page was booting** arrive as the first messages on the new `/bind` stream.
  - [RT] Session A loaded a snapshot at revision 90. Session B saved revision 91 about 2.3 s into A's load (after A's HTML was generated).
  - A received B's command as the first change message on its `/bind` at ~3.1 s and painted it.
  - The server knows where to resume from the session id issued with the snapshot.

- **How the server knows where to resume** [CODE core:160122–160160; INF]:
  - the page's session id (`sid` = `mergedConfig.id`) is registered at the bootstrap revision when the HTML is rendered;
  - the first `/bind` then streams every revision since;
  - in edit mode, a catch-up on the first connect within 10 s of startup is skipped because of this.
- **Big rows that stream after a newer revision** [CODE ritzmain:157973, 160621]: rows from `/streamrows?snapshotAt=<rev>` have any mutations applied since that snapshot replayed onto them before display.

### 5.2 Reloading with unsaved edits [RT]
- Typing a value, pressing Enter and **reloading 20 ms later** triggered the **`beforeunload` "Leave site?" prompt** within 11 ms.
- After choosing to leave:
  - the client still fired `POST /save` at ~216 ms;
  - the navigation then aborted it (`net::ERR_ABORTED`);
  - **but the server had already received the body**: the next snapshot (revision 90) contained the edit.
- The reloaded page had booted from the slightly older revision 89. It **caught up revision 90 over `/bind`** and displayed the value.

### 5.3 Going offline (anonymous session) [RT]
- **Within ~1 s:**
  - the status and a top bar show **"Trying to connect…"** (alternating with "Reconnecting…");
  - pending saves are retried on a growing interval (about 0.7 s, 2.4 s, 1.7 s, 3.1 s, …);
  - `/bind` reconnect attempts fail with `ERR_INTERNET_DISCONNECTED`.
- **While disconnected, new edits were blocked in this anonymous session.** Typing no longer opened the cell editor and nothing was committed (`OFF-1`/`OFF-2` never reached the model or the server).
  - [CODE] The save queue itself would keep unsent commands in memory and resend them in the next bundle (`mCb`, core:46706). Retries use a 3.75–6.25 s base, doubling up to 30 s after 4 attempts (core:72640).
  - So the block is a UI-level lock while the connection is down, not a lost queue.
- **After reconnecting:**
  - "Reconnecting…" changes to "Saved to Drive" within ~3 s;
  - an edit attempted 6 s after reconnecting was dropped; one made later worked normally.
- Anonymous editors have **no persistent queue** (in-memory only). Signed-in users with Drive offline mode use an IndexedDB database `"GoogleDocs"` and a persistent queue [CODE core:147594, 46288]. That was not testable here.

### 5.4 When the client falls behind: verified at runtime
Two sessions on the same sheet, with faults injected through CDP (offline emulation, request interception, and an in-page rewrite of the realtime stream).

**Case 1: Disconnected for 60 s while another session edits** [RT]
- The client rebuilt its channel:
  1. `GET /test?MODE=init`
  2. `GET /test?TYPE=xmlhttp`
  3. `POST /bind` with `count=0` (a new channel session)
  4. `GET /bind?RID=rpc&SID=<new>&AID=…&lsq=<last sequence>&CI=0&TYPE=xmlhttp`
- The server **replayed the missed revisions (125, 126) on the new stream**.
- **No `/delta` was sent.** As long as the server still holds the session's backlog, catch-up is just a resumed stream.

**Case 2: A revision goes missing, so `/delta` is used** [RT]
- One change message (B's edit, revision 128) was **dropped from A's incoming stream** inside the page; it was turned into a BrowserChannel `noop`.
- Within ~0.8 s A noticed the gap from B's next cursor message, which carries the revision number. It sent:
  ```
  POST /delta?id=…&cr=4&catchupMode=3&sid=…    FormData: reqId=0, startRev=128
  → )]}'{"mu":[ <revision 128 record with the full set-range command> ],
          "ts":75,
          "me":{"TITLE":"Untitled spreadsheet","IS_OWNER":false,"FILE_LOCKED_REASON":0,"QUOTA_STATUS":1,
                "MIME_TYPE":"application/vnd.google-apps.ritz","ACCESS_CAPABILITIES_JSPB_FORMAT":"[…]",…},
          "mv":100,"fv":90,"mb":[100,""],"a":"<hmac>"}
  ```
- A applied revision 128 and showed the missing value. `cr` is the catch-up reason code: **4** = gap seen in a selection message.

**Case 3: Server says the client is too stale, so reload** [RT, with a simulated server reply]
- The same drop, but A's `/delta` was answered with a faked **HTTP 412**.
- The client tore down its channel (`GET /bind?TYPE=terminate`) and opened a new one (`/test`, `POST /bind`).
- It then showed the real top bar **"Wow! This doc has changed a lot. To sync to the latest version, reload."** with a **Reload** link, and **locked editing**: Insert, Format and Extensions menus and the formatting toolbar were disabled.

**Case 4: A very large change while disconnected** [RT]
- Session B pasted 100,000 rows × 4 columns (2.7 MB of text) while A was offline.
- On reconnect the server **replayed it on A's `/bind` stream** (chunks of 1.3–5.3 MB). There was no `/delta`, no "change too large" message and no reload bar, and A's sheet grew to 100,000 rows.
- The "too large" threshold is above this size.

**Case 5: Hidden tab "hibernation"** [RT]
- With other sessions active, a tab hidden for **22 minutes did not hibernate**. There was no `/hibernatestat`, its stream recycled about every 2–4 minutes, and it stayed current: an edit made by another session at minute 21 was already displayed when the tab was shown again.
- **Quiet-document re-run** (no other sessions open, tab hidden for 25 minutes):

  | Time hidden | Event |
  |---|---|
  | 0–20 min | the stream keeps recycling about every 2–4 minutes with an advancing `lsq` |
  | **exactly 20 min** | the open `GET /bind` is aborted (status 0, i.e. the channel is paused) and the client reports `GET /hibernatestat?event=ENTER&changes=0&modTime=false&hibernationDurationSeconds=2684` |
  | 20–25 min | **no network traffic** for the document |
  | shown again | `GET /hibernatestat?event=EXIT&hibernationDurationSeconds=310` (5 min 10 s asleep) |
  | +0.0 s | `/test` ×2, then `POST /bind count=0`, which builds a new channel |
  | +0.4 s | **`POST /delta?cr=11&catchupMode=3&msfi=2994525`** (reason 11 = channel reconnected; `msfi` = ms since init) → `{"mu":[], "ts":-1, "me":{…}}` (nothing missed) |
  | +0.4 s | new `GET /bind` stream, and in parallel `/docos/p/sync`, `/externaldata/fetchData` and `/peruserchrome` refreshes |
  | after | the tab showed current data |

  This matches the code's hibernation timers: 20 minutes hidden and idle; a ping every 30 minutes while asleep.

### 5.5 Catch-up and forced reload: code paths [CODE]
- **Catch-up** [core:159919–159943, 162050–162089].
  - It happens when:
    - a gap appears in revisions;
    - an own ack doesn't show up on the channel within 30 s;
    - the channel reconnects.
  - The client then sends `POST /delta?id=…&cr=<reason code>&catchupMode=3` with body `["reqId",n,"startRev",<rev+1>,"mac",<hmac>]`.
  - The returned revision records are **prepended** to the incoming message queue and processed like normal `/bind` messages.
- **Hopeless cases**, which go to a *stale-client resolver* [core:160186, 161772]:
  - `/delta` returns HTTP 412;
  - a response header `X-Reload: true`;
  - a "change too large" message (type 43);
  - processing a batch takes longer than 9 s.
  - The resolver locks editing, flushes the remaining unsent commands, waits for their ack, then shows **"Wow! This doc has changed a lot. To sync to the latest version, reload."** with a Reload button. If the tab is hidden it reloads by itself.
- **Hidden tabs** [core:161778–161960]:
  - after 20 minutes hidden with nothing pending, the channel **hibernates** (disconnects);
  - it pings `/hibernatestat` every 30 minutes;
  - it resumes and catches up when the tab becomes visible or the server's modification time changes.

---

## 6. Requests and messages reference

| Endpoint | Method | Body | Response | When |
|---|---|---|---|---|
| `/spreadsheets/d/<id>/edit` | GET | — | HTML: cell CSS + **server-rendered table** + `bootstrapData` | navigation (no-store) |
| `/streamrows` | POST form | `snapshotAt, chunks, firstChunkHighWatermark, cutoffBytesReturned, cutoffRowsReturned, rowsPerBatch, snapshotType, snapshotRevisionHmac, preCalculateModel` | streamed row batches | once after boot (plus retries) |
| `/bind` | POST | `count=0` (handshake) or queued maps | session handshake | channel open |
| `/bind` | GET (stream) | — | `<len>\n[[seq,[type,…]]]` chunks | always open |
| `/save` | POST FormData | `rev, bundles, selection` | `)]}'{revisionRanges, metadata{needsTransformOnClient, serverRevision}, ackMessages}` | ~250 ms after edits, batched |
| `/selection` | POST FormData | `rev, selection` | `)]}'{}` | cursor moves |
| `/externaldata/fetchData` | POST form | `externalDataBatchRequest=[["customFunctionMap"],["protectedRangeInfo"],["dbExecutionInfo"]]` | small JSON | boot |
| `/docos/p/sync` | POST form | `p=…` | comments sync | boot / periodic |
| `/font/getmetadata` | POST form | `families=…` | font metadata | boot |

**Command type ids seen**

| Id | Where seen | Meaning |
|---|---|---|
| `21299578` | `/save` and `/bind` | set range values/formats ([RT] typing, bold) |
| `14830763` | `/save` ack and the author's `/bind` echo | placeholder for an acknowledged own command |
| `30710966` | `/selection` and bind type 10 | selection payload |
| `341438337`, `25104121`, `149980211` | bootstrap `firstchunk` | snapshot cell data and grid properties |
| `21350203`, `28950036`, `34070425`, `55992331`, `105059328` | bootstrap `topsnapshot` | sheet metadata (sheet/grid properties, defaults, data-validation and other objects) |

[INF] The exact meaning of each snapshot id is defined in the J2CL command registry (see §7).

---

## 7. Code-level internals

### 7.1 Boot path [CODE]
1. The HTML contains `waffle_api.start(false, mergedConfig)`, then `trixApp = waffle_api.getInstanceOfApp()`, then `var bootstrapData = …`, then `<script src=…m=ritzmain>`.
2. The **last statement of the `ritzmain` bundle** calls `loadWaffle()` (ritzmain:167518). So the model loads only after the renderer and model code have evaluated.
3. `trixApp.load` (core:164093) → `tde` → `Ade` (core:164675) reads `modelVersion`, `featureVersion` and `revision`. It wraps `topsnapshot` as chunk `"top"` and `firstchunk` as chunk `"0"`, and hands both to the Ritz model as an `INITIAL_LOAD`.
4. The model (ritzmain:160961) decodes each `[typeId, payload]` and applies it.
   - The top chunk builds the sheets and their properties.
   - The grid chunk loads cells and sets the row highwater mark to 100.
   - `/streamrows` then extends it.
5. `initialCellCount > 5,000,000` switches to a different cell-store/loading strategy behind flags (core:164111).

### 7.2 Command wire format [CODE core:30997–31060, ritzmain:158788–159500]
- Every command is `[typeId, payload]`. `typeId` is a **protobuf extension field number** on a base command message.
- The payload is the extension's JSPB array: as a JSON *string* in bootstrap, `/save` and `/streamrows`, or inline (with a leading `null`) on `/bind`.
- A decoder switch maps typeId → message class → **mutation factory**. A multi-command wrapper (`4444216`) and the null command (`14830763`) are special-cased.

| typeId | Meaning (from factory code + payloads) |
|---|---|
| `21299578` | **set range** cell data: value and format delta with a field mask. Typing, paste and format all produce this |
| `341438337` | bulk cell-data snapshot of a range: column-major typed runs in 500-row blocks. Used by firstchunk and streamrows |
| `21350203` | add sheet/grid with its properties |
| `28950036` | workbook properties (time zone, locale, calc settings) |
| `34070425` | detected-table metadata (ids `dt…`) [INF] |
| `149980211` | per-sheet metadata with timestamps [INF] |
| `25104121`, `105059328` | settings records, markers (meaning unresolved) |
| `30710966` | selection (presence only, never part of the document) |
| `14830763` | null command, used by the server to echo a session's own revisions |
| `4444216` | multi-command wrapper |

### 7.3 Local edit → save pipeline [CODE]
```
Enter → editor deactivate (core:97248) → "inputBoxDeactivate" → t4c (core:105371): UI command 55 "set value"
  → edit.js behaviour builds mutation 21299578 (edit:23887 → 115536 → 56771)
  → uT (edit:57423): record mutation AND apply to model immediately (optimistic)   ← canvas repaints from here
  → fSb.apply (core:54378): push undo entry; jSb → iEb (core:48059) → queue.enqueue  ("commands available")
  → transport X4b (core:62328): THROTTLE, 200 ms window from first unsent command
  → g5b/j5b (core:62534): if no ack pending and transport idle → take ALL unsent → one bundle {commands,sid,reqId}
  → Mae (core:162007): FormData rev / bundles / [blobIdMap] / selection / [syncReason] → POST /save
  → response (core:162199): revisionRanges + ackMessages → same handler as /bind type-0 messages
  → own-session branch: retire sent bundle, revision := end of range; status state machine → "Saved to Drive"
```
- **Queues** (`mCb`, core:46706):
  - **unsent** commands;
  - **sent** bundles awaiting ack (a retry resends *all* unacked bundles);
  - current revision and hmac;
  - an "undeliverable" flag.
- **Failure handling:**
  - Bundles that ultimately fail lock editing with the reason "undeliverable" and show the error UI [core:159836].
  - A guard flags "Saving is taking too long" when commands have been unsaved for more than 6 minutes **and** at least 500 are pending [core:47067].
- **Retries:**
  - `/save` is retried up to 3 times and `/selection` up to 2.
  - The network layer backs off from 3.75–6.25 s, doubling after 4 attempts up to 30 s.
  - HTTP status mapping: 401 → auth required, 403 → forbidden, 409/429/5xx → server down, 0 → offline [core:124166, 51224, 72640].
- **Large bodies:** request bodies over 500,000 characters switch to a separate upload path [core:123716].

### 7.4 Constants
| Constant | Value |
|---|---|
| command send window | 200 ms throttle, starts at the first unsent command, not restarted |
| selection send window | 200 ms |
| `/save` requests in flight | 1 |
| XHR timeout | 20 s (40 s variant) |
| retry backoff | 3.75–6.25 s, ×2 after 4 attempts, max 30 s |
| ack must also appear on channel | within 30 s, else catch-up |
| "Saving…" minimum display | 2,000 ms (+300 ms in "sent") |
| "Saved to Drive" caption | removed after 3 s |
| BrowserChannel forward timeout / reconnect | 10–20 s / 7–45 s |
| processing too long → reload prompt | 9 s (`docs-mmpt`) |
| hibernate hidden tab | after 20 min; ping every 30 min |
| `streamrows` | 1,000 rows per batch, 5 MB cutoff |
| view `REQUEST_CHUNK` windows | 100 rows first, then 10,000; within 100 rows of a gap |

### 7.5 Not verified / open
- **Verified in the follow-up pass** (§5.4):
  - `/delta` catch-up;
  - stream replay after reconnect;
  - the forced-reload bar and edit lock, triggered with a simulated HTTP 412;
  - large-change replay;
  - hidden-tab hibernation and its wake-up `/delta` (reason 11).
- **Still from code only:**
  - the 30 s "ack must appear on the channel" timer (catch-up reason 2). My attempt to silence only the stream was inconclusive;
  - the server-originated triggers for the reload bar (`X-Reload` header, type-43 "change too large"). The bar itself was shown, but via the 412 path.
- **Unresolved snapshot ids:** the meanings of `25104121` and `105059328` in the snapshot.
- **Signed-in users:** offline mode (IndexedDB `"GoogleDocs"`, persistent queue, service worker) and its "Saved to this device" state.
- **Duplicate resends:** server de-duplication when a timed-out `/save` is resent with the same `reqId`.
- **Blocked edits while offline:** the exact code path that stopped edits for the anonymous editor while disconnected. The queue code would have kept them; the UI refused to open the editor.

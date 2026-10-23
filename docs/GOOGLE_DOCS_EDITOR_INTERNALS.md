# Google Docs Editor Internals — Reverse-Engineering Report

How the Google Docs web editor ("Kix") is built: the bundles, the DOM, how the document is modelled (one string plus style runs), the mutation types it sends, how concurrent edits are transformed (OT), undo, canvas rendering and page virtualization, keyboard/IME/clipboard input, the selection model, the toolbar/menu/action system, document tabs, suggestions and accessibility.

Companion to [GOOGLE_DOCS_DATA_SYNC.md](GOOGLE_DOCS_DATA_SYNC.md), which covers creation and URL routing, loading, saving, real-time sync, reload and offline behaviour. The Sheets equivalents are [GOOGLE_SHEETS_GRID_INTERNALS.md](GOOGLE_SHEETS_GRID_INTERNALS.md) and [GOOGLE_SHEETS_DATA_SYNC.md](GOOGLE_SHEETS_DATA_SYNC.md).

---

## 0. How this was produced (read this first)

| Item | Value |
|---|---|
| Date | 2026-10-22 |
| Client build | `docs.client_js_prod.en_GB.UA24OO9d7L8.es5.O` (server `editors.documents-frontend_20261014.00_p3`) |
| Browser | Two headless Chrome 155.0.8059.85 instances, macOS UA, 1440×900, DPR 2 |
| Document | A throwaway "Untitled document" owned by the user, shared "Anyone with the link → Editor", used by two **anonymous editors**; the owner was also in the document from their own browser. Content grew from empty to 14 pages during the probe. |

**Method.**
1. **REA tooling:** CDP target listing and passive page inspection with script capture (the accessibility tree, DOM attributes and all scripts).
2. **Static analysis** of the exported bundles (Closure Compiler ADVANCED, beautified with js-beautify): read by hand plus four parallel code-reading passes (boot/load, model/mutations/OT, save/sync, rendering/input/UI/routing).
3. **Runtime instrumentation through CDP:**
   - network and canvas `fillText` hooks injected before page scripts;
   - real key, mouse and text input (`Input.dispatchKeyEvent`, `Input.insertText`);
   - DOM dumps of the editor, menus, comment cards and accessibility regions;
   - screenshots; scroll sampling on a 14-page document.

**Evidence labels**

| Label | Meaning |
|---|---|
| **[RT]** | Observed at runtime in the live editor |
| **[CODE]** | Read in the shipped JS, cited as `module:line` in the beautified copies: `kix_core`, `kix_app`, `kix_tertiary`, `kix_pre_tertiary_deps`, `kix_docos`. Minified names (`q_e`, `IJi`, …) are build-specific; the string constants (class names, action ids, wire keys) are the stable anchors |
| **[INF]** | Inferred; the reasoning is stated |

---

## 1. Architecture at a glance

### 1.1 Bundles (lazy-loaded Closure modules) [RT]
Loaded from `docs.google.com/_/docs/_/js/k=docs.client_js_prod.…/m=<module>`, `Cache-Control: public, max-age=31536000, immutable`:

| Module | Size | Role (from code reading) |
|---|---|---|
| `kix_core` | 3.6 MB | Boot (`_createKixApplication`), model and all mutation types, OT helpers, layout, **canvas renderer and tile manager**, input (text-event iframe, IME, clipboard), selection, action registry, routing/URL sync |
| `kix_app` | 3.2 MB | Save/sync transport (`/save`, `/bind`, `/delta`), OT pair rules and rebase, status indicator, toolbar/menu controllers, dialogs |
| `kix_tertiary` | 7.7 MB | Everything secondary: tabs UI, export/publish, Apps Script, AI features, approvals, version history UI… |
| `kix_docos` | 1.35 MB | Comments and suggestion threads ("docos") |
| `kix_nestedsketchycore` | 0.36 MB | Drawings engine (nested drawings) |
| `kix_pre_tertiary_deps`, `datetimeresources`, `voice`, `kix_explore`, `kix_approvals`, `peoplehovercard`, `emojidata` | small | Revision endpoints, date chips, voice typing, Explore, approvals, people cards, emoji |

There are **no Web Workers and no WebSockets** in an anonymous session [RT]; all realtime traffic is XHR (BrowserChannel).

### 1.2 Layering
- **Model:** one character string per tab, with `\u0003`, `\n` and other control characters marking structure, plus **style runs** keyed by style type (`text`, `paragraph`, `list`, `link`, `comment`, …) and **entities** (images, drawings, chips, footnotes, headers). Every change is a small JSON **mutation** (`is`, `ds`, `as`, …).
- **Command/undo layer:** actions build mutations, compute inverses before applying, and push undo entries.
- **Transport:** pending-command queue → `/save` bundles; incoming `/bind` changes are transformed against the queue (data-sync report).
- **Layout:** paragraphs → lines → pages, measured with canvas `measureText`.
- **View:** a tile manager owning one `<canvas>` per visible page; DOM only for carets, drag handles, comment cards and chrome.
- **Input:** an off-screen iframe with a `contenteditable` receives every keystroke, IME composition and clipboard event.

### 1.3 Core principle
**The document text, selections, spelling squiggles and collaborators' selections are painted on canvas; the DOM holds only the chrome and a few overlays** (local and remote carets, embedded-object drag frames, the comment/suggestion cards). Every keystroke is a model mutation applied locally first, then saved and broadcast.

---

## 2. DOM structure [RT]

Body (simplified):
```
body.docs-gm.docsCommonWiz.docs-material
├─ iframe.docs-texteventtarget-iframe.docs-offscreen-z-index        ← all keyboard / IME / clipboard input (625×1, off-screen)
├─ div#docs-chrome.docs-material
│   ├─ div#docs-butterbar-container            (aria-live=assertive: "Trying to connect…" etc.)
│   ├─ div#docs-header-container               (title, star, move, status badge, avatars, Share, account)
│   └─ div#docs-bars
│       ├─ div#docs-menubars > div#docs-menubar.goog-container.goog-container-horizontal   (menubar, §11.1)
│       └─ div#docs-toolbar-wrapper.docs-main-toolbars                                       (toolbar, §11.2)
├─ div#docs-sidebar-container                   (Wiz side panels)
├─ div#docs-texteventtargetbrailleoffsetcalculator
└─ div#docs-editor-container > div#docs-editor  (tabs/outline panel, ruler, the editor below)
```
Editor:
```
div.kix-appview-editor-container
└─ div.kix-appview-editor                                  ← the scroller
   ├─ div
   │  ├─ div.kix-rotatingtilemanager.docs-ui-hit-region-surface          ← receives mouse events
   │  │  └─ div.kix-rotatingtilemanager-content
   │  │     ├─ div.kix-page-paginated.canvas-first-page  (816×1056 CSS px = US Letter at 96 dpi)
   │  │     │   └─ canvas.kix-canvas-tile-content        (1632×2112 backing store at DPR 2)
   │  │     └─ div.kix-page-paginated  > canvas …        (only pages near the viewport, §4)
   │  ├─ div.kix-scrollareadocumentplugin.docs-ui-hit-region-surface      (+ "next tab" floating button)
   │  ├─ div.docs-ui-unprintable ×5                                      (plugin overlay slots)
   │  ├─ div.kix-discussion-plugin > div#docos-stream-view.docos-stream-view[role=list]   ← comment/suggestion cards
   │  └─ div.docos-emoji-picker-plugin
   ├─ div.kix-appview-clipped-ui-elements-container
   │  ├─ div.kix-cursor.docs-text-ui-cursor-blink {transform: translate(x,y)}   ← my caret
   │  │   ├─ div.kix-cursor-caret#kix-current-user-cursor-caret  (2×17, border = caret)
   │  │   ├─ div.kix-cursor-top   └─ div.kix-cursor-name
   │  ├─ div.kix-embeddedobjectdragger(.kix-embeddedobjectdragger-cropmode)   ← image/drawing move & crop frames
   │  └─ div.kix-cursor {left; top}  > .kix-cursor-caret {border-color: <user colour>} + .kix-cursor-top + .kix-cursor-name "<name>"  ← each collaborator
   └─ div.kix-scrollbararea > div.jfk-tooltip.kix-scrollbarwidget[role=tooltip]   (page-number tooltip while scrolling)
```
- **No document text exists in the DOM** (it is only in canvas pixels). With screen-reader support on, the text is exposed through live regions and the `contenteditable` (§13); an optional SVG overlay exists for extensions (§13.2).
- Comment and suggestion cards are ordinary DOM: `div.docos-anchoreddocoview[role=listitem]` (`.docos-docoview-tesla-conflict` for suggestions) with `.docos-replyview`, `.docos-anchoredreplyview-header`, buttons `[aria-label="Accept suggestion"]`, `[aria-label="Reject suggestion"]`, `[aria-label="Mark as resolved and hide discussion"]`, `[aria-label="More options"]`, and the draft box `div.docos-input-textarea[contenteditable][aria-label="Comment draft"]`.

---

## 3. Canvas rendering engine

### 3.1 Tile manager ("rotating tile manager") [CODE kix_core:80732–80872, 168485–168680][RT]
- `q_e` keeps live tiles, a **pool of recycled tiles**, and the visible index range. It builds `div.kix-rotatingtilemanager.docs-ui-hit-region-surface > div.kix-rotatingtilemanager-content`.
- **Paginated mode** (`v_e`, the default "Pages" format): **one tile per page**, class `kix-page-paginated` (first page also `canvas-first-page`). If the document is shorter than 2.5 viewports every page gets a tile; otherwise only pages in `[scrollTop − viewport/3, scrollTop + 2.5 × viewport]`. Tiles leaving the range are reassigned to entering pages (repositioned and invalidated); new tiles are made only when the pool is empty.
- **Pageless mode** (`H_e`, Format ▸ Switch to pageless): tiles are horizontal **bands half a viewport tall**, between 2 and 5 of them, used as a **ring buffer** (band `k` goes to slot `k mod n`). This rotation is where the name comes from.
- Each tile's backing store is a `<canvas class="kix-canvas-tile-content">` with a `contextrestored` listener. Pixel size = `ceil(css × devicePixelRatio × browserZoomFactor × min(multiplier, 3))`: **816×1056 CSS → 1632×2112** at DPR 2 [RT]. Tiles above 8,388,608 device pixels are split across several canvases (browser canvas-area limit) [CODE kix_core:176528–176636].

### 3.2 One canvas per tile, or layered [CODE kix_core:89049–89103, 108760]
- **All-canvas** factory: one canvas paints every layer group. Used on Chrome when `ImageDecoder` exists and flag `docs-ecgd`/`docs-fecgd` or `?chrome_gif_decoding=on` is set (animated GIFs are decoded with `ImageDecoder` and drawn into the canvas). This is what ran [RT: one canvas per page, no SVG].
- **Layered** factory (other browsers): an SVG layer for the background (images behind text), the canvas for text and UI, and another SVG layer above (images, cover image, markup), so animated images stay native.

### 3.3 Paint layers [CODE kix_core:77080, 163111–163116]
| Group | Layers |
|---|---|
| CONTENT_BACKGROUND | page-background, embedded-object-behind-text |
| CONTENT | cell-background, code-snippet-block, paragraph-background, text-background, **text-foreground**, text-decorations, checkbox, table-borders, line-numbers, unresolved-variable |
| CONTENT_FOREGROUND | embedded-object, embedded-object-above-text, cover-image, markup |
| UI | **selection**, **cursor**, **collaborator-cursor**, **spelling-error**, find-highlight, comment-overlays, suggestion-color-bars, revision-diff-*, voice-*, autocorrect-overlay, embedded-object-selection, table-overlays, heading-hover-region, drag-cursor, bookmark-icon, … |
| PRINT | link-annotations |
| ANNOTATION | aria-labels (the optional SVG overlay, §13.2) |

[INF] Selection highlights, squiggles, find highlights and collaborators' selections are painted into the same tile canvas as the text; the only DOM carets are the `kix-cursor` widgets.

### 3.4 Scheduling and invalidation [CODE kix_core:175213–175262, 80714–80778]
- A change invalidates a rectangle on a layer; the manager maps it through zoom and marks only intersecting tiles dirty.
- All dirty tiles are painted in **one `requestAnimationFrame` callback per frame** (a microtask if already inside a rAF).
- Paint = clip to the dirty rect (snapped to device pixels), `scale(dpr × zoom)`, translate by the tile offset, clear and replay each layer's display list.
- Drawing goes through an abstract context: commands are recorded as closures and executed against the real `CanvasRenderingContext2D`.
- [RT] A keystroke reached the canvas ~20–50 ms after the key event: model update, re-layout of the paragraph, then the next frame. There is no fixed delay in the paint path.

### 3.5 Text drawing: why every run is wrapped in U+202D … U+202C [RT][CODE kix_core:176226–176233, 88266–88270]
```
fillText(text, x, y):
  if (direction != MIXED) text = (rtl ? "‮" : "‭") + text + "‬";   // LRO/RLO … PDF
  if (canvas.dir != "ltr") canvas.dir = "ltr";
  ctx.textRendering = "geometricPrecision";
  ctx.font = "[italic ]<weight> <size>px \"<family>\"";  ctx.letterSpacing = …;     // only when changed
  ctx.fillText(text, x, y);
```
- Observed: `fillText("‭Second line SYNC1‬", 101, 134.15…)`: **one call per line run**, not per character [RT].
- [INF] Kix runs its own bidi algorithm and lays runs out in visual order; the override characters stop the browser from re-ordering them. Width measurement wraps the same way, so measured and painted widths agree.

### 3.6 Measurement, fonts, line breaking [CODE]
| Item | Finding |
|---|---|
| Measuring | `OffscreenCanvas(1,500)` (or a hidden canvas) `measureText(wrapped).width` [kix_core:107189–107216, 187171–187206] |
| Cache | widths cached per font key × direction × string, with no eviction [kix_core:71139–71153, 157477–157510] |
| Vertical metrics | from font metadata (unitsPerEm, ascender, descender, lineGap, OS/2 values) delivered by `/document/font/getmetadata` and the inline `fontMetadataMap` [kix_core:16604–16755] |
| Web fonts | `@font-face` rules injected into the page and the measuring document; readiness polled every 200 ms by comparing probe-string widths [kix_core:104895–105072] |
| Line breaking | `Intl.v8BreakIterator` on Chrome, a JS fallback elsewhere [kix_core:89999–90001, 177527] |

### 3.7 Zoom [CODE]
Zoom levels `50, 75, 90, 100, 125, 150, 200` and "Fit" [kix_app:118540, kix_core:18492–18496]. Zoom is a transform: tile rects and the paint transform are scaled; layout stays in document units [INF: no re-layout on zoom].

---

## 4. Virtualization [RT][CODE]
- On the 14-page document (editor `scrollHeight` 15,003 px) the DOM never held more than **2–3 `.kix-page-paginated` page elements**, each with one canvas, while scrolling from top to bottom [RT]. Page elements were reused for new pages and their DOM order rotated [RT], matching the pool/reassignment logic in §3.1.
- The **whole model is in memory** from the start (all chunks are inline; data-sync report §3.2). Only the view is virtualized: there is no data streaming as in Sheets.
- Layout is computed for the whole document (page count and scroll height are known at load) [INF from the scroll height being exact at first paint].
- Scrolling is native: `.kix-appview-editor` is the scroll container (its `scrollTop` drives which pages get tiles) [RT]; a `jfk-tooltip.kix-scrollbarwidget` element is the page-number tooltip shown while scrolling [RT DOM, INF purpose].

---

## 5. Input

### 5.1 The off-screen iframe ("text event target") [RT][CODE kix_core:102037–102193]
- `<iframe class="docs-texteventtarget-iframe docs-offscreen-z-index" scrolling=no>` appended to `body` (`sandbox="allow-same-origin"` under flag `docs-ets`). It is 625×1 px and off-screen [RT].
- Inside: `div[contenteditable=true][tabindex=0][role=textbox][aria-multiline=true][aria-label="Document content"][spellcheck=false][autocapitalize=off][autocorrect=off]`, `contain: content`, with `aria-activedescendant`/`aria-owns` pointing at `#docs-texteventtarget-descendant[role=group]`. At rest it contains two zero-width spaces [RT].
- Focus and the DOM selection are kept inside this iframe all the time; clicks on the page move the model selection and refocus the iframe.

### 5.2 Keys → mutations [CODE kix_core:169647–169789, 81601–81856]
- Listeners on the iframe document: `keydown`, `keypress`, `keyup`, `contextmenu`.
- **Printable characters** (`keypress`, `charCode ≥ 32`, minus Ctrl/AltGr combinations) dispatch a **`typeChar`** event → an insert mutation at the caret (`is`, or `iss` in suggesting mode). Consecutive typing is grouped for undo.
- **Shortcuts:** a Closure `KeyboardShortcutHandler` is filled from **every action's `keys` property** (§11.3) and re-registered when actions are added or enabled. On a match, the action fires and `preventDefault()` is called, **except for cut/copy/paste**, which are left to the browser so the native clipboard events fire in the iframe.
- `beforeinput` handles `insertReplacementText` (OS autocorrect/spell replacement), `deleteByComposition` (Safari) and, on some platforms, `insertText` [kix_core:106926–106974].

### 5.3 IME [CODE kix_core:107119, 186998–187139]
- With `"EditContext" in window` and flag `docs-eec`: the **EditContext API** is attached to the contenteditable (`textupdate`, `characterboundsupdate`, `compositionstart/end`), and the client reports caret bounds back so the candidate window sits at the canvas caret.
- Otherwise classic composition events: `compositionstart`, `compositionupdate` (live preview into the model), `compositionend` (commit), plus `textInput` for keyCode 229.

### 5.4 Clipboard [CODE kix_core:99194–99275, 117190–117212, 1684–1700]
- **Copy/cut** write several flavours: `text/html` wrapped in `<b style="font-weight:normal;" id="docs-internal-guid-<guid>">`, `text/plain`, `text/x-vnd.google-docshtml+html`, `application/x-vnd.google-docs-internal-clip-id`, and document-slice types such as `application/x-vnd.google-docs-document-slice-clip+wrapped`.
- **Paste** is a "paste bin": the contenteditable is cleared, the browser pastes into it natively, and after a 0 ms timeout the content is read and parsed into mutations.
- Menu Copy/Paste call `document.execCommand` after focusing the iframe.
- Edit menu also has **Copy as Markdown** and **Paste from Markdown** [RT].

### 5.5 Spellcheck [RT][CODE]
- The browser's spellcheck is off (`spellcheck=false`). Misspellings come from the server as transient `spellcheck` style mutations (data-sync report §4.8) and are painted on the canvas layer `spelling-error` [kix_core:77080, 64435–64452].
- An on-device spellcheck worker task also exists (`SPELLCHECK_TRIGGER`, kix_core:13742) [CODE; not seen running].

---

## 6. Selection model [RT][CODE kix_core:62375–62393, 150479–150541]

Wire form (sent on `/save`, `/selection` and received in bind type 10):
```json
{"ty":"mc","cl":{"loc_type":0,"si":13,"aps":false,"sbi":false},
 "sr":[[13,23]],"csr":[13,23],"asr":[13,23],"al":{"loc_type":0,"si":24,"aps":false,"sbi":false},"osr":[],"ns":null}
```
| Field | Meaning |
|---|---|
| `ty: "mc"` | selection command type |
| `cl` | **cursor location**. `loc_type` 0 = inline `{si, aps, sbi}`, 1 = positioned object `{id}`, 2 = list item `{pi}`, 3 = list nesting level, 4 = table cell border, 5 = anchored object, 6 = rich link, 7 = markup, 8 = cover image |
| `si` | spacer index: the character offset in the tab's string |
| `aps` | "affinity to previous spacer": the caret belongs to the character before it (end of a forward selection, end of a line) |
| `sbi` | boolean preserved through edits; meaning unknown |
| `sr` | selected ranges `[start, end]`, inclusive |
| `csr` | the selected range that contains the cursor |
| `asr` + `al` | anchor range and anchor location (derived from `csr` if absent) |
| `osr` | other ranges of a multi-range selection |
| `ns` | nested selection (inside an embedded object), flag `docs-text-endes` |

The **current tab is part of the selection**: switching tabs is a selection change, and each tab remembers its last selection [CODE kix_core:159125–159159].

---

## 7. Document model

### 7.1 Text and index space [RT][CODE kix_core:27905–27941, 22823–22903]
- An empty tab is the string **`"\u0003\n"`**: index 0 is the **section start** (it carries the `document`, `headings` and `language` styles), index 1 the final paragraph mark. **User text starts at index 1**; `is` inserts *before* `ibi`; ranges are **inclusive** [RT].
- Structure is encoded as characters in the same string:

| Char | Meaning |
|---|---|
| `\u0003` | section start (headers, footers and footnotes are probably sections too [INF]) |
| `\n` | paragraph end (its `paragraph` style holds alignment, spacing, named style…) |
| `\v` | soft line break (Shift+Enter) |
| `\f` | page break |
| `\u0010` / `\u0011` | table start / end |
| `\u0012` | row start |
| `\u001c` | cell start |
| `*` | inline image/drawing placeholder (tethered to an entity) |
| `#` | footnote reference |
| `-` | horizontal rule |
| `\u001a`, `\u001e`, `\u0019`, `\u001b`, `\u001d`, `\u001f` | equation and equation parts |
| other private characters | chips (person, date, dropdown, …), page number/count, date-time, fields, code snippets, column and sector breaks |

- **Entities** (images, drawings, chips, footnotes, headers, footers, tabs) have ids like `kix.<random>` and properties; they are tethered to a placeholder character [CODE kix_app:16200–16330, 75351].
- **Tabs** ("chapters") are separate models, each with its own `"\u0003\n"`; mutations for any tab but the first are wrapped in `nm` with `["ksm", "t.<id>"]` (§12).

### 7.2 Style types [CODE kix_core:23101–23106]
About 47 style types. Each has a key prefix, may be **anchored** to one character (a paragraph style lives on its `\n`), may be **transient** (never sent by the client, dropped by inserts inside it) and may be **suggestable**.

| `st` | Anchor | Keys |
|---|---|---|
| `document` | `\u0003` | `ds_` margins `ds_mt/mb/ml/mr`, page size `ds_pw/ph`, background `ds_b`, `ds_lhs`, … |
| `headings` | `\u0003` | named styles `hs_nt` (normal), `hs_t` (title), `hs_st` (subtitle), `hs_h1`–`hs_h6`, each `{sdef_ps:{…}, sdef_ts:{…}}` |
| `language` | `\u0003` | `lgs_l` |
| `column_sector` | `\u0003` | `css_ml`, `css_mr`, … |
| `paragraph` | `\n` | `ps_al` (align 0–3), `ps_ls` (line spacing, default 1.15), `ps_sb`/`ps_sa` (space before/after), `ps_il`/`ps_ir`/`ps_ifl` (indents), `ps_hd` (named style: 0 normal, 1–6 headings, 100 title, 101 subtitle), `ps_hdid`, `ps_kwn`/`ps_klt` (keep with next / together), `ps_pbb`, borders `ps_bt/bb/bl/br/bbtw`, `ps_sd` (shading), `ps_ts` (tab stops) |
| `list` | `\n` | `ls_id`, `ls_nest`, `ls_ts`, `ls_c` |
| `tbl`, `row`, `cell` | `\u0010`, `\u0012`, `\u001c` | `tbls_`, `row_`, `cell_` |
| `footnote`, `horizontal_rule`, `equation`, `date_time`, `code_snippet`, `field`, `autogen` | their characters | |
| `text` | — | `ts_bd` bold, `ts_it` italic, `ts_un` underline, `ts_st` strikethrough, `ts_sc` small caps, `ts_va` vertical align, `ts_fs` size (default 11), `ts_ff` family, `ts_tw` weight (400), `ts_fgc2` colour `{hclr_color, clr_type}`, `ts_bgc2` highlight, `ts_lsp` letter spacing |
| `link` | — | `lnks_link` |
| `comment` | — | `cs_cids` (comment-id set) |
| `doco_anchor` | — | `das_a` (comment/suggestion anchors) |
| `bookmark_range`, `named_range`, `ignore_spellcheck`, `import_warnings`, `markup` | — | `brs_id`, `nrs_ei`, `isc_`, `iws_iwids`, `ms_id` |
| `spellcheck` (**transient**) | — | `sc_id`, `sc_ow`, `sc_sl`, `sc_sm`, `sc_sugg` |

Other transient types: autocorrect, ai_suggestion, composing_region, draft_comment, ignore_word, revision_diff, transient_link, voice_*, ….

### 7.3 `_i` flags and defaults [CODE kix_core:120711–120764, 23730][RT]
- Every property `X` has a companion `X_i` ("inherited"). `X_i: true` = take the value from the paragraph's named style (`ps_hd` → `hs_*`) or the document default; `X_i: false` + `X` = explicit override.
- The empty document's chunk sets only `_i: true` on everything, plus a handful of heading-style overrides [RT]; Enter sends the new paragraph's style with explicit values and `_i: false` [RT].
- Example (Bold): `{"ts_ff_i":true,"ts_bd_i":false,"ts_bd":true,"ts_tw":400}`; `ts_tw` has no `_i` and travels with the family [RT][CODE].

### 7.4 Collection values [CODE kix_core:24299–24314, 133599–133663]
Set-like properties (tab stops, comment ids, anchors, suggestions) carry an operation instead of a value: `{"cv":{"op":"set","opValue":[]}}`, `{"cv":{"op":"insert","opIndex":0,"opValue":"kix.30hoj7k9zmdi"}}` [RT]; ops are `set`, `insert`, `delete`, `reference`, `mark_deleted`, `unmark_deleted`. Concurrent `insert`s shift by index; `set` beats anything with priority.

---

## 8. Mutation types (wire format) [CODE kix_core:62403, 93071–93101, 150257–150680, 179272–179520]

A wire string `ty` maps to an internal type (`"is"` → `"kix-is"`); each type has an applier, an inverter, a serializer, a transformer and a compactor, all dispatched by type.

**Text-model mutations**

| `ty` | Fields | Meaning |
|---|---|---|
| `is` | `ibi, s` | insert `s` before index `ibi` [RT] |
| `ds` | `si, ei` | delete inclusive range [RT] |
| `as` | `st, si, ei, sm` | apply style map `sm` of type `st` to the range [RT] |
| `iss` | `sugid, ibi, s` | **suggested** insert [RT] |
| `dss` | `si, ei` | delete suggested text (reject an insertion suggestion; inverse of `iss`) [RT] |
| `msfd` / `usfd` | `sugid, si, ei` | mark / unmark for deletion (suggested delete / its rejection) [RT `msfd`] |
| `msfi` | `sugid, si, ei` | add another suggestion id to suggested text |
| `sas` / `ras` / `astss` | | suggested style / reject it / style suggested text |
| `ae` / `ue` / `de` | `et, id, epm` | add / update / delete an entity (image, drawing, chip…) |
| `ase`, `sue`, `use`, `rue`, `dse`, `mefd`, `uefd` | | suggested variants for entities |
| `te` / `tse` / `ste` / `rte` | `id, spi` | tether an entity to a placeholder index (and suggested variants) |
| `mc` | selection | selection command (§6) |

**Top-level mutations**

| `ty` | Fields | Meaning |
|---|---|---|
| `mlti` | `mts:[…]` | several mutations as one unit (undo, paste, tab creation) [RT] |
| `null` | — | no-op; the server echoes the author's own commands as `{"ty":"null"}` [RT] |
| `nm` | `nmc` (inner command), `nmr: [ref, key]` | nested model: `ksm` = a tab [RT], `dted` = a nested drawing, `dtvc` = a voting chip |
| `mkch` | `d:[props]` | make the document "chaptered" (first tab props, e.g. `[1,"Tab 1"]`) [RT] |
| `ac` / `dc` / `mch` / `ucp` / `utlp` | `d:[…]` | add / delete / move a tab, update tab properties, update top-level properties [RT `ac`, `dc`] |
| `rplc` / `rvrt` | `snapshot:[…]` | replace / revert the whole model (version restore) |
| `umv`, `umfbs`, `uof`, `ord` | | model version, feature bits, other flags |
| `at` / `dt` / `rt` / `ut` | `tdai, tti, tai, tt, tc, tdd` | assigned tasks |
| `dat`, `dar`, `dut`, `dup`, `ddt`, `ddhp`, `ddr`, `acrd`, `dtf`, `dcdr`, `dcdt`, `apdd` | | comment-thread / discussion records in the model |

---

## 9. Operational transformation [CODE kix_app:117804–118145, 34406–34471; kix_core:20897–20922, 133323–133345]

### 9.1 Wiring
`transform(a, c, priority)` dispatches on the type of `a`. Lists of mutations are transformed pairwise in both directions; `mlti` element-wise; `nm` × `nm` only when they reference the same tab/drawing; anything against `rplc`/`rvrt` becomes null.

### 9.2 Pair rules
| `a` against `c` | Rule |
|---|---|
| `is` × `is` | same `ibi` and `a` has priority → `a` stays; otherwise `a.ibi` shifts by `c`'s length when `a.ibi ≥ c.ibi`. **The side with priority stays left on a tie** (`iss` alike) |
| `is` × `ds` | an insert strictly inside the deleted range is dropped; otherwise shifted |
| `ds` × `is` | an insert inside the range extends the delete; at/before `si` shifts it |
| `ds` × `ds` | range mapped through the other delete; null if nothing is left |
| `as` × `is` | transient style + insert inside → null; anchored style → index shifts; otherwise an insert at `ei+1` extends the range |
| `as` × `ds` | transient overlapping → null; otherwise range mapped |
| `as` × `as` (same `st`) | range split into left / overlap / right; in the overlap a shared key is kept from `a` only with priority, else `c` wins; collection values merge by op |
| `te` × `is`/`ds` | `spi` shifts; null if its placeholder is deleted |
| `ae` × `ae` same id | merged as an update |
| anything on a deleted entity | null |

### 9.3 Who gets priority [CODE][RT]
- **Client rebase** (`IJi`, kix_app:34406): when a remote change arrives, the pending local bundles (sent, then unsent) are transformed against it **with priority**, and the remote change against them without. The pending queue is rewritten in place and the transformed remote change is applied.
- **Observed** (data-sync report §5.4): A and B both inserted at index 12 from revision 13; the server ordered A first; the final text everywhere was `…BBBAAA`. B's rebase kept its pending `BBB` at 12 and shifted the incoming `AAA` to 15; A received B's insert already transformed by the server as `is 12 BBB`. [INF] So on the server, too, an op being rebased past already-sequenced ops wins ties and lands to the left.
- **Revision checks** (`OJi`, kix_app:34471): incoming start < current+1 → stale (drop); > current+1 → gap (catch-up); transient messages (spellcheck) are expected at the current revision.

### 9.4 Compaction [CODE kix_core:149948–149957]
Contiguous inserts merge into one `is` before sending (`"PRO"`, `"BE alp"` [RT]); deletes merge only under flag `docs-text-edsc`, which is why three Backspaces went out as three `ds` [RT].

---

## 10. Undo and redo [CODE kix_core:42641–43648, 62166–62232, 137459–137546][RT]
- The **inverse is computed from the model before applying** each edit: `is` → `ds`, `iss` → `dss`, `as` → the previous values for the keys it touched (per run), `msfd` → `usfd`.
- Undoing a delete re-inserts the slice and emits, **for every style type present in the slice, the full value of each run**, even defaults. That is the long undo bundle observed:
  ```json
  {"ty":"mlti","mts":[{"ty":"is","ibi":21,"s":"i"},
    {"ty":"as","st":"bookmark_range","si":21,"ei":21,"sm":{"brs_id":{"cv":{"op":"set","opValue":[]}}}},
    {"ty":"as","st":"comment",…"sm":{"cs_cids":{"cv":{"op":"set","opValue":[]}}}},
    {"ty":"as","st":"doco_anchor",…}, {"ty":"as","st":"ignore_spellcheck",…}, {"ty":"as","st":"import_warnings",…},
    {"ty":"as","st":"link",…"sm":{"lnks_link":null}}, {"ty":"as","st":"markup",…}, {"ty":"as","st":"named_range",…}, …]}
  ```
  [INF] Otherwise the re-inserted text would pick up the styles of its neighbours.
- Undo/redo stacks hold entries `(edit, mode, timestamp)`. An entry merges into the previous one when both are typing edits or are at most 2,000 ms apart. Older entries are rebased against remote changes with the same transformer, so undo works after others edit.
- [RT] ⌘Z after three Backspaces restored only the last deleted character.

---

## 11. Toolbar, menus and actions

### 11.1 Menubar [RT]
`div#docs-menubar.docs-menubar.goog-container.goog-container-horizontal` holds `div#docs-<name>-menu.menu-button.goog-control[role=menuitem]` items. An open menu is a Closure `div.goog-menu.goog-menu-vertical.docs-material.shell-menu[role=menu]` of `div.goog-menuitem[role=menuitem]` with `.goog-menuitem-label`, a shortcut in `.goog-menuitem-accel`, `aria-haspopup` for submenus and `[role=separator]` dividers.

Contents (anonymous editor; *italic* = disabled for anonymous):

| Menu | Items |
|---|---|
| File | *New ▸*, *Open ⌘O*, *Make a copy*, *Share ▸*, Email ▸, Download ▸, *Approvals*, Record video, *Rename*, *Move*, *Add a shortcut to Drive*, *Move to bin*, *Version history ▸*, *Make available offline*, *Details*, *Security limitations*, Language ▸, Page setup, *Print preview*, Print ⌘P |
| Edit | Undo ⌘Z, Redo ⌘Y, Cut ⌘X, Copy ⌘C, Copy as Markdown, Paste ⌘V, Paste without formatting ⌘⇧V, Paste from Markdown, Select all ⌘A, Delete, Find and replace ⌘⇧H |
| View | Mode ▸, Comments ▸, Expand/Collapse tabs and outlines sidebar, Text width ▸, Show print layout, Show ruler, Show equation toolbar, Show non-printing characters ⌘⇧P, Show increased menu spacing, Show markups, Zoom ▸, Full screen |
| Insert | *Image ▸*, *Cover image ▸*, Table ▸, Building blocks ▸, Smart chips ▸, Link ⌘K, Drawing ▸, *Chart ▸*, Symbols ▸, Equation, Tab ⇧F11, Horizontal line, Break ▸, Bookmark, Page elements ▸, Comment ⌘⌥M |
| Format | Left-to-right / Right-to-left text, Text ▸, Paragraph styles ▸, Align and indent ▸, Line & paragraph spacing ▸, Columns ▸, Bullets and numbering ▸, Headers and footers ▸, Page numbers, Page orientation, Switch to pages / pageless format, Table ▸, Image ▸, Borders and lines ▸, Clear formatting ⌘\ |
| Tools | Spelling and grammar ▸, Word count ⌘⇧C, Review suggested edits, *Compare documents*, Citations, *Variables*, Line numbers, *Explore ⌘⌥⇧I*, Linked objects, Dictionary ⌘⇧Y, *Translate document*, Voice typing ⌘⇧S, Notification settings, Preferences, Accessibility, *Activity dashboard* |
| Extensions | Add-ons ▸, *Apps Script* |
| Help | Search the menus ⌥/, Docs Help, Training, Updates, Help Docs improve, Report abuse, Privacy Policy, Terms of Service, Keyboard shortcuts ⌘/ |
| Accessibility (hidden until screen-reader support is on) | Verbalise to screen reader ▸, Edits ▸, Comments ▸, Footnote ▸, Headings ▸, Graphics ▸, List ▸, Link ▸, Table ▸, Section ▸, Tabs ▸, Misspelling ▸, Formatting ▸, Bookmarks ▸, Show live edits ⌘⌥⇧R |
| Debug (hidden, `#docs-debug-menu`) | empty in this build [RT]; in code: JS Error, Toggle dark mode, Show live region log, Print/Apply serialized selection command, Upload temporary blob… [kix_core:18577–18600] |

### 11.2 Toolbar [RT]
Server-rendered Closure markup (`div#boldButton.goog-toolbar-toggle-button.goog-toolbar-button` with outer/inner boxes) that the client decorates [CODE kix_app:142028–142037]. Accessible names in order:

Search the menus · Undo (⌘Z) · Redo (⌘Y) · Print (⌘P) · Spelling and grammar check (⌘⌥X) · Paint format · Zoom (combobox, 100%) · Styles ("Normal text") · Font ("Arial") · Decrease font size (⌘⇧,) · font size field (11) · Increase font size (⌘⇧.) · Bold (⌘B) · Italic (⌘I) · Underline (⌘U) · Text colour · Highlight colour · Insert link (⌘K) · Add comment (⌘⌥M) · Align and indent · Line & paragraph spacing · Checklist (⌘⇧9) + menu · Bulleted list (⌘⇧8) + menu · Numbered list (⌘⇧7) + menu · Decrease indent (⌘[) · Increase indent (⌘]) · Clear formatting (⌘\) · **Editing mode** switcher · Hide the menus (Ctrl+Shift+F) (^)

- When the editor goes read-only (offline, view mode), the formatting group disappears and only Search, Undo/Redo (disabled), Print, Spelling, Paint format, Zoom and Add comment remain [RT].
- The title bar holds the document title, the save-status badge (`.docs-save-indicator-container`, aria-label "Document status: …"), collaborator avatars, the comments button, Share and the account button [RT].

### 11.3 Action registry [CODE kix_core:17520–17675, 19312–19861; kix_app:56840–56872, 85342–85459]
- Every command is an **action** built with a builder: `Sw("docs-bold")` → label "Bold", keys `["Ctrl+B"]`, icon `editors-ia-bold`, synonyms `"strong | dark"`, category "Text formatting", logging id, … Properties: `label`, `hint`, `icon`, `keys`, `keys-enabled`, `enabled`, `visible`, `selected`, `value`, `radio`, `synonyms`, `category`, `long-label`, `mnemonic`, `force-ctrl-key`, `badge-text`, ….
- Actions live in a global registry by id. **Toolbar buttons bind to actions by DOM id** (e.g. `boldButton` ↔ `docs-bold`): enabled/selected/label/keys are copied to the control and kept in sync through property-change events, and the control's click fires the action.
- An action's command builder reads its value and the selection and produces mutations; its `enabled` state is computed from conditions (editable, not read-only, selection type). The Bold button's pressed state is the action's `selected`, which follows its value [CODE kix_app:22616–22621]; [INF] the value is updated from the selection's `ts_bd` on selection change (that step was not traced).
- Menus are built from lists of action ids (`null` = separator); mnemonics are set per action.
- **Keyboard shortcuts are the actions' `keys`** registered in the shortcut handler (§5.2); there is no separate keymap. The "Keyboard shortcuts" dialog (⌘/) lists them grouped by category.
- **Search the menus** (⌥/, action `docs-omnibox`) is an autocomplete over the same registry, matching labels and `synonyms`.

### 11.4 Editing / Suggesting / Commenting / Viewing [RT][CODE kix_core:18450–18464]
`#docs-toolbar-mode-switcher.docs-mode-switcher` (aria-label "Editing mode", class `edit-mode`/`suggest-mode`/`comment-mode`/`view-mode`) opens a menu of `menuitemradio`s:

| Item | Description | Action / shortcut |
|---|---|---|
| Ask to edit | Request to be an editor | — |
| **Editing** | Edit document directly | `docs-mode-switcher-edit`, ⌘⌥⇧Z |
| **Suggesting** | Edits become suggestions | `docs-mode-switcher-suggest`, ⌘⌥⇧X |
| **Commenting** | Add comments to the document | `docs-mode-switcher-comment` |
| **Viewing** | Read or print final document | `docs-mode-switcher-view`, ⌘⌥⇧D |

Suggesting mode changes the mutations, not the transport: typing emits `iss` with a `sugid`, deleting emits `msfd`, formatting `sas` (data-sync report §6).

---

## 12. Document tabs ("chapters") [RT][CODE]
- Tabs are called **chapters** internally (actions `kix-add-chapter`, `kix-delete-chapter`, `kix-move-chapter`, `kix-open-chapter`, `kix-update-chapter-properties`, `kix-make-chaptered`; nested "subchapters" are sub-tabs).
- Ids: the first tab is `""` internally and **`t.0`** in URLs; others are `t.<random>`. Default titles are "Tab N" (regex `^Tab ([1-9][0-9]*)$`).
- Adding a tab [RT]: `mkch` (title the first tab) + `ac` (new id, props `[1,"Tab 2"]`, position `[1]`) + `nm`-wrapped default styles for the new tab's own model; the URL changes to `?tab=t.<id>` via `pushState`. Deleting: `dc`.
- The left panel ("Document tabs", `+` to add, `⋮` per tab, headings outline under each tab) is a Wiz component; the badge on a tab shows its pending-suggestion count [RT]; tabs can be reordered by drag-and-drop [CODE kix_tertiary:181630–181648].
- Page setup (pages vs pageless) is per tab [CODE kix_tertiary:184436–184465].

---

## 13. Accessibility

### 13.1 Screen-reader support (⌘⌥Z) [RT][CODE kix_core:17824–17845, 17968]
- On load an off-screen element announces how to enable screen-reader support.
- Turning it on reveals the **Accessibility** menubar item and announces, through a polite live region: "Screen reader support enabled. `<owner>` has joined the document. 1 visible tab named Tab 1 On page 1. PROBE alphaBBBAAA ONB …" (the page text follows).
- Other live regions: `#docs-butterbar-container` (assertive, atomic: connection/save banners), the status badge (polite), `sharing-aria-region`, "Banner hidden".
- The contenteditable in the iframe is the focus target (`role=textbox`, `aria-label="Document content"`); in braille mode the iframe body is 3,000 px wide and mirrors text around the caret for cursor routing [CODE kix_core:102078–102181].

### 13.2 Annotated canvas for extensions [CODE kix_core:73779–73912, 88496–88522, 108763–109805, 175438–175505]
- `window._docs_annotate_getAnnotatedText(extensionId)` returns `{getText(), getAnnotations(), getSelection(), setSelection(start, end)}` (annotations: links, inline objects, suggested deletions, horizontal rules). It rejected without a valid id [RT] and is refused for client-side-encrypted docs.
- When an extension sets `window._docs_annotate_canvas_by_ext` (or flag `kix-ealct`), each tile gets an extra `div.kix-canvas-tile-text` with an `<svg>` of `<g role="paragraph">` groups and one transparent `<rect aria-label="<run text>" data-font-css="…">` per `fillText` run, plus `div.kix-canvas-tile-selection` (SVG selection). Off in this session (0 SVGs) [RT].

---

## 14. Condensed design summary (observed patterns)
1. **The document is a string.** Structure (paragraphs, tables, sections, objects) is encoded as control characters in one string per tab; formatting is style runs over index ranges; objects are entities tethered to placeholder characters.
2. **Every change is a small named JSON mutation** (`is`/`ds`/`as` and friends). The same format is used for the initial load (replayed chunks), local edits, saves, broadcasts, undo and suggestions.
3. **Local first, then save, then broadcast.** The local model changes and repaints in tens of milliseconds; `/save` follows within 200 ms; others receive the mutation on `/bind` ~0.45 s later.
4. **OT on character indices** with a fixed priority rule, so concurrent inserts at one point converge to the same order everywhere without locks or conflict dialogs.
5. **Canvas pages, recycled.** One canvas per visible page (or a ring of bands in pageless mode), at device resolution, painted once per frame from dirty rectangles. Only carets and object frames are DOM.
6. **All input goes through one hidden iframe contenteditable**, so keyboard, IME, autocorrect, clipboard and screen readers work through standard browser APIs while the visible document is pixels.
7. **One action registry** feeds the toolbar, menus, shortcuts and menu search.

---

## 15. Not verified / open questions
- **Pageless mode** rendering (band ring buffer) was read in code, not observed.
- **Layered (SVG + canvas) tiles** for non-Chrome browsers: code only.
- **Line breaking, justification and hyphenation** details were not traced.
- **`sbi`** in the selection and the `F.F` resolution multiplier (capped at 3): meaning unknown.
- **Undo grouping** for deletions: only one case observed (§10).
- **Server-side OT**: inferred from one concurrent-insert test and the client's own rules.
- **Headers, footers and footnotes** as `\u0003` sections of the same string: likely, not confirmed.
- **Private-use characters** for some chips/fields and the `sugid` format beyond `suggest.<12 chars>`.
- **Debug menu**: whether `?Debug=true` alone reveals it.
- **IME via EditContext**: flag-dependent; not exercised.
- **Braille mode DOM contents**: not captured.

---

## Appendix A: Evidence references
REA evidence records (session-local IDs):

| Operation | Evidence ID |
|---|---|
| `list_browser_targets` | `ev_38f4ea47…` |
| `inspect_web_page` (accessibility tree, DOM attributes, scripts) | `ev_31c35826eb1546b34f3419cebe8633e5c710fd539e84fe00dc9d766ba162425a` |

**Runtime probes:** network and canvas `fillText` hooks; DOM dumps of the editor, body, menus (each menubar menu opened), mode-switcher menu, comment/suggestion cards, carets and live regions; scroll sampling of page tiles; two-browser sync, concurrency, suggestion, comment, tab, reload, offline and save-failure scenarios.

The raw logs, screenshots, beautified bundles and the four code-reading reports were kept in the session scratchpad.

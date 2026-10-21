# Google Sheets Grid Internals — Reverse-Engineering Report

How the Google Sheets web client renders cells, runs its canvas drawing engine, virtualizes rows/columns/data, resizes columns and rows, handles keyboard navigation, selection, drag operations (fill handle, move, freeze) and copy/paste.

**Out of scope:** the formula/calculation engine (it runs in a separate J2CL + WebAssembly Web Worker, `calcworkerhost_*.js` + `calcworker_wasm_cd.wasm`, and was not analysed).

---

## 0. How this was produced (read this first)

| Item | Value |
|---|---|
| Date | 2026-10-21 |
| Client build | `spreadsheets.waffle_js_prod.en_GB.wAOnMzTn1tI.es5.O` (served for both the headless and the normal Chrome UA) |
| Browser | Chrome 155.0.8059.85, macOS UA, window 1440×900, DPR 2 (also tested at DPR 1, 1.25, 1.5, 3) |
| Sheets used | (1) Google's public sample "Example Spreadsheet" `1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms` (view-only, 101 rows × 22 cols, row 1 frozen). (2) A throwaway sheet shared "Anyone with link → Editor" by the user, used for edit-only features (resize, fill, move, freeze, paste) and a generated 30,000-row data set. |

**Method.**
1. **REA (reverse-engineer-anything) tooling:** CDP target listing, passive page inspection with script capture, browser scenario capture (full DOM), script export, event-listener inspection, screenshots.
2. **Static analysis** of the exported bundles. They are Closure Compiler ADVANCED output; the renderer (`ritzmain`) is largely J2CL-compiled Java. Bundles were beautified with js-beautify and read by hand plus four parallel code-reading passes (renderer, virtualization, keyboard/selection, resize/drag/clipboard).
3. **Runtime instrumentation through CDP:**
   - `CanvasRenderingContext2D` and `Path2D` were wrapped *before page scripts ran* to log every paint call;
   - `DataTransfer.setData` and the paste event were hooked;
   - real trusted mouse, keyboard and wheel input was dispatched;
   - DOM, scroll and network state were sampled;
   - JS stack traces were captured at paint calls and mapped back to beautified source lines.

**Evidence labels used throughout**

| Label | Meaning |
|---|---|
| **[RT]** | Observed at runtime in the live app (instrumented paint log, DOM/state sampling, network, screenshot). |
| **[CODE]** | Read directly in the shipped JS. Cited as `module:line` = line in the js-beautify'd copy of that module (`core`, `ritzmain`, `edit`). Minified names such as `s1c` are build-specific. |
| **[INF]** | Inferred from names, strings or structure. The reasoning is stated, and it was not directly confirmed. |

Where runtime and code agree, both labels are given. Anything not verified is listed in §14. The data loading, saving and real-time sync pipeline is covered separately in [GOOGLE_SHEETS_DATA_SYNC.md](GOOGLE_SHEETS_DATA_SYNC.md).

---

## 1. Architecture at a glance

### 1.1 Bundles (lazy-loaded Closure modules) [RT]
Modules are loaded from `docs.google.com/_/spreadsheets/_/js/k=…/m=<module>`:

| Module | Size | Role (from code reading) |
|---|---|---|
| `core` | 3.05 MB | App shell, grid **view/controller**, scroll, events, selection overlays, input box, drag engine, canvas owner |
| `ritzmain` | 2.89 MB | **Canvas renderer** (cell/gridline/header/text painting, text layout, row/col size model, prefix sums), data streaming (`streamrows`). Mostly J2CL (Java→JS) |
| `edit` | 4.67 MB | Editing features, commands' bodies, autofill series engine, clipboard serialization/parsing, menus |
| `postshellbase` | 2.65 MB | Shell UI |
| others | small | `docos`, `chips`, `columnsmith`, `namedtables`, `ritzfilter`, … |

The calc worker is a separate Web Worker (`/spreadsheets/j2clritzapp/static/client/js/…calcworkerhost…js` with a WASM payload) **[RT]**.

### 1.2 Layering
- **Model:** cells, sizes, merges, frozen counts.
- **Grid view/controller (core):**
  - scroll position;
  - selection model `DCc`;
  - DOM overlays: selection, borders, fill handle, resizers, freeze bars, draggers, editor;
  - one `<canvas>` owned by `YRc`.
- **Renderer (ritzmain):** paints into that canvas through a wrapper chain:
  `Dbi → Gbi (device-px geometry, path batching, text batcher) → qOh → eci (state-caching ctx wrapper) → CanvasRenderingContext2D` **[CODE ritzmain:166547–167340]**.
- **Input path:**
  - keyboard → a hidden contenteditable (`#waffle-rich-text-editor`) → Closure key handlers → grid key controller (`oed`) or the document-level shortcut registry;
  - mouse → the quadrant containers → hit-test → mouse controller (`Ifd`).

### 1.3 Core principle
**Everything that is cell content, gridlines and headers is painted on one canvas.** Everything interactive and transient is absolutely positioned **DOM**:
- selection tint and borders, active-cell border;
- copy border, fill handle and its preview;
- resize handles, freeze bars, row/column drag ghosts;
- the cell editor itself.

---

## 2. DOM structure of the grid [RT]

Captured with REA `capture_browser_scenario` (full DOM) and live queries:

```
body.docs-gm.docs-material.docs-grille-gm3 (role=application)
└ #docs-editor-container > #docs-editor
  └ #waffle-grid-container
    └ #0-grid-container.grid-container            (style: touch-action: pan-x pan-y)
      ├ #0-row-headers-background       (46 × H)   ┐ plain DIVs behind the canvas
      ├ #0-column-headers-background    (W × 24)   ┘
      ├ #0-selected-row-headers-background / #0-selected-column-headers-background
      ├ #0-grid-table-container
      │  ├ .grid-table-container.fixed-table-container (height = col header + frozen rows)
      │  │  └ #0-fixed.grid-fixed-wrapper
      │  │     ├ .fixed4-inner-container (46 wide)    → #fixed_left.uberlay   (overlay layers)
      │  │     └ .fixed4-inner-container (rest)       → .waffle-background-container, #fixed_right.uberlay
      │  ├ .grid-table-container (scrollable part)
      │  │  └ #0-scrollable.grid-scrollable-wrapper
      │  │     ├ .grid4-inner-container (46 wide)     → #scrollable_left_0..N.uberlay
      │  │     └ .grid4-inner-container (rest)        → #scrollable_right_0..N.uberlay  ← grid mouse listeners
      │  │  └ .waffle-footer-container (“Add [1000] more rows at the bottom” widget, edit mode)
      │  └ <canvas style="position:absolute;top:0;left:0;z-index:2;width:1428px;height:621px;padding-top:…">
      ├ #0-static-overlay-container (focused-overlay, post-paste menu, .rowcol-dragger ×2, .resizer ×2, .freezebar ×2)
      ├ #0-grid-shim-bottom / #0-grid-shim-right (15px scrollbar gutters)
      ├ .native-scrollbar.native-scrollbar-y  (overflow: scroll) > div (1px × totalHeight)
      └ .native-scrollbar.native-scrollbar-x  (overflow: scroll) > div (totalWidth × 1px)
… elsewhere in body:  .input-box > #waffle-rich-text-editor.cell-input (contenteditable, role=textbox)
```

### Overlay layers
Each "uberlay" holds about 11 `.overlay-container-ltr` layers with z-indexes 5–14:
- `z-index:5` holds the `.selection` tint divs;
- `z-index:7` holds the `.range-border` sets (active cell, selection, copy, autofill);
- `z-index:8` holds the fill handle;
- and so on.

Overlay elements and their computed styles [RT]:

| Element | Look |
|---|---|
| `.range-border.active-cell-border` | 4 divs (N/S/E/W), 2px solid `rgb(50,113,234)` |
| `.selection` | fill `rgb(14,101,235)`, `opacity:.1` |
| `.range-border.selection-border` | 4 divs, 1px solid `rgb(50,113,234)` |
| `.range-border.waffle-clipboard-border` | 2px **dashed** `rgb(50,113,234)`, static, no animation |
| `.range-border.autofill-border` | 1px **dashed** `rgb(119,119,119)` |
| `.autofill-handle` | 8×8 circle (`border-radius:50%`), background `#0B57D0`, 1px white border |
| `.autofill-cover` | 8×8, `cursor: crosshair` |
| `.selection-border-cover` | invisible strip over the hovered selection edge, `cursor: grab` |
| `.resizer-handle-bar` | 5px wide, `#DDE3EA` |
| `.rowcol-dragger-drop-bar` | 2px `#777` |
| `.freezebar-handle-bar` | 2px `#A8C7FA` |
| `.freezebar-drop-bar` | 4px `#E3E3E3` |

---

## 3. Canvas rendering engine

### 3.1 The canvas
- **One canvas for the whole grid** (cells of all four frozen quadrants, row headers, column headers, corner, freeze bars) **[RT][CODE core:94160]**.
- Context: `canvas.getContext("2d", {alpha: false})` **[RT][CODE core:93727 `nRc`]**. It is opaque, so the compositor needs no blending. On Gecko, `mozOpaque = true` is also set.
- Two other canvases exist **[RT]**:
  - a detached **1×500 canvas used only for `measureText`**;
  - an `OffscreenCanvas(0,0)` used once as a feature test (core:145207).
  - The probe saw no tile canvases and no offscreen back buffer.
- **Backing store = CSS size × devicePixelRatio**, rounded **[RT][CODE core:93737 `pRc`]**:
  - 1428×621 CSS → 2856×1242 at DPR 2;
  - 1785×885 at DPR 1.25;
  - 4284×2124 at DPR 3.
  - The CSS size is first snapped to whole device pixels (`Math.round(w*dpr)/dpr`).
- **Sub-pixel alignment padding** **[RT][CODE core:94232 `YRc.setSize`]**:
  ```js
  a = Ju(canvas).scale(dpr);                                   // page offset in device px
  canvas.style.paddingTop  = `${(Math.round(a.y) - a.y) / dpr}px`;
  canvas.style.paddingLeft = `${(Math.round(a.x) - a.x) / dpr}px`;
  ```
  This pushes the canvas so its top-left lands on a whole device pixel, keeping 1-px lines crisp.
  - Observed `padding-top: 0.421875px` (DPR 1) and `0.321875px` (DPR 1.25, page y 142.078 → 177.598 device px → +0.402 device px).
  - At DPR 1.5, 2 and 3 the value came out negative. CSS ignores negative padding, so `0px` was observed.
- **Resize** **[CODE core:104040, 104481]**: `q1c` recomputes the viewport and calls `setSize`, then `o1c(…, false)` does a **full repaint**. Assigning `canvas.width` clears the bitmap.
  - **[RT]** Changing only the device scale factor did not repaint until a size change happened.
- **Tab visibility** **[CODE core:94217]**: on Chrome, when the tab becomes visible or focused (and more than 1 s has passed), the canvas is resized by −1px and back, then fully repainted. **[INF]** This recovers a discarded GPU backing store.
- **[RT]** Painting pauses entirely while the tab is hidden, because rAF does not run.

### 3.2 Coordinate spaces
| Space | Used for | Conversion |
|---|---|---|
| **logical px** (100 % zoom) | Model sizes (row height 21, column width 100), text layout, `fillText` coordinates | — |
| **CSS px** | DOM overlays, scrollbars, hit-testing | logical × zoom |
| **device px** | `fillRect`, clip rects, gridline paths, blits | logical × **S**, where **S = DPR × zoom** (`YP`, ritzmain:142151) |

- Rects and lines are emitted in **device px**, with an identity transform.
- Text is drawn after `ctx.scale(S,S)`, in logical px **[RT]**: `scale(2,2)` at 100 %/DPR 2, `scale(3,3)` at 150 %/DPR 2, no scale at 50 %/DPR 2.
- **Each row and column size is rounded to whole device pixels** **[RT][CODE ritzmain:148642 `cLh`]**:
  - at DPR 1.25 a 21px row is 26 device px (20.8 CSS px pitch);
  - at DPR 1.5 it is 32 device px (21.33 CSS px).
  - The grid therefore drifts slightly from nominal CSS size at fractional DPRs, but every line stays on the pixel grid.

### 3.3 Context wrapper and state caching [CODE ritzmain:166897–167256]
- `eci` wraps the raw context and keeps parallel state stacks:
  - `Tbi`: uniform-scale transform stack;
  - `Vbi`: fill colour;
  - `aci`: stroke width, colour, cap and dash;
  - `Xbi`: shadow;
  - `dci`/`bci`: font family, size, weight, italic, letterSpacing and bidi mode.
- `save()`/`restore()` push and pop all of them together with `ctx.save/restore`.
- Stroke and font setters assign only when the value changes. Fill colour is always assigned, which matches the many redundant `fillStyle` sets seen in logs [RT].
- Colours are emitted as `rgba(r,g,b,a)` with alpha rounded to 3 decimals. Example: gridline alpha 34/255 → `rgba(31,31,31,0.133)` [RT].
- **Paint font string:** `` `${italic?"italic ":""}${weight} ${round(px*1e4)/1e4}px "${family}"` `` → `400 13.3333px "Arial"` [RT][CODE ritzmain:167085].
- **`fillText` wrapper** [CODE ritzmain:167182]:
  1. forces `canvas.dir = "ltr"`;
  2. wraps text in bidi override characters when needed: **LRO…PDF (U+202D…U+202C)** for LTR measurement, **RLO…PDF** for RTL runs, adding an RLM after a trailing ZWJ;
  3. sets `textRendering = "geometricPrecision"` **only on ChromeOS** (`Vba()` = CrOS);
  4. never passes `maxWidth`.
  - [INF] The layout engine has already done the bidi reordering, so the canvas must not reorder again.
- **`drawImage` wrapper:** temporarily sets `filter` (`none` or an SVG `url(#filter-N)`) and lowers `imageSmoothingQuality` to `medium` unless it is already `high`.

### 3.4 Scheduling and invalidation
- Paint runs **inside a `requestAnimationFrame` callback**. The rAF wrapper `CCc` (core:83283) falls back to `setTimeout`. **[RT]** The stack for a wheel-scroll paint bottoms out in the rAF callback (core:83293).
- Scroll deltas are **accumulated and coalesced into one rAF** (`mDc`, core:83673). One frame gives one position update and one paint [CODE].
- What repaints what [RT + CODE core:103597, 104193, 103680]:

| Trigger | Canvas work |
|---|---|
| Initial load / window resize / zoom change | **Full repaint** of all regions and headers |
| Scroll | **Self-blit** of the still-valid area plus paint of the newly exposed strips. Row headers repaint on vertical scroll, column headers on horizontal scroll. |
| Selection or active-cell change (keyboard, click) | **Headers only** (row headers, column headers, corner, freeze bar). Cells are untouched because the selection is DOM. **[RT]** An ArrowDown repainted only the header regions (40 fillText). |
| Mouse hover over cells | **Nothing** [RT]. Interactive cell states (chips, checkboxes) repaint just that cell's rect in each pane [CODE `z1c`]. |
| Data arrival, cell edit, format change | Affected regions, or full repaint |
| Column/row resize commit | Full repaint (275 fillText observed) [RT] |
| During resize, drag-move or fill drag | **Nothing.** Previews are DOM-only [RT] |

### 3.5 Full repaint: region order and layers
**Region order** [RT, from the paint log; CODE core:94204 `ZRc`, 93919 `KRc`]. Each region is `save → beginPath → rect(clip) → clip → … → restore`:
1. Scrollable rows × scrollable columns (the main cell area)
2. Frozen rows × frozen columns
3. Frozen rows × scrollable columns
4. Scrollable rows × frozen columns
5. Row headers (scrollable part), then row headers (frozen part)
6. Column headers (scrollable, then frozen)
7. Corner box: `#F8F9FA` fill, `#C0C0C0` border
8. Freeze bars: `fillRect` `#c7c7c7`, 4 × zoom CSS px thick, which is **8 device px at DPR 2** [RT]
9. Area beyond the last row/column: `#f8faf8` [CODE core:93950]

**Layers within a cell region** [CODE ritzmain:155300 `mVh`], drawn in this order:
1. backgrounds
2. slanted backgrounds (rotated text)
3. **gridlines + borders**
4. slanted borders
5. **text**, chips and rich values. All text is **queued and flushed last** (`begin()`/`end()`).
6. images in cells
7. sparklines
8. note/comment triangles
9. table-header icons
10. chip, people and table icons
11. data-validation/filter dropdown arrows
12. data-validation chevrons
13. group/pivot ± icons
14. checkboxes

**Headers** are painted as a **mini-sheet through the same cell pipeline** [CODE ritzmain:155065, 155094], with layers: backgrounds, text, group buttons, gridlines.
- Column headers add a 5px `#DADCE0` top strip in some modes, and header images/dropdowns.
- A second pass draws hidden-row/column arrow markers.

Hit regions for chips, checkboxes, filter buttons and data-validation arrows are **rebuilt during paint** (`"CHECKBOX"`, `"CHIP"`, `"FILTER"`, …) [CODE ritzmain:6080].

### 3.6 Incremental scrolling: self-blit [RT][CODE core:103597 `s1c`, 93769 `tRc`]
The viewport is kept as a **fractional row/column index box**. On scroll:
1. **Intersect** the old and new viewports. A full repaint is used instead when there is no overlap, the overlap is ≤ 1 row, or the blit would be empty.
2. **Blit**: `ctx.save(); ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(canvas, sx,sy,w,h, dx,dy,w,h)`, which copies the canvas onto itself in rounded device px.
   - [RT] A 100px vertical wheel step gives `drawImage(canvas, 92,330,2764,850, 92,130,2764,850)`, shifted by 200 device px.
   - [RT] A 150px horizontal step gives `drawImage(canvas, 392,130,2120,1112, 92,130,…)`, shifted by 300 device px.
3. **Repaint only the exposed strips**: new rows × new columns, overlap rows × new columns, new rows × overlap columns. The last partially visible row/column is included in the strip.
   - [RT] A 150px horizontal step repainted a 726-device-px strip with only 12 `fillText` calls.
4. Frozen bands are blitted along their free axis: the frozen-row band slides horizontally, the frozen-column band vertically.
5. **Headers are never blitted.** The affected header strip, the corner and the freeze bar are repainted.
6. A `"render"` event lets DOM overlays resync.

### 3.7 Cell backgrounds [CODE ritzmain:152895 `TRh`; RT]
- **Rectangle coalescing:** cells with the same background are merged greedily into rectangles, growing right and then down. One `fillRect` usually covers the whole default-white area [RT].
- Coloured rectangles are **extended up and left by one gridline width**, because gridlines live in the last pixel of the previous row/column (§3.8). [RT] A fill on N25005:O25006 produced `fillRect(228,214,406,86)` around a 101×21 CSS cell pitch, i.e. extended by 2 device px.
- **Gridlines are still drawn over filled cells** (semi-transparent on top) [RT]. The segments inside the filled block were emitted and are visible in the screenshot.
- Hatch overlays mark special ranges, for example the protected-range pattern image `…/protected_range_background_5.png`. During a sheet switch an animated skeleton shimmer is drawn [CODE].

### 3.8 Gridlines and borders [RT][CODE ritzmain:153150 `gSh`, 153057 `YRh.Aa`]
- **Default gridline:** `#1F1F1F` at alpha 34/255, giving `rgba(31,31,31,0.133)`. The stroke is **one CSS px** (`lineWidth 2` at DPR 2) [RT]. Theme constants are at ritzmain:142384 [CODE]; dark and legacy presets exist.
- All segments of one style are built into **one `Path2D`** and drawn with one `stroke(path)` per distinct style [RT][CODE].
- **Per-cell segments.** Row (horizontal) lines are one long segment per row boundary. Column (vertical) lines are **broken at every horizontal gridline**, with 2-device-px gaps [RT]:
  ```
  vertical x=2211: (2211,118)→(2211,158), (2211,160)→(2211,200), …   horizontal y=117: (2210,117)→(2938,117)
  ```
  [CODE+INF] The line is semi-transparent, so overlapping strokes at junctions would darken them. Each junction pixel is painted exactly once. Opaque explicit borders are merged through junctions instead.
- **Pixel alignment.** A gridline occupies the **last device pixel(s) before the boundary** (inside the row above / column to the left). The centre is offset by +0.5 device px when the device stroke width is odd [CODE ritzmain:142155 `pyh`; RT]:

| DPR × zoom | stroke width (device px) | centre example |
|---|---|---|
| 1 | 1 | 45.5 |
| 1.25 | 1 | 57.5 |
| 1.5 | 2 | 68 |
| 2 | 2 | 91 |
| 3 | 3 | 136.5 |

- **Suppression** [CODE; RT]:
  - inside merged cells;
  - **under overflowing text**: [RT] B1's long text spilled over C1:F1, and the vertical segments at the B|C, C|D, D|E and E|F boundaries were missing for row 1 only;
  - when the sheet hides gridlines;
  - explicit borders on rotated-text cells are drawn slanted instead.
- **Explicit borders** [CODE]:
  - Styles: `1 DOTTED → setLineDash([1,1])`, `2 DASHED → [2,2]`, `3 SOLID`, `4 DOUBLE` (two 1px lines).
  - Widths 1, 2 and 3 px.
  - Conflicts between adjacent cells: **the wider border wins, then the higher style enum, then the darker colour** (luminance `2126R+7152G+722B`) [CODE ritzmain:143661 `BCh`].

### 3.9 Text rendering
**Fonts and sizes**
- **pt → px:** `px = pt × (offsetHeight of a 1in span / 72)`, measured at startup, with a fallback of 96/72. So 10pt → 13.333px [CODE core:163436; RT].
- Default cell font: Arial 10pt (`400 13.3333px "Arial"`); bold header row `700 …` [RT].
- Header labels use 8pt (10.6667px) [RT].
- **Why headers are Arial even though the header style says "Google Sans"** (resolved) [CODE][RT]:
  - The header style chain sets Roboto, then the GM3 layer overrides it with **"Google Sans"** 8pt [CODE ritzmain:142487, 142593].
  - At layout time every font family goes through the Docs web-font resolver (`egc.qa`, core:69524). It accepts a family only if it is on the **safe list** or **registered as a loaded Docs web font**.
    - Safe list: `Arial;Comic Sans MS;Courier New;Georgia;Impact;Times New Roman;Trebuchet MS;Verdana`, core:55953.
    - Otherwise it falls back to the default **Arial** (core:67370). `document.fonts` is never consulted.
  - [RT] The page loads Roboto and Google Sans for its own UI chrome. The Docs registry (`docs-`-prefixed faces from `/font/getmetadata`) holds Roboto, Lora, Montserrat, Lexend, … but **no Google Sans**. So header labels resolve to Arial.
  - The same resolver governs cell fonts: a cell font becomes usable only once its `docs-<Family>` face is registered and loaded.

**Horizontal layout** [CODE ritzmain:81081; RT verified numerically]
- Cell padding is **top 2, right 3, bottom 2, left 3** CSS px. The bottom and right edges also lose 1px to the gridline.
- `textAlign` is **never** set. The engine computes x itself:
  ```
  available = colWidth − borders − padL − padR − icons
  left: x = colLeft + 3      center: x += (available − textW)/2      right: x += available − textW
  ```
  Checks against the paint log [RT]:
  - "Alexandra" at x=49 (46+3);
  - row header "2" at x=19.536;
  - header "A" at 102.151;
  - right-aligned number "1" at 135.587 in column A (46…147).
- Default alignment: text left, numbers and dates right [RT]. "General" alignment is resolved before painting [CODE].

**Vertical layout** [CODE ritzmain:154046; RT]
- **Default vertical alignment = bottom** [RT]. With row 3 enlarged to about 61px, the cell text sat at the bottom while the row-header number stayed **centred**.
- Offsets:
  - top: `2 + border`;
  - middle: `floor((H − textH)/2)`;
  - bottom: `H − textH − 2`.
  - Text taller than the cell is forced to top.
- **Line height = 1.2 × font px.** The baseline is `0.96 × px` below the line top (descent 0.24 × px) [CODE].
  - [RT] Wrapped "Extracurricular" / "Activity" baselines were 39 and 55, a 16px line pitch for 13.33px text.
  - [RT] Bottom-aligned text in a 21px row sits at row top + 15.

**Overflow and clipping** [CODE ritzmain:151482 `xPh`; RT]
- Non-wrapped text **overflows into adjacent empty cells**. Left-aligned text spills right, right-aligned spills left, centred spills both ways.
- Spill **stops at the first non-empty neighbour** (or a merge, widget or image). Per-row spill counts are packed into 16-bit halves (capped at 32767).
- Text that does not fit and cannot spill gets a **clip rect**.
  - [RT] B3 "Long text clipped by the next cell" was clipped at C3 with `rect(147,66,100,20)` (CSS px, inside `scale(2,2)`).
  - [RT] D8's text spilled into empty E8 and was clipped at F8, giving a clip width of D+E.

**Batching** [CODE ritzmain:151743 `OPh`; RT]
- Text runs are queued and grouped by **direction → style (weight:size:family:colour:italic) → rotation → clip rect**.
- At flush:
  1. `save; scale(S,S)`, then for each style: set `fillStyle` and `font`, and emit all unclipped `fillText`s in one go;
  2. each clipped run is emitted inside its own `save; beginPath; rect; clip; fillText; restore`;
  3. clip rects are first "recorded" during layout. [RT] They show up as empty `save;rect;clip;restore` pairs before the text flush.
- Result: about 25 font switches for 538 `fillText` calls on first paint [RT].

**Wrapping** [CODE ritzmain:109511, 144949, 77038]
- Modes: 0 overflow, 1 legacy wrap (never breaks an all-alphanumeric word), 2/3 clip, 4 wrap with word breaking.
- Line breaking uses `Intl.v8BreakIterator`.
- Very long words are measured by **doubling prefix lengths** until they exceed the line width.
- Text is preprocessed: truncated at 50,000 chars, `\n` → soft break, `\t` → 8 spaces.

**Measurement** [RT][CODE ritzmain:6132, core:145234, 145399]
- `measureText` runs on the hidden 1×500 canvas with the **unrounded** font string `400 13.333333333333332px Arial` (unquoted). The paint string is rounded and quoted.
- The text layout measures the **whole string, then each word and each space separately, plus `"¶"`** (pilcrow, paragraph mark) [RT], even for single-line cells. The same paragraph engine is used everywhere.
- Strings are measured wrapped in LRO…PDF.
- **Cache:** a global **LRU of 50,000 entries**, keyed by font + direction, then string. Only cache misses are measured [RT: scrolling measured only the newly visible strings such as "Stacy", "Thomas", "Will"].

**Decorations and rotation** [CODE ritzmain:5571, 151762]
- Underline and strikethrough are stroked immediately (not batched), with width `max(1, round(S))` device px.
- Rotated text is grouped per angle under `rotate(-angle)`.

### 3.10 Headers [RT][CODE ritzmain:142983 `mBh`]
| State | Background | Text |
|---|---|---|
| normal | white | `#444746`, 400 weight, Arial 8pt |
| row/column of the active selection | `#D3E3FD` | `#041E49`, **bold** |
| whole row/column selected | `#0B57D0` | white |
| header gridlines | — | `#C4C7C5` |
| corner | `#F8F9FA`, border `#C0C0C0` | — |

- Header sizes: row-header width **46px**, column-header height **24px** at 100 %.
- They **do not scale linearly with zoom**: width = `min(46×zoom, 70)` and height = `min(24×zoom, 35)` [CODE ritzmain:149815; RT: 69/35 at 150 %, 23/12 at 50 %, 70px at 200 %].
- Row numbers are **vertically centred** in the row (a different rule from cell text) [RT].

### 3.11 Zoom (50–200 %) [RT][CODE core:93697, edit:152867, core:104495]
- Levels are 50/75/90/100/125/150/200; custom values are clamped to 50–200.
- Zoom **does not change the canvas backing store** (still CSS × DPR). It multiplies the drawing scale S = DPR × zoom.
- Logical coordinates and font px are unchanged [RT: at 150 %, "Student Name" was still drawn at (49,46) with 13.3333px, under `scale(3,3)`].
- Scroll spacers, DOM overlays and hit-testing are multiplied by zoom [RT: spacer 2150 → 3225px at 150 %].
- A zoom change re-snaps the scroll position and fully repaints.

### 3.12 Other painted content (brief) [CODE]
- **Images in cells:** fit, stretch, original or custom size, drawn with `drawImage` under a clip.
- **Checkboxes:** vector paths in a 16×16 rounded box.
- **Smart and dropdown chips:** rounded-rect paths plus icons.
- **Sparklines:** line, bar, column, winloss.
- **Note triangles.**
- **Data-validation and filter arrows.**
- No conditional-format data-bar painter was found in this build.

---

## 4. Virtualization

Google Sheets virtualizes at three levels:
- **painting** (only visible cells, plus the blit);
- **DOM** (overlays bucketed by row blocks);
- **data** (rows streamed from the server).

It does **not** create DOM per cell.

### 4.1 Scroll model: fractional cell index, not pixels [CODE core:144366 `E0c`, 102951; RT]
- The scroll position is stored as **`(colIndex + fraction, rowIndex + fraction)`** (`DCc.xa`).
- A pixel delta is applied by converting the current position to a pixel offset, adding the delta, snapping to the device-pixel grid, and binary-searching back to an index plus fraction.
- **Wheel scrolling is not snapped to rows** [RT: scrollTop 300 shows the first scrollable row 6px above the clip, since 300 = 14×21 + 6].
- **Keyboard scrolling and drag auto-scroll are aligned** [RT; CODE core:104639 `k3c`]:
  - scrolling down aligns so the target row's *bottom* meets the viewport bottom, which can leave a partial row at the top;
  - scrolling up snaps the target to be the first whole row.

### 4.2 Native scrollbars with spacer divs [RT][CODE core:103021, 103044]
- `.native-scrollbar-y`/`-x` are real `overflow: scroll` divs. They contain one **spacer child** sized to the scrollable content:
  ```
  spacerHeight = (Σ all row heights − Σ frozen row heights + footerReserve) × zoom
  spacerWidth  = (Σ column widths(+1 px each) − frozen) × zoom
  ```
  [RT] Measured:
  - view-only sample: `2150px` = 37 + 100×21 − 37 (frozen) + 50;
  - blank sheet (1000 rows): `21050px`;
  - 30k-row sheet: `630050px` = 30000×21 + 50;
  - width `2626px` = 26 × 101 (default 100px columns plus a 1px gridline).
- **Footer reserve:** 50px for the "Add 1000 more rows" widget. Other sheet types use 160 or 60 [CODE core:144508].
- **Vertical spacer cap: 16,777,215px** (2²⁴−1). Beyond it the spacer stays at the cap and scrollTop is mapped by ratio [CODE core:103061]. At 21px rows that is about 799k rows. There is no horizontal cap.
  - **[RT] Confirmed.** All 30,000 rows were resized to 2,000px, giving 60M px of content. The spacer stopped at `16777215px` (`scrollHeight` 16,777,214).
  - The position mapped linearly: 25 % of the track showed row ~7,504, 50 % row ~15,003, 99.9 % row ~29,970.
  - A 4,000px wheel step moved `scrollTop` by only 1,119px (= 4,000 × 16.7M/60M) but still advanced exactly 2 rows of 2,000px. Wheel deltas stay in logical px.
  - The "Resize rows" dialog rejects values outside the range with *"Size must be between 2 and 2000 pixels."*
- With flag `ferbs` (on), scrollTop maps to position as **scrollTop / maxScrollTop × logical range** [CODE core:102975].
- Scrollbar `scroll` events are converted into grid positions. Browser-initiated scrolling of the inner containers (focus, `scrollIntoView`) is caught and reset to 0, then converted into a grid scroll [CODE core:104620].
- While the thumb is being dragged, spacer resizes are deferred until `"waffle_scroll_end"` (mouseup) [CODE core:103104].

### 4.3 Wheel, trackpad and touch [CODE core:103428, 115701, 121144; RT]
- The `wheel` listener is **passive**. Deltas are normalised: `deltaMode` LINE ×15, PAGE ×450, PIXEL ×1.
- Shift+wheel swaps axes only on Chromium > 54 outside macOS.
- Deltas within a frame are summed and applied once per rAF.
- **The wheel delta is in logical px, not divided by zoom** [RT]: a 100px wheel step moved scrollTop by 100 at 100 % zoom but by **200** at 200 %, with a 400-device-px blit. Scrollbar drags *are* divided by zoom [CODE].
- Touch drags become synthetic wheel events. Flings use exponential decay `−5707.62·e^(−3.7t) − 172t`, are ignored below 50 px/s and capped at 8000 px/s [CODE].
- **Touch, verified** [RT] in a touch-emulated window (`maxTouchPoints 5`, `pointer: coarse`) with real touch events dispatched through CDP:
  - **On touch devices a "Get the Sheets app" promotion covers the bottom third of the page**: *"Create, edit and collaborate on the go with the Google Sheets app"*, with *No, I'm not interested* / *Get the Sheets app*. Touches there never reach the grid; it must be dismissed first.
  - **Drags track the finger 1:1.** A 100px drag moved `scrollTop` by exactly 100, painted through the normal blit pipeline (10 self-`drawImage` blits plus strip paints).
  - **No coasting below 50 px/s** (a 14 px/s drag stopped dead).
  - **Fling coast vs. the code's model** `v(τ) = 21118·e^(−3.7τ) − 172` px/s:

    | Release speed (my estimate) | Measured coast | Model coast |
    |---|---|---|
    | 240 px/s | 31px / 218 ms | 24px / 235 ms |
    | 940 px/s | 216px / 535 ms | 168px / 505 ms |
    | 1,740 px/s | 441px / 667 ms | 359px / 651 ms |
    | 3,400 px/s | 992px / 865 ms | 777px / 820 ms |

    - Durations match within ~5%.
    - Distances are higher only because Sheets estimates the release speed from its last few touch samples (faster than my whole-drag average). Back-solving the speed from each measured duration, the distances agree with the model within 5–9%.
  - The 8,000 px/s cap could not be reached: scripted touch input topped out at about 4,000 px/s.

### 4.4 Visible range [CODE core:144226; RT]
- The visible range is `[floor(firstVisible), ceil(lastVisible))`, **with no overscan**. Exactly the intersecting rows and columns are painted, including partial ones [RT: paint logs only contain visible cells, about 160–270 `fillText` per full repaint].
- The first strip starts above the clip by the fractional part of the first row.

### 4.5 Row/column size model [CODE ritzmain:126902, 148034–148150, 148642, 148836, 152399; RT]
- **Defaults: rows 21px, columns 100px** (per-sheet defaults can differ; the sample sheet's default column was 120) [CODE; RT bootstrap `{"11":21}`/`{"12":120}`].
- **Columns are drawn at width + 1px** (the gridline is added). **Rows are drawn at their height** (the gridline is inside) [CODE `hLh.bic`/`XQh`; RT: 101 and 121 pitches; 21 row pitch].
- Sizes are clamped to **[2, 2000] logical px** and rounded to whole device px.
- **Cumulative offsets** come from a **lazily extended prefix-sum array** plus **binary search** (`"cumulativeDepths[maxIndex]"`, ritzmain:148150):
  - index → px is `Nr(i)`; px → index is `o8(px)`;
  - the array is extended on demand;
  - a size change truncates it or applies a delta to the computed part.
- **Hidden rows/columns are removed from the "view index" space** rather than given size 0 [CODE ritzmain:145850, INF].
- **Auto row heights** (wrapped text, chips) are measured lazily for visible rows before painting and hit-testing, plus a **background layout** pass in ≤50ms slices that yields to pending input (`isInputPending`). When heights change, the scrollbars are resized [CODE core:143905, ritzmain:151954].

### 4.6 Data virtualization: streaming rows from the server
**Bootstrap (HTML)** [RT]
- The edit page inlines `bootstrapData = {changes:{firstchunk, topsnapshot, …}}`:
  - `topsnapshot` holds sheet metadata (name, 101 rows × 22 cols, default row height 21, default column width 120, frozen rows, …);
  - `firstchunk` holds cell data for a grid range, e.g. `["0",0,31,0,22]` (sheet "0", rows 0–31, cols 0–22, half-open).
- Values are stored **column-major and run-length-encoded**: `{"4":[["Student Name","Alexandra",…],0],"5":31}` inside blocks tagged `"16":[500,…]`. [INF] 500 is a block size.
- 30k-row sheet: `initialCellCount: 780000`, `firstchunklength: 18824`. Only the first chunk of rows is inlined; the model's initial highwater is 100 rows [CODE ritzmain:160961].

**`POST /spreadsheets/d/<id>/streamrows`** [RT][CODE ritzmain:160513–160620]
- Request body: `snapshotAt=<rev>&chunks=["0"]&firstChunkHighWatermark=100&cutoffBytesReturned=5242880&cutoffRowsReturned=-1&rowsPerBatch=1000&snapshotType=channel|decomposed&snapshotRevisionHmac=…&preCalculateModel=false`.
- It is an `XMLHttpRequest` read progressively via `onreadystatechange`.
- [RT] For the 30k-row sheet, **one** request streamed all rows: 11–27 network data chunks, 1.28 MB decoded (230–290 KB on the wire), about 1.0–1.2 s, starting about 1.2 s after navigation.
- Rows are appended in 1000-row batches, raising a **row highwater mark** (loaded rows are always a prefix `[0, highwater)`).
- Retries back off from 5s ×1.5 up to 30s.

**View-side loader** [CODE core:92492–92615]
- On every scroll, `MOc` checks whether the first visible row is within **100 rows** of an unloaded gap.
- It then requests `REQUEST_CHUNK` ranges over an internal message channel (`hf`):
  - the first window is 100/200 rows, later windows 10,000 rows;
  - an unloaded viewport is loaded centred on it;
  - a request is widened up to 100,000 rows if the model already has them.
- Replies (`CHUNK_RESPONSE`) mark rows loaded and fire `"newData"`. Background top-ups run every 30s.
- Keyboard moves wait asynchronously for chunks [CODE core:92531].
- **[RT] Confirmed with CDP logpoints** on the request function (`VOc`) and the apply function (`DCc.load`) during a reload of the 30,000-row sheet:

  | When | `REQUEST_CHUNK` rows | Result |
  |---|---|---|
  | boot | sheet shape (30,000 × 26) applied first | — |
  | +1.45s | **0–100** | row metadata applied immediately |
  | +1.93s | **100–10,100** | applied ~1.1s later, while rows were still streaming |
  | jump to row 20,000 | **15,005–30,000** (centred on the target, widened to the end) | answered in ~4ms, since the model already held the streamed rows |
  | jump to row 29,000 | no request | already loaded |

  This view↔model bus is **in-process**. The only Web Worker is the calc worker, which receives loaded rows in ~1,000-row steps via `postMessage([5,{ranges…}])` [RT].
- Editing an unloaded cell shows *"These cells are currently being loaded…"*.

**Unloaded cells** [RT]
- Jumping to row 25,001 right after load painted the cells as **light grey placeholders `rgba(250,249,249,1)` = `#FAF9F9`** (the theme's `unloadedCellBackgroundColor`), with gridlines and correct row numbers but no text.
- About 1s later they were repainted with real data.
- No "Loading…" text is painted in the grid.

### 4.7 DOM overlay virtualization [RT][CODE core:99533, 99681, 144637]
- Selection and border overlays live in "uberlay" containers per quadrant: `#fixed_left`, `#fixed_right`, `#scrollable_left_N`, `#scrollable_right_N`.
- Scrollable rows are bucketed in blocks of `clamp(ceil(rows/20), 50, 500)` rows. On scroll only each bucket container's `style.top` changes. Overlay positions inside a bucket are static.
  - [RT] `#scrollable_left_0` sat at `top:-41px` (the frozen 37px row + 4px freeze bar).
- Selections are **split into one piece per frozen quadrant**, and borders are suppressed at the freeze seam [RT: column C selection = two `.selection` divs, 37px and 2100px tall].
- During a mouse drag, a single "above" div replaces the pieces [CODE core:98890].

### 4.8 Size limits [CODE]
- Columns: 18,278 (ZZZ).
- Cells: 10M code default via flag `fmtcx`; that flag is **20,000,000** at runtime [RT flag JSON], so the effective limit is 20M.
- Sheets: 10,000.

---

## 5. Column and row resizing

All of this is **edit mode only**. In view-only mode no resizer appears, and dragging on a header selects columns instead [RT: A:B; CODE core:115081 read-only check].

### 5.1 Hover and hit zone [RT][CODE core:115174 `ngd`]
- Tested on the column B|C boundary at x=248 CSS:
  - the `.resizer-vertical-container` (11×16, 3px handle, two thirds of header height, vertically centred) appears from −4px to +4px;
  - the cursor is `col-resize` from **−3px to +4px**;
  - beyond ±6px nothing appears.
- Code rule: a hit is ≤5 client px from the header cell's far edge, or <5px from its near edge (which then means the previous boundary). The tolerance is **not scaled by zoom**. It is disabled on the first index, at the first unfrozen index after a freeze, and on hidden indices.
- When two boundaries are within tolerance (e.g. a 2px-wide column), the near-edge rule picks the previous boundary [RT: double-click on a 2px column B's edge autofit column A].
- Row resize behaves the same way. Its handle is a horizontal bar one third of the row-header width (15.33px), centred, with the same −3…+4px zone [RT].

### 5.2 Drag lifecycle [RT][CODE core:115194–115233]
| Phase | What happens |
|---|---|
| mousedown | `.resizer` gets `active`. A **5px-wide, full-grid-height `.resizer-handle-bar`** (`#DDE3EA`) appears at the boundary. Hover detection is frozen. |
| mousemove | Only the DOM handle and bar follow the pointer (`style.left`), clamped to `[columnLeft+2, gridRight−11]`. **No canvas repaint and no model change** [RT: zero paint calls during 6 drag steps]. |
| mouseup | `newSize = max(2, currentSize + Δpointer / zoom)`. A command (`k5c`, id 21: sheet, dimension, ranges, px size) is dispatched. The model applies it, the scroll spacer is resized, and the canvas **fully repaints** [RT: spacer 2626 → 2709px, 275 fillText]. |

- **Minimum size 2px** [RT: dragging far left committed a 2px column; spacer 2709 → 2528. The label "B" disappeared and B1's overflow text was no longer drawn][CODE core:115225]. Maximum is 2000 (model clamp).
- [RT] An 82px drag grew the total width by 83px. [INF] The start size used is the rendered column pitch (which includes the 1px gridline). Row drags matched exactly (52px → 52px).
- **Multiple columns:** if the dragged boundary belongs to a whole-column selection, every selected column range gets the new size. With select-all, every column [CODE core:115239].
- **Undo:** each resize is a separate undoable command [RT: three Cmd+Z presses restored 2528 → 2709 → 2626]. History text: "Resized column B to N pixels" [CODE edit:109389].
- **No size tooltip** was observed during the drag [RT].

### 5.3 Double-click autofit [RT][CODE core:115232, 106895, edit:109421]
- Double-clicking a **column** boundary waits until all the sheet's rows are loaded (a busy indicator appears after 1s). It then measures every non-hidden cell's laid-out text width plus padding and icon extras, and applies the maximum (`k5c` with size null → client model measures).
  - [RT] Column B autofit to its longest text grew it by 332px.
  - [RT] Column A shrank 100 → 75px for "2026-01-05".
  - Only loaded and visible rows are measured, client-side, with a 100k-entry width cache.
- Double-clicking a **row** boundary clears the explicit height, so the row returns to auto-height. It does not measure.

---

## 6. Keyboard input and navigation

### 6.1 Where keystrokes go [RT][CODE core:97136, 142608]
- Focus normally sits on **`#waffle-rich-text-editor.cell-input`**:
  - a `contenteditable` (`role=textbox`, `spellcheck=false`, `tabindex=0`);
  - inside a `.input-box` that the stylesheet positions at **`position:absolute; top:-10000px`** [RT CSS rule], so the inner input is at y = −9998;
  - in view-only mode it is `-webkit-user-modify: read-only`.
- **Typing a printable key starts editing in that same element**: the `.input-box` gets inline styles that place it over the cell [RT]:
  ```
  font-family: Arial; color; background-color; padding: 1px 2px; font-size: 13px;
  min-width: 94px (derived from the 100px cell width); max-width: 1374px / max-height: 570px (space to grid edge);
  left: 45px; top: 186px   (cell origin − 1px)
  ```
  The CSS class gives it a 2px border (`#0B57D0` in GM3) and `z-index:15`. On commit the inline style is cleared, so it goes back to −10000 [RT][CODE core:140053, 140103].
- Because a real focused contenteditable always exists, **IME, dead keys, copy/cut/paste events and screen readers work natively** [CODE core:96893–96962, IME via composition events and keyCode 229].
- **Every listener is a Closure `goog.events` proxy** [RT REA listener inspection]. Real handlers were resolved from Closure's listener map and `[[FunctionLocation]]`:
  - keydown core:96931 (IME), core:35131/35139 (goog KeyHandler);
  - re-dispatch of all raw events core:97192;
  - paste core:97071;
  - document-level shortcut keydown core:112972 / keyup core:112904.

### 6.2 Two dispatch paths [CODE]
1. **Grid key controller `oed`** (core:113134). A hard-coded `switch(keyCode)` handles arrows, Tab, PageUp/PageDown, Enter, Delete/Backspace, Esc, F2, Space and printable characters (start editing).
   - Navigation modifier: `ctrlKey || (metaKey && isMac)`. **On a Mac both Ctrl and Cmd act as the jump modifier for arrows** [RT].
2. **Document shortcut registry** (`goog.ui.KeyboardShortcutHandler`, core:112796). Key strings use shift=1, ctrl=2, alt=4, meta=8; multi-key sequences reset after 1500ms.
   - Actions are declared declaratively, e.g. Home/End/Ctrl+Home/Ctrl+End at core:76377–76380.
   - **On Mac, "Ctrl" in a shortcut becomes Cmd** unless the action forces Ctrl [CODE core:51063]. That is why Ctrl+Home does nothing on Mac while Cmd+Home works [RT].
   - Keys that a focused contenteditable would normally consume (Home, End, Cmd+A, Shift+Space, …) are listed in the cell input's `docs-unhandledkeys` attribute **only while not editing**. While editing they move the text caret [CODE core:97382; RT attribute].
- The editor key handler runs first. In "enter mode" (typing started with a character) an arrow key **commits the edit and then navigates**. In F2/caret mode it moves the caret [CODE core:112680].
- **Key-repeat coalescing:** repeated keydowns within one animation frame are batched into a single multi-step move [CODE core:113068–113090].

### 6.3 Navigation semantics (tested on macOS UA; data in A1:F31, 101×22 sheet, row 1 frozen)
| Key | Behaviour | Evidence |
|---|---|---|
| ←↑→↓ | Move one visible cell; skip hidden rows/columns and merge interiors. At the sheet edge the selection collapses and "No more cells." is announced. Only the header canvas regions repaint. | [RT][CODE core:113250] |
| Cmd/Ctrl+Arrow | From a non-empty cell with a non-empty neighbour: go to the end of the run. Otherwise go to the next non-empty cell, or the **sheet edge** if there is none. Skips hidden/filtered rows; also stops at table edges [INF]. | [RT: C54→C101 (edge), C101→C31 (last data), C31→F31→V31][CODE ritzmain:164992, 112866] |
| Shift+Arrow | Moves the edge **opposite the anchor**. Shrinks toward the anchor but never crosses it. The active cell does not move. | [RT C6→C6:C7→C6:D7][CODE core:103353, 113452] |
| Cmd+Shift+Arrow | Extends the moving edge to the data or sheet edge | [RT G15→G15:G101] |
| Home / End | First **unfrozen** column / **last grid column** (not last data column), same row | [RT A101 / V101][CODE edit:204725] |
| Cmd+Home / Cmd+End | First unfrozen visible cell (**A2** when row 1 is frozen) / last grid cell (V101) | [RT] |
| PageDown / PageUp | Scrolls one viewport. The new top is the last partially visible row. The active cell keeps its offset in the viewport. With 21px rows and a 556px pane: **26 rows**, scrollTop ±546. | [RT A2→A28→A54→A77; A77→A51][CODE core:113404, 113432] |
| Alt+PageDown / Alt+PageUp | Page horizontally by the visible column count | [RT B51→L51 (10 columns)] |
| Shift+PageDown | Extends the selection by a page | [RT A51:A77] |
| Tab / Shift+Tab | Move right/left. **Inside a multi-cell selection: cycle row-major with wrap-around**, keeping the selection. Remembers the Tab-start column. | [RT B3→C3→B4→C4→B3][CODE core:113333, 113523] |
| Enter / Shift+Enter | Inside a selection: **cycle column-major** (B3→B4→C3→C4). After editing: commit, move down, and **return to the column where a Tab sequence started**. On a single cell when not editing: start editing (does nothing in view-only). | [RT][CODE core:113389] |
| Esc | Close popups/autofill and **hide the copy border** (the clip stays pasteable [INF]). Selection unchanged. | [RT][CODE core:113174] |
| F2 | Edit in caret mode | [CODE] |
| Delete / Backspace | Clear the selection's contents | [CODE] |
| Space | Toggle tick boxes if selected; otherwise starts typing | [CODE] |
| Ctrl+Backspace | Scroll to (centre) the active cell | [CODE] |
| Ctrl+D / Ctrl+R / Ctrl+Enter | Fill down / fill right / fill range | [CODE core:76368] |

**Scroll-into-view** happens only for keyboard moves, not clicks [CODE core:104105].

### 6.4 Windows / Linux vs Mac (confirmed) [RT][CODE]
- Sheets decides the platform **once at script load, from substrings of `navigator.userAgent`**: "Macintosh", "Windows", "Linux", "CrOS". `navigator.platform` is not read, and the client-hints path is disabled in this build [CODE core:2063, 39725].
- I loaded the sheet in windows whose user agent (plus `navigator.platform` and client hints, for completeness) was overridden to **Windows** and to **Linux** before the page loaded, then ran the same tests as on the real Mac UA:

| Behaviour | Windows | Linux | Mac |
|---|---|---|---|
| Ctrl+Home / Ctrl+End | **A1 / last grid cell (Z30000)** | same as Windows | nothing |
| Cmd(Meta)+Home | nothing | nothing | A1 |
| Ctrl+↓ (jump) | jumps | jumps | jumps (Ctrl and Cmd both count on Mac) |
| Meta+↓ | **plain one-cell move** | plain move | jumps |
| Select all | **Ctrl+A** (Meta+A does nothing) | Ctrl+A | **Cmd+A** (Ctrl+A does nothing) |
| Ctrl+click | **adds a range** | adds a range | treated as **right-click**, nothing added |
| Meta+click | adds a range | adds a range | adds a range |
| Fill handle, series modifier | **Ctrl**+drag → 7, 8, 9; Alt+drag → copy | **Ctrl**+drag → 7…12; Alt+drag → copy (real Linux) | **Alt/Option**+drag → series; Ctrl+drag doesn't start a fill |
| Shift+wheel | **scrolls horizontally** | scrolls horizontally | scrolls vertically (macOS sends horizontal deltas itself) |
| Copy, `text/plain` row separator | **`\r\n`** | `\n` | `\n` |

- **Real Linux, verified** [RT]: Chromium 131 on **real Linux arm64** (Ubuntu 24.04 in Docker, user agent `X11; Linux aarch64`).
  - It produced **identical results to the emulated Linux run** on every row above, including Ctrl+drag fill = series (7…12) and Alt+drag = copy.
  - "Arial" is rendered with **Liberation Sans** (via fontconfig), which is metric-compatible: "Student Name" at 13.33px measures 85.201px vs 85.213px with real Arial on macOS. Text layout, overflow and autofit therefore match across platforms within 0.01px.
  - The native scrollbar is 16px on both.
- **Real Windows: not yet run.** A self-contained probe (`windows-probe.zip`: run `run.ps1`, needs Node 22+ and Chrome) is in the project folder.

---

## 7. Selection

### 7.1 Model [CODE core:83300 `DCc`, 77100 `py`]
- A range is `(top, left, bottomExclusive, rightExclusive, wholeRows, wholeCols)`.
- State:
  - active cell **point**;
  - active cell **range** (expanded to its merge);
  - **current range**;
  - list of **earlier ranges** (multi-selection);
  - **anchor**;
  - fractional scroll position.
- Events: active-cell change (`J`, with reason `keyboard`/`click`), ranges change (`D`), scroll (`I`).
- Ranges touching merged cells are grown to whole merges.
- **Name box:** `C6`, `C6:D7`, `C:E`, `5:7`, or a named range when it matches exactly. It shows **only the last range** of a multi-selection [RT].

### 7.2 Mouse [RT][CODE core:114857 `eqd`, 115388 `ive`, 115033 `mgd`, 83622 `hDc`]
| Gesture | Result |
|---|---|
| click | active cell + selection = that cell |
| drag | bounding box of anchor and pointer; replaces only the newest range |
| Shift+click | extend from the anchor |
| **Cmd (Mac) / Ctrl+click** | **add** a range (separate overlay per range) [RT G:G added to C:E] |
| Cmd+Shift+click | extend only the newest range [RT D5 → D5:E7, B3 kept] |
| **Cmd+click inside an existing range** | on mouseup the range is **split into pieces excluding that cell** [RT B7:D9 + Cmd+click C8 → B7:D7, B8, D8, B9:D9]. Cmd+clicking it again re-adds it and **merges aligned neighbours** [RT → B8:D8 row]. |
| column/row header click | whole column/row. The active cell becomes the top visible cell of that line [RT C:C, 5:5] |
| header Shift+click / drag | extends column/row ranges [RT C:E, 5:7, A:B] |
| corner click | select all [RT `1:101`] |
| right-click inside the selection | keeps the selection [CODE] |
| double-click | edit in caret mode [CODE] |

**Hit-testing** [CODE core:144417 `uQd`, ritzmain:148118 `o8`]:
- Client px → subtract headers, frozen size and freeze bar → add the scroll offset → divide by zoom → binary search in the prefix sums.
- Header zones yield index −1 (row header x = −1, column header y = −1, corner both).

### 7.3 Auto-scroll while drag-selecting [RT][CODE core:114517, 114834]
- A **25ms timer**. Speed per tick is `0.03 × px beyond the edge` rows vertically and `0.01 × px` columns horizontally. Below one cell per tick it accumulates ticks.
- [RT measured, headless, 100ms sampling]:
  - pointer 7px below the grid → about 1 row per 100–150ms;
  - 87px below → 6–8 rows per 100ms;
  - 72px right → about 1–2 columns per 100ms.
  - Scroll steps were row-aligned to keep the newest row fully visible at the bottom.
  - [INF] Measured rates are lower than the formula predicts, probably because of tick and paint cost in headless.
- Header drags auto-scroll only along their axis.
- Dragging from scrollable rows into frozen rows first scrolls to the top, then extends into the frozen part [CODE].

### 7.4 Select-row / column / all: 3-state cycles [RT][CODE edit:38770]
| Key | 1st press | 2nd press | 3rd press |
|---|---|---|---|
| **Cmd/Ctrl+A** | current **data region** (A1:F31; it grows to include an adjacent active cell, e.g. A1:G31 from G15) | whole sheet (`1:101`) | back to the original selection |
| **Shift+Space** | row span within the data region (A3:F3) | whole row (3:3) | original |
| **Ctrl+Space** (Ctrl even on Mac) | column span within the data region (B1:B31) | whole column (B:B) | original |

### 7.5 Rendering of the selection [RT][CODE core:103111–103322, 94579]
- **Single cell:** only the 2px active-cell border (4 divs). No tint.
- **Range:** a tint div (`rgb(14,101,235)` @ 10 %) plus a 1px border (4 divs) plus the active-cell border.
- **Multi-range:** one tint + border set per range.
- Border geometry, for thickness `e` and offset `f`: N/W at (left−⌈e/2⌉−f, top−⌈e/2⌉−f); widths `w + e/2 + 2f`.
  - [RT] For a 2px border on a 121×37 cell: N at top −1, left −1, width 122; S at top 35; E at left 119, height 38.
- Canvas: only the **header highlight** changes (`#D3E3FD` + bold), pushed to the renderer via ritzmain:166045.

---

## 8. Drag operations: move, freeze, fill handle

### 8.0 Shared drag engine [CODE core:95337]
- All of these use one dragger class, a clone of `goog.fx.Dragger`:
  - the column/row resizer, row/column dragger and freeze bar;
  - the selection-border cover;
  - the fill handle.
- It captures mousemove/mouseup on the document and moves its target with inline `left`/`top`. That inline movement is the **live preview**.
- "earlycancel" fires for a non-primary button, Mac Ctrl+click, a disabled dragger, or a drag already in progress.

### 8.1 Moving a selected range by its border [RT][CODE core:103160–103235, 114689–114741]
- Hovering a selection edge shows `.selection-border-cover`: a 5px strip with 2px padding over the edge, `cursor: grab`. The S/E edges are shortened 6px to leave room for the fill handle.
- **mousedown**:
  - the cover grows by about 100px of padding to keep catching the pointer;
  - the cursor becomes `grabbing`;
  - the border turns into a 2px **`.selection-border-dragging`** ghost.
- **move**: the ghost snaps **cell by cell** by the offset between the grabbed cell and the pointer cell. It is clamped to the sheet, axis-locked for whole-row/column selections, and auto-scrolls on a 40ms timer. No canvas change.
- **mouseup**: always a **cut-paste** (command `g5c("cut-range")`, id 8). There is no Ctrl-drag copy.
  - [RT] Q1:Q3 moved H7:H9 → J7:J9. The source was cleared and the selection moved.

### 8.2 Moving whole rows/columns by their header [RT][CODE core:104164, 114637, 115359]
- Enabled only when **whole rows or columns are selected**, in edit mode.
- **hover**: `grab` cursor; a header-sized handle covers the selected headers.
- **mousedown**: a **full-height ghost** (`.rowcol-dragger-handle-bar`, the width of the selection) follows the pointer **pixel-exactly**. A **2px `.rowcol-dragger-drop-bar`** (`#777`) **snaps to the nearest column boundary** (insertion point).
- **mouseup**: move command (`e5c`, id 9). Dropping inside the original selection does nothing.
  - [RT] Column G dragged to the K|L boundary ended up as column K.
- Model constraints: no move that would split merges, and no moving table/filter header rows. A move that crosses the freeze line adjusts the frozen count [CODE edit:145918].

### 8.3 Freeze bar [RT][CODE core:102218, 114593–114634]
- A 4px `grab` handle sits at the header/frozen seam (with nothing frozen, directly under the column header).
- While dragging:
  - the handle bar (2px `#A8C7FA`) tracks the pointer **continuously**;
  - the drop bar (4px `#E3E3E3`) **snaps to the nearest row boundary** using **half-row rounding**.
- **mouseup**: command `B4c` (id 32) sets the frozen count.
  - [RT] Dragging about 55px down froze 2 rows: the spacer shrank by 42px and the vertical scrollbar's top moved from 24 to 70 (24 + 42 + 4).
- You can't freeze all visible rows/columns, part of a merge, or more than fits in the viewport [CODE].

### 8.4 Fill handle (autofill)
**Handle** [RT]
- An 8×8 blue circle (`#0B57D0`, 1px white border) centred on the selection's bottom-right corner (bbox at corner −5px) with an 8×8 crosshair `.autofill-cover`.
- In view-only mode it is hidden (`display:none`).

**Drag** [RT][CODE core:114743, 115776, 115671]
1. mousedown: a 1px dashed `#777` **`.autofill-border` preview** appears around the source.
2. move: the preview grows in **whole-cell steps**, following the cell under the pointer.
3. **Direction** = the axis with the larger overshoot in cells. Ties go vertical. It is **re-evaluated on every move, not latched**.
   - [RT] A diagonal drag first previewed 2 rows down, then switched to 3 columns right as the horizontal overshoot grew.
4. Up/left fills work. Dragging inward does nothing.
5. mouseup: fill command (`XNl`, id 14, with a signed size and a modifier flag). The **selection expands to the filled range** and the handle moves [RT A1:A2 → A1:A6].

**Modifier:** **Alt/Option on Mac, Ctrl on Windows/Linux**, read at mouseup. It **toggles copy vs series** [CODE core:115638; RT].

**Series inference runs client-side** in the J2CL model in `edit` [CODE edit:140530–140899]. Results:

| Source | Without modifier | With modifier | Evidence |
|---|---|---|---|
| single number `5` | **copy**: 5,5,5,5 | series +1: 5,6,7,8 | [RT] |
| numbers `1,2` | **linear series**: 3,4,5,6 (least-squares trend line over the source) | copy | [RT][CODE edit:140436] |
| single date `2026-03-31` | +1 day: 04-01, 04-02, 04-03 | copy | [RT] |
| dates with a constant day/month/time step | continue the step; month-end aware | copy | [CODE] |
| `Mon` | `Tue, Wed, Thu` (weekday/month lists, full/short, case preserved) | copy | [RT] |
| `Jan` (dragged right) | `Feb, Mar, Apr` | copy | [RT] |
| text with a trailing number `Q1` | `Q2, Q3` (zero-padding kept) | copy | [RT] |
| `Item 1` dragged **up** | `Item 0, Item 1, Item 2` (decrements; the sign is dropped, −1 → "1") | — | [RT] |
| `[date, blank]` pattern | `date+1, blank, date+2` (cyclic pattern with series) | — | [RT] |
| formulas | copied with relative references shifted | — | [CODE] |
| anything else | repeated cyclically | — | [CODE] |

Hidden or filtered destination rows are skipped without consuming a sequence step [CODE].

**Double-click the fill handle** [RT][CODE edit:141134]
- Fills **down** to the end of the **left neighbour column's data** (the right neighbour if the left is empty).
- It stops at the first blank neighbour cell, **or before existing data in the fill column**.
- [RT] H7 "Q1" with G7:G13 filled → H8 "Q2", H9 "Q3", stopping before the data already in H10. With data directly below, nothing was filled.

---

## 9. Copy, cut and paste

### 9.1 Copy [RT][CODE edit:160958, 161818, 215209–216430]
- **Trigger:** native `beforecopy` then `copy` events (trusted) on `#waffle-rich-text-editor`. Copy works in view-only mode too.
- The app fills `event.clipboardData` via `setData`, in this order [RT]:
  1. **`text/plain`**: TSV. `\t` between cells, `\n` between rows (`\r\n` on Windows), no trailing newline. Cells containing a tab or newline are wrapped in quotes with `""` escaping [CODE].
     ```
     Student Name	Gender	Class Level
     Alexandra	Female	4. Senior
     ```
  2. **`text/html`**:
     ```html
     <google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;overflow: hidden;padding: 2px 3px 2px 3px;vertical-align: bottom;}br {mso-data-placement:same-cell;}--></style>
     <table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1"
       style="table-layout:fixed;font-size:10pt;font-family:arial,sans,sans-serif;width:0px;border-collapse:collapse;border:none"
       data-sheets-root="1" data-sheets-baot="1">
     <colgroup><col width="120"/>…</colgroup><tbody><tr><td style="vertical-align:middle;font-weight:bold;">Student Name</td>…
     ```
     Other attributes, used when not in "baot" mode [CODE]: `data-sheets-value`, `-numberformat`, `-formula`, `-userformat`, `-note`, `-hyperlink`, `-textstyleruns`, ….
  3. **`application/x-vnd.google-spreadsheet-compact-table+json`**: compact JSON. Values and types are in `"3"`, a format table in `"4"`, run-length format references in `"5"`/`"12"`/`"13"`, and dimensions in `"15"`.
     - Example: `{"3":{"1":[2,…],"4":["Student Name",…]},"4":[{"2":20480,"15":"arial,sans,sans-serif","17":1},…],"5":[-3,0,-9,1],"15":{"1":4,"2":3}}`.
     - Only produced for **≤400 cells and ≤50 columns** [CODE edit:161247].
  4. **`application/x-vnd.google-docs-embedded-grid_range_clip+wrapped`**: JSON wrapping:
     - `cid` (source range `[["0",0,4,0,3]]`, half-open);
     - `grh` (the same HTML);
     - `csm` (per-cell MD5 checksums, base64);
     - `dct:"ritz"`.
     Used for pasting into Docs and Slides.
  5. **`application/x-vnd.google-docs-internal-clip-id`**: a UUID.
- An **in-memory "anchor-rect" clip** (`application/x-vnd.google-apps.spreadsheet-anchor-rect`) is also kept inside the app [CODE]. It enables same-client paste-special (transpose, column widths, validation, conditional formatting).
- **Limits** [CODE]:
  - over 1,000,000 cells (flag `fectsl`) gives "Table is too large to copy.";
  - a string-building overflow gives the dialog "You tried to copy more content than what fits on the clipboard…".
- **Copy indicator:** `.waffle-clipboard-border`, a **static 2px dashed `rgb(50,113,234)` border**. It is not animated (no CSS animation, no JS timer) [RT sampled over time][CODE].
  - It is split across frozen quadrants.
  - **Esc hides it** [CODE core:113193].
  - Structural edits to the source (row/column insert/delete/move) invalidate it.
- Menu-based copy/paste focuses an off-screen `textarea.trix-offscreen` and calls `document.execCommand("copy"|"paste")` [CODE edit:163490].

### 9.2 Paste [RT][CODE edit:161160, 163456–163874]
- **Trigger:** the native trusted `paste` event on the cell input.
  - [RT] It arrived with all five types; the app read **`event.clipboardData`**. The async Clipboard API was not called; it is only used behind flag `docs-eacr` [CODE].
  - The app calls `preventDefault()`.
  - [RT] A synthetic `ClipboardEvent('paste')` carrying a `DataTransfer` was also accepted. It was used to paste 30,000 rows of TSV.
- **Source preference** for a normal paste [CODE edit:163456]:
  1. embedded object JSON;
  2. **in-app anchor-rect** (a copy from the same Sheets client). This applies a model-side copy (`g5c`, id 7, or 8 for cut) with all formats, **tiling** when the destination is a whole multiple of the source;
  3. **compact-table JSON** (command 183);
  4. **HTML** (command 51). Sheets-origin is detected via `data-sheets-root`. Foreign HTML is parsed with tag→style mapping (`b`, `i`, `u`, `s`, `th`, `h1`…) and rowspan/colspan → merges;
  5. image clip;
  6. **text/plain** (command 29). A quote-aware TSV parser (quoted fields may span lines). A **single cell is entered like typed input**, so numbers, dates and formulas are recognised.
  - A clipboard containing only `text/plain` is treated as values-only.
- **After paste** [RT]:
  - the selection becomes the pasted range (N2:N4);
  - the **post-paste menu** button (`#post-paste-menu`, "Paste formatting") appears at the range's bottom-right. It offers *Paste values only / format only / as text / Convert to table / Split text to columns* [CODE core:101076].
  - It hides on the next selection change or undo.
- **Paste-special shortcuts** [CODE core:75569]: Ctrl+Shift+V values only; Ctrl+Alt+V format only; plus column widths, transposed, formulas, validation and conditional formatting via the menu.
- Pasting beyond the grid grows the sheet [RT: 30,000 rows pasted into a 1000-row sheet → 30,000 rows].

---

## 10. Merged cells, hidden rows and filters (confirmed) [RT]
Tested in the editable sheet through the real menus.

### 10.1 Merged cells
Text was typed in B26, then B26:D27 was merged with **Format → Merge cells → Merge all**.
- **Selection:** clicking or navigating to any part selects the **whole merge**. The name box shows `B26:D27`, and the 2px active border covers the merged rectangle (304×43 CSS px).
- **Canvas:** **no gridline segments are emitted inside the merge** (checked on a full repaint's `Path2D` segments). The text is drawn **once from the anchor cell**, left-aligned (x = column left + 3) and bottom-aligned across both rows.
- **Navigation** [RT][CODE core:83529, 103247, 103367]:
  - → from A26 lands on the merge; the next → jumps straight to **E26**;
  - ← returns to the merge, then A26;
  - Shift+→ from A26 gives **A26:D27** (the range grows downward to cover the merge's second row); the next Shift+→ gives A26:E27.

### 10.2 Hidden rows
Rows 30–32 were hidden with the row-header context menu. The menu offers: *Insert 3 rows above/below, Delete rows 30 - 32, Clear rows, **Hide rows 30 - 32**, Resize rows, Create a filter, Conditional formatting, Data validation*.
- The scroll spacer shrank by **exactly 63px** (3 × 21). Hidden rows contribute nothing to the offsets.
- Row-header numbers jump 29 → 33. Small **▲/▼ arrow markers** are painted on the canvas in the headers of rows 29 and 33 (the unhide affordance).
- Navigation:
  - ↓ from A29 → **A33**; ↑ from A33 → A29;
  - Shift+↓ from A29 → `A29:A33`;
  - typing B30 in the name box lands on **B33**.
- The resize handle still appears on the visible row boundary next to the hidden band.

### 10.3 Filters
- **Creating:** **Data → Create a filter** on A40:B44 (header "Name/Val", values a,b,c,a) first shows a confirm dialog: *"Heads up! Creating a filter affects all viewers of this sheet… Filter for everyone / Filter for me"*.
- **Dropdown:** the filter dropdown is a **DOM menu** (`.waffle-filterbox-container`), not canvas. It contains:
  - Sort A→Z / Z→A, Sort by colour, Filter by colour, Filter by condition;
  - **Filter by values**, a checklist of `.waffle-filter-choice-menu-item` entries with "Select all / Clear" and a "Displaying N" count;
  - Cancel / OK.
- **Effect:** unchecking "a" hid rows 41 and 44. The spacer shrank by 42px and the header numbers skip 41 and 44.
- **Painted styling:**
  - the header row is bold;
  - the filtered column shows a **solid green funnel button** and the unfiltered column an **outline filter icon**;
  - a green border surrounds the filter range;
  - row headers are tinted **`#E7F8ED`**, with the header row **`#C4EED0`** and icon green `#188038`. These match the green palette in the code [CODE ritzmain:142983].
- **Navigation skips filtered rows:** ↓ from A40 → A42 → A43 → A45, and Cmd+↑ from A45 → A43.

### 10.4 Right-to-left sheets
- **Toggle** [CODE][RT]: sheet direction is a saved sheet property (Apps Script `setRightToLeft`).
  - The menu item is **Format ▸ Direction ▸ "Sheet right-to-left"**, next to "Cell direction LTR/RTL".
  - It is **hidden** unless bidi controls are forced on, the UI language is right-to-left, or a sheet is already RTL [CODE edit:192340].
  - [RT] Hidden in the English UI. It appeared after loading with `?hl=iw` (Hebrew UI) as *כיוון ▸ כיוון גיליון מימין לשמאל*.
- **DOM** [RT]:
  - the grid container gets `dir="rtl"`;
  - the vertical scrollbar becomes `native-scrollbar-rtl` at **`left:0`**;
  - all ~1,400 overlay layers switch from `overlay-container-ltr` to `overlay-container-rtl`;
  - the fill handle becomes `autofill-handle-rtl`, and the gutter `grid-shim-end-rtl`.
- **Canvas** [RT][CODE ritzmain:148108 `eKh`, core:93922]:
  - **No mirroring transform is applied** (only the usual `scale(2,2)`). Mirroring is done in the geometry: column offsets are flipped.
  - **Column A is rightmost** (header "A" at x≈1329 on a 1428-wide canvas, "B" at ≈1228) and the **row headers, corner and freeze bar are painted on the right** (row numbers at x≈1372).
  - Text keeps its own direction: Latin text stays left-aligned and spills into empty neighbours on its right side; numbers stay right-aligned.
- **Input** [RT][CODE core:75318]:
  - arrow keys stay **visual**: in RTL, → from C5 goes to B5 and ← goes to D5;
  - Tab moves to the next column, which is visually left (C5 → E5 path);
  - [CODE] wheel `deltaX` is negated, and pointer x is mirrored (core:144483).
- The sheet was switched back to LTR after the test.

---

## 11. Commands and undo [CODE]
Every grid mutation is a command object dispatched to the model. Undo is model-side (Cmd/Ctrl+Z; redo Ctrl+Y or Ctrl+Shift+Z). Each command carries a human-readable history string.

| Operation | Command (minified) | Id |
|---|---|---|
| Resize rows/columns (size or autofit=null) | `k5c` (`l5c` for data-source sheets) | 21 (146) |
| Move rows/columns | `e5c` | 9 |
| Freeze | `B4c` | 32 |
| Cut-paste / copy-paste (move range, in-app paste) | `g5c` | 8 / 7 |
| Autofill | `XNl` | 14 |
| Paste text / HTML / compact table | `dNl` / `cNl` / `bNl` | 29 / 51 / 183 |

[RT] Undo correctly reverted resize, autofit, freeze and fill steps one at a time.

---

## 12. Event wiring reference (minified anchors in this build)

| Concern | Function → location |
|---|---|
| Canvas create / context | `YRc` core:94160, `nRc` core:93727, `pRc` core:93737, `YRc.setSize` core:94232 |
| rAF wrapper / scroll coalescing | `CCc` core:83283, `mDc` core:83673, `pDc` core:83687 |
| Scroll → paint | `C.ipd` core:104083 → `o1c` core:104485 → `s1c` core:103597 → `tRc` (blit) core:93769 / `dSc`→`QRc` core:94264/93981 |
| Full repaint / headers | `ZRc` core:94204, `KRc` core:93919 |
| Renderer entry (ritzmain) | `Tai` ritzmain:165989 → `iUh.qa` ritzmain:154669; gridlines `gSh` 153150; text `ETh` 153989 / `OPh` 151743; ctx wrapper `eci` 167158 |
| Size model | prefix sums `aKh` ritzmain:148034, `o8` 148118; defaults ritzmain:126902; clamp `oGh` 144967 |
| Scrollbars | `G0c` core:103021/103044, `y0c.dpd` core:102951, `E0c` core:144366 |
| Wheel | `f1c`/`e1c` core:103448/103428, `C.fqd` core:115701 |
| Data loading | `LOc`/`MOc`/`OOc` core:92492–92615; `streamrows` ritzmain:160513–160620 |
| Keyboard | cell input `xB` core:97136; key controller `oed` core:113096/113134; shortcuts `Tdd` core:112796 |
| Mouse | `C.rre/Sga` core:104565/104575; controller `Ifd` core:114469; mousedown `eqd` 114857; drag `ive` 115388; autoscroll `ggd` 114834 |
| Selection model / overlays | `DCc` core:83300; `J0c`/`T0c`/`K0c` core:103111–103322; border geometry `wSc` core:94579 |
| Resize | hit test `ngd` core:115174; lifecycle `ogd` core:115194; autofit core:106895, edit:109421 |
| Drag engine | `oB` core:95337 |
| Autofill | `Qfd` core:114743, `bgd` core:115671, series engine edit:140530–140899, double-click edit:141134 |
| Clipboard | `ZLl` edit:161160, payload edit:161818, HTML edit:215209, TSV edit:216427, paste edit:163456–163874 |

---

## 13. Condensed design summary (observed patterns)
1. **One opaque canvas** (`alpha:false`), backing store = CSS × DPR, positioned on whole device pixels via fractional padding. Geometry is computed in device px with per-row/col rounding. Text is drawn in logical px under `scale(DPR×zoom)`.
2. **Paint only what is visible** (no overscan). **Scroll with a self-`drawImage` blit**, then repaint the exposed strips and the affected header. Paint once per rAF with coalesced deltas.
3. **Never repaint cells for selection.** Selection, borders, the copy border, the fill handle, resize/move/freeze previews and the editor are DOM overlays bucketed by row blocks. Selection changes repaint only headers.
4. **Batch everything:**
   - backgrounds coalesced into rectangles;
   - gridlines grouped by style into one `Path2D` each, with semi-transparent default lines split at junctions so no pixel is drawn twice;
   - text queued and flushed grouped by style and clip, with a 50k-entry `measureText` LRU and manual alignment math.
5. **Scroll state is a fractional cell index.** Pixel ↔ index goes through lazily built prefix sums plus binary search. Native scrollbars carry spacer divs (capped at 2²⁴−1 px with ratio mapping).
6. **Data streams in rows** (`streamrows`, 1000-row batches, 5 MB cutoff) behind the first 100 inlined rows. Unloaded rows paint as `#FAF9F9` placeholders.
7. **Keyboard focus lives in a hidden contenteditable** that doubles as the cell editor, so IME, clipboard and accessibility work natively.
8. **All drags preview in DOM and commit once on mouseup** as undoable commands.

---

## 14. Not verified / open questions

**Resolved in the follow-up pass** (2026-10-21):
| Item | Where |
|---|---|
| scrollbar cap and ratio mapping | §4.2 |
| `REQUEST_CHUNK` windows, which turned out to be an in-process bus (`hf` is not a worker) | §4.6 |
| merged cells, hidden rows, filters | §10.1–10.3 |
| right-to-left sheets | §10.4 |
| Windows/Linux key mappings, Ctrl modifiers, shift+wheel, clipboard line endings | §6.4 |
| header font (Arial via the Docs font resolver) | §3.9 |

**Still open:**
- **Autofit "extras":** the exact padding/icon terms added to the measured width (`u9i`, edit:46108) were not individually measured.
- **Ctrl+Arrow stop set:** whether the extra stop boundaries are named tables. Not tested with tables.
- **Data-block size:** the `"16":[500,…]` grouping in the bootstrap chunk is inferred to be a 500-row block, not confirmed.
- **Measured vs. formula speeds:** auto-scroll speeds were measured in headless Chrome. They are lower than the code's 0.03×distance rows per 25ms tick would predict.
- **Touch:** verified in §4.3, except the 8,000 px/s fling cap, which was unreachable with scripted touch.
- **Real Linux:** verified in §6.4.
- **Real Windows:** pending (run `windows-probe.zip` on a Windows PC). The emulated-Windows results in §6.4 already exercise Sheets' Windows code paths, because the user agent is all Sheets reads [CODE core:2063].
- **Not tested:** right-to-left *cell* text direction; real tablets.

---

## Appendix A: Evidence references
REA evidence records (session-local IDs):

| Operation | Evidence ID |
|---|---|
| `list_browser_targets` | `ev_4f333352d019bd7bc1e35c04fa9aa67a56e03b147be7632050ee887398b0221f` |
| `inspect_web_page` (with script sources) | `ev_e99f829dca8b973b2be55b88564c5388950963e2fc03ace960d4d4f6daa04043` |
| `capture_web_screenshot` | `ev_59304db262be89245b2893d97bd95b7cde23427718b7fa0308bf8e45667239e2` |
| `capture_browser_scenario` (full DOM) | `ev_8482c93cf5b05d7f33f097027428a1db94be566b07cd2afb47732da1edbe0a24` |
| `export_web_scripts` (61 scripts) | `ev_dd066df38ea1630c368e00717ce5416b016893be0143947fe43aa0e9745ecef3` |
| `inspect_web_event_listeners` (`#waffle-rich-text-editor`) | `ev_77c6d7303816ed28b399e674399d2f375df31a3873133f3de31599d24904763d` |

**Runtime probes:**
- the canvas/`Path2D` call logger (injected via `Page.addScriptToEvaluateOnNewDocument`);
- a Closure listener-map resolver (`[[FunctionLocation]]` → beautified line);
- stack-trace capture at paint calls;
- clipboard/paste hooks;
- network recorder;
- action scripts for keyboard, mouse, resize, fill, move, freeze, zoom and DPR.

The raw logs, screenshots, beautified bundles and per-area notes were kept in the session scratchpad.

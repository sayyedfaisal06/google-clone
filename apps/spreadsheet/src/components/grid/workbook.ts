import { MAX_HISTORY } from './constants.ts';
import { FormulaEngine } from './formula/engine.ts';
import { Formula } from './formula/formula.ts';
import { renameSheetReferences } from './formula/references.ts';
import { gidLink } from './links.ts';
import type { CommentChange } from './comments.ts';
import { SheetModel } from './model.ts';
import type { CellChange, Edit, TabLook } from './model.ts';
import type { CellRange } from './selection.ts';
import { editOps, opEdit, stepOps } from './wire.ts';
import type { WireOp, WorkbookSnapshot } from './wire.ts';

/** A name for a range (Data > Named ranges in Sheets), usable in formulas: `=SUM(Sales)`. */
export interface NamedRange {
  name: string;
  sheet: SheetModel;
  range: CellRange;
}

/**
 * One undoable step: edits to one or more sheets, applied in order and undone in reverse, and
 * changes to the sheets themselves.
 */
export interface Step {
  edits: { sheet: SheetModel; edit: Edit }[];
  /** The tabs, when sheets are added, removed or reordered. */
  sheets?: { before: readonly SheetModel[]; after: readonly SheetModel[] };
  names?: { sheet: SheetModel; before: string; after: string }[];
  /** Tab colours and hidden sheets. */
  tabs?: { sheet: SheetModel; before: TabLook; after: TabLook }[];
  /** The sheet to show on each side of the step. */
  show?: { before: SheetModel; after: SheetModel };
  namedRanges?: { before: readonly NamedRange[]; after: readonly NamedRange[] };
}

/**
 * All sheets of a spreadsheet, the formula engine they share (so formulas can refer to other
 * sheets by name, e.g. `='Sheet2'!A1`), and the undo history. Starts with one sheet.
 */
/** What a session may change in a workbook (see Workbook.access). */
export type WorkbookAccess = 'editor' | 'commenter' | 'viewer';

export class Workbook {
  readonly engine: FormulaEngine;
  /** The grid's default font family, used to fit row heights to text (set by the grid view). */
  fontFamily = 'sans-serif';
  #sheets: readonly SheetModel[] = [];
  #namedRanges: readonly NamedRange[] = [];
  #activeId = 0;
  #nextId = 1;
  readonly #listeners = new Set<() => void>();
  readonly #undo: Step[] = [];
  readonly #redo: Step[] = [];
  /**
   * Told about every change made here (edits, undo, redo, comments, restoring a version) as ops to
   * send to the server, with the ops that take the change back (see SyncClient). Changes written
   * with applyOps aren't reported.
   */
  onOps: ((ops: WireOp[], inverse: WireOp[]) => void) | null = null;
  /** Sheets applyOps took away, kept so putting them back (replaying a change) keeps them. */
  readonly #detached = new Map<number, SheetModel>();
  /**
   * What this session may change (it's shared with them as, see Share): everything as an editor;
   * only comments as a commenter; nothing as a viewer. Edits, undo, redo and restoring a version
   * do nothing without edit access.
   */
  access: WorkbookAccess = 'editor';

  get canEdit(): boolean {
    return this.access === 'editor';
  }

  get canComment(): boolean {
    return this.access !== 'viewer';
  }

  constructor() {
    this.engine = new FormulaEngine(this);
    // The first sheet's gid is 0, as in Sheets.
    const first = this.#createSheet('Sheet1', 0);
    this.#sheets = [first];
    this.#activeId = first.id;
  }

  /** A workbook made from a snapshot (as loaded from the server, or a version). */
  static fromSnapshot(snapshot: WorkbookSnapshot): Workbook {
    const workbook = new Workbook();
    workbook.#load(snapshot);
    return workbook;
  }

  /** Everything in the workbook, as JSON. */
  toSnapshot(): WorkbookSnapshot {
    return {
      version: 1,
      sheets: this.#sheets.map((sheet) => sheet.toSnapshot()),
      namedRanges: this.#namedRanges.map(({ name, sheet, range }) => ({
        name,
        sheet: sheet.gid,
        range,
      })),
    };
  }

  /** Replaces everything with a version of the workbook, for everyone (File > Version history). */
  restore(snapshot: WorkbookSnapshot) {
    if (!this.canEdit) return;
    const before = this.toSnapshot();
    this.#load(snapshot);
    this.onOps?.([{ t: 'restore', v: snapshot }], [{ t: 'restore', v: before }]);
  }

  /** Changes a cell's comments, for everyone; comments aren't in the undo history. */
  changeComment(sheet: SheetModel, row: number, col: number, change: CommentChange) {
    if (!this.canComment) return;
    const before = sheet.commentAt(row, col) ?? null;
    sheet.changeComment(row, col, change);
    sheet.notify();
    this.onOps?.(
      [{ t: 'comment', s: sheet.gid, row, col, v: change }],
      [{ t: 'threads', s: sheet.gid, v: [[row, col, before]] }],
    );
  }

  /**
   * Applies changes made in another session (as ops, in server order) without adding them to the
   * undo history. When rows, columns or sheets moved, the history is dropped: its positions no
   * longer match.
   */
  applyRemote(ops: WireOp[]) {
    this.applyOps(ops, true);
  }

  /**
   * Writes ops without adding them to the undo history, and returns the ops that take them back
   * (to apply in order). `remote`: they're others' changes (see applyRemote); otherwise they're
   * this session's unsaved changes being taken back or replayed (see SyncClient), which keeps the
   * history and the sheets' models.
   */
  applyOps(ops: WireOp[], remote: boolean): WireOp[] {
    const inverse: WireOp[][] = [];
    const touched = new Set<SheetModel>();
    let rebuild = false;
    let tabsChanged = false;
    // The history refers to sheets' models: it's dropped if one is replaced.
    let replaced = false;
    for (const op of ops) {
      switch (op.t) {
        case 'restore':
          inverse.push([{ t: 'restore', v: this.toSnapshot() }]);
          this.#load(op.v);
          break;
        case 'sheets': {
          const before = this.#sheets;
          const all = [...before];
          for (const added of op.v.added) {
            if (all.some((sheet) => sheet.gid === added.gid)) continue;
            // Replaying, the sheet taken away comes back as it was (unless others changed it).
            const detached = this.#detached.get(added.gid);
            const same =
              !remote &&
              detached !== undefined &&
              JSON.stringify(detached.toSnapshot()) === JSON.stringify(added);
            if (detached && !same) replaced = true;
            all.push(same ? detached : SheetModel.fromSnapshot(this, this.#nextId++, added));
          }
          const order = op.v.order.flatMap((gid) => all.find((sheet) => sheet.gid === gid) ?? []);
          if (order.length === 0) break;
          const removed = before.filter((sheet) => !order.includes(sheet));
          for (const sheet of removed) this.#detached.set(sheet.gid, sheet);
          inverse.push([
            {
              t: 'sheets',
              v: { order: before.map((s) => s.gid), added: removed.map((s) => s.toSnapshot()) },
            },
          ]);
          // The shown sheet may be gone; activeSheet then falls back to the first.
          this.#sheets = order;
          rebuild = tabsChanged = true;
          break;
        }
        case 'rename': {
          const sheet = this.sheetByGid(op.s);
          if (!sheet) break;
          inverse.push([{ t: 'rename', s: op.s, v: sheet.name }]);
          sheet.name = op.v;
          this.#sheets = [...this.#sheets];
          rebuild = tabsChanged = true;
          break;
        }
        case 'tab': {
          const sheet = this.sheetByGid(op.s);
          if (!sheet) break;
          inverse.push([{ t: 'tab', s: op.s, v: sheet.tab }]);
          sheet.tab = op.v;
          this.#sheets = [...this.#sheets];
          tabsChanged = true;
          break;
        }
        case 'names':
          inverse.push([
            {
              t: 'names',
              v: this.#namedRanges.map(({ name, sheet, range }) => ({
                name,
                sheet: sheet.gid,
                range,
              })),
            },
          ]);
          this.#namedRanges = op.v.flatMap(({ name, sheet: gid, range }) => {
            const sheet = this.sheetByGid(gid);
            return sheet ? [{ name, sheet, range }] : [];
          });
          rebuild = tabsChanged = true;
          break;
        case 'comment': {
          const sheet = this.sheetByGid(op.s);
          if (!sheet) break;
          const before = sheet.commentAt(op.row, op.col) ?? null;
          inverse.push([{ t: 'threads', s: op.s, v: [[op.row, op.col, before]] }]);
          sheet.changeComment(op.row, op.col, op.v);
          touched.add(sheet);
          break;
        }
        default: {
          const sheet = this.sheetByGid(op.s);
          const edit = sheet && opEdit(sheet, op);
          if (!sheet || !edit) break;
          inverse.push(editOps(sheet.gid, edit, 'before'));
          sheet.write(edit, 'after');
          touched.add(sheet);
          if (op.t === 'structure') rebuild = true;
        }
      }
    }
    if (rebuild) this.engine.rebuild();
    if ((rebuild && remote) || replaced) {
      this.#undo.length = 0;
      this.#redo.length = 0;
    }
    for (const sheet of touched) sheet.notify();
    if (tabsChanged) this.#notify();
    return inverse.reverse().flat();
  }

  /**
   * Replaces the sheets and names with a snapshot's, keeping the shown sheet if it's there. Sheets
   * that are in both keep their models (loaded with the snapshot's contents), so grids showing them
   * stay where they are.
   */
  #load(snapshot: WorkbookSnapshot) {
    const shownGid = this.activeSheet.gid;
    const sheets = snapshot.sheets.map((data) => {
      const sheet = this.sheetByGid(data.gid);
      if (!sheet) return SheetModel.fromSnapshot(this, this.#nextId++, data);
      sheet.load(data);
      return sheet;
    });
    this.#sheets = sheets.length > 0 ? sheets : [this.#createSheet('Sheet1', 0)];
    this.#namedRanges = snapshot.namedRanges.flatMap(({ name, sheet: gid, range }) => {
      const sheet = this.sheetByGid(gid);
      return sheet ? [{ name, sheet, range }] : [];
    });
    this.#activeId = (this.sheetByGid(shownGid) ?? this.#sheets[0]).id;
    this.#detached.clear();
    this.#undo.length = 0;
    this.#redo.length = 0;
    this.engine.rebuild();
    for (const sheet of this.#sheets) sheet.notify();
    this.#notify();
  }

  sheetByGid(gid: number): SheetModel | undefined {
    return this.#sheets.find((sheet) => sheet.gid === gid);
  }

  /** The sheets, in tab order. A new array whenever they change (usable as a React snapshot). */
  get sheets(): readonly SheetModel[] {
    return this.#sheets;
  }

  /** The sheet being shown. */
  get activeSheet(): SheetModel {
    const active = this.sheetById(this.#activeId);
    // A hidden sheet isn't shown (someone else may have hidden it).
    return active && !active.tab.hidden
      ? active
      : (this.#sheets.find((sheet) => !sheet.tab.hidden) ?? this.#sheets[0]);
  }

  /** The sheets that have tabs (not hidden), in order. */
  get visibleSheets(): readonly SheetModel[] {
    return this.#sheets.filter((sheet) => !sheet.tab.hidden);
  }

  /** Change colour, in a sheet's tab menu (`null`: no colour), undoably. */
  setTabColor(sheet: SheetModel, color: string | null) {
    if (sheet.tab.color === color) return;
    this.#apply({
      edits: [],
      tabs: [{ sheet, before: sheet.tab, after: { ...sheet.tab, color } }],
    });
  }

  /**
   * Hide sheet, in a sheet's tab menu (never the last one shown); the sheet after it shows (or the
   * one before). Undoable.
   */
  hideSheet(sheet: SheetModel): boolean {
    const visible = this.visibleSheets;
    const index = visible.indexOf(sheet);
    if (index === -1 || visible.length === 1) return false;
    const active = this.activeSheet;
    this.#apply({
      edits: [],
      tabs: [{ sheet, before: sheet.tab, after: { ...sheet.tab, hidden: true } }],
      show: {
        before: active,
        after: active === sheet ? (visible[index + 1] ?? visible[index - 1]) : active,
      },
    });
    return true;
  }

  /** Shows a hidden sheet again (picked in the all sheets menu), and goes to it. */
  unhideSheet(sheet: SheetModel) {
    if (!sheet.tab.hidden) return;
    this.#apply({
      edits: [],
      tabs: [{ sheet, before: sheet.tab, after: { ...sheet.tab, hidden: false } }],
      show: { before: this.activeSheet, after: sheet },
    });
  }

  setActiveSheet(id: number) {
    if (id === this.#activeId || !this.sheetById(id)) return;
    this.#activeId = id;
    this.#notify();
  }

  sheetById(id: number): SheetModel | undefined {
    return this.#sheets.find((sheet) => sheet.id === id);
  }

  /** Sheet names are matched case-insensitively, as in Sheets. */
  sheetByName(name: string): SheetModel | undefined {
    const lower = name.toLowerCase();
    return this.#sheets.find((sheet) => sheet.name.toLowerCase() === lower);
  }

  /** Named ranges, in the order they were made. A new array whenever they change. */
  get namedRanges(): readonly NamedRange[] {
    return this.#namedRanges;
  }

  /** Names are matched case-insensitively, as in Sheets. */
  namedRange(name: string): NamedRange | undefined {
    const lower = name.toLowerCase();
    return this.#namedRanges.find((named) => named.name.toLowerCase() === lower);
  }

  /** Why `name` can't name a range (other than `except`), or `null` if it can. */
  rangeNameError(name: string, except?: NamedRange): string | null {
    if (!/^[A-Za-z_][\w.]*$/.test(name)) {
      return 'Use letters, digits, _ and ., starting with a letter or _';
    }
    if (/^[A-Za-z]{1,3}\d+$/.test(name) || /^(true|false)$/i.test(name)) {
      return "A name can't look like a cell or a value";
    }
    const other = this.namedRange(name);
    if (other && other !== except) return `"${other.name}" already exists`;
    return null;
  }

  /** Replaces the named ranges (undoably); formulas using them recalculate. */
  setNamedRanges(namedRanges: readonly NamedRange[]) {
    this.#apply({ edits: [], namedRanges: { before: this.#namedRanges, after: namedRanges } });
  }

  /** Adds an empty sheet after the others and shows it (undoably). */
  addSheet(): SheetModel {
    let number = this.#sheets.length + 1;
    while (this.sheetByName(`Sheet${number}`)) number++;
    const sheet = this.#createSheet(`Sheet${number}`);
    this.#apply({
      edits: [],
      sheets: { before: this.#sheets, after: [...this.#sheets, sheet] },
      show: { before: this.activeSheet, after: sheet },
    });
    return sheet;
  }

  /**
   * Adds sheets with contents (from an imported file) after the others, as one undoable step, and
   * shows the first. Names already taken get a number: "Data (2)".
   */
  addSheets(
    entries: { name: string; rows: number; columns: number; content: Edit; tab?: TabLook }[],
  ): SheetModel[] {
    const taken = new Set(this.#sheets.map((sheet) => sheet.name.toLowerCase()));
    const created = entries.map(({ name, rows, columns, tab }) => {
      let unique = name.trim() || 'Sheet';
      for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${name} (${n})`;
      taken.add(unique.toLowerCase());
      const sheet = this.#createSheet(unique);
      if (tab) sheet.tab = tab;
      sheet.ensureSize(rows, columns);
      return sheet;
    });
    // Links to the file's sheets by name go to the sheets they became, by gid.
    const byName = new Map(entries.map(({ name }, i) => [name.toLowerCase(), created[i]]));
    created.forEach((sheet, i) => {
      const { content } = entries[i];
      const formats = content.formats?.map((change) =>
        change.after?.link
          ? {
              ...change,
              after: {
                ...change.after,
                link: gidLink(change.after.link, (name) => byName.get(name.toLowerCase())),
              },
            }
          : change,
      );
      sheet.write({ ...content, formats }, 'after');
    });
    const shown = created.find((sheet) => !sheet.tab.hidden);
    if (created.length > 0) {
      this.#apply({
        edits: [],
        sheets: { before: this.#sheets, after: [...this.#sheets, ...created] },
        show: { before: this.activeSheet, after: shown ?? this.activeSheet },
      });
    }
    return created;
  }

  /** Adds a copy of `sheet` ("Copy of …") right after it and shows it. */
  duplicateSheet(sheet: SheetModel): SheetModel {
    let name = `Copy of ${sheet.name}`;
    for (let n = 2; this.sheetByName(name); n++) name = `Copy of ${sheet.name} ${n}`;
    const copy = sheet.duplicate(this.#nextId++, this.#newGid(), name);
    const after = [...this.#sheets];
    after.splice(after.indexOf(sheet) + 1, 0, copy);
    this.#apply({
      edits: [],
      sheets: { before: this.#sheets, after },
      show: { before: this.activeSheet, after: copy },
    });
    return copy;
  }

  /** Why `name` can't be `sheet`'s new name, or `null` if it can. */
  nameError(sheet: SheetModel, name: string): string | null {
    const trimmed = name.trim();
    if (!trimmed) return 'Enter a name';
    const other = this.sheetByName(trimmed);
    if (other && other !== sheet) return `A sheet named "${other.name}" already exists`;
    return null;
  }

  /** Renames a sheet; formulas that refer to it are rewritten to the new name. */
  renameSheet(sheet: SheetModel, name: string): boolean {
    const after = name.trim();
    if (this.nameError(sheet, after) || after === sheet.name) return false;
    this.#apply({
      edits: this.#rewriteReferences(sheet.name, after),
      names: [{ sheet, before: sheet.name, after }],
    });
    return true;
  }

  /** Deletes a sheet (never the last one); references to it become #REF!. */
  deleteSheet(sheet: SheetModel): boolean {
    const index = this.#sheets.indexOf(sheet);
    const visible = this.visibleSheets;
    // A sheet with a tab stays (hidden sheets alone can't be shown).
    if (index === -1 || (visible.length === 1 && visible[0] === sheet)) return false;
    const after = this.#sheets.filter((s) => s !== sheet);
    const active = this.activeSheet;
    const shown = visible.indexOf(sheet);
    const next = visible[shown - 1] ?? visible[shown + 1];
    const names = this.#namedRanges.filter((named) => named.sheet !== sheet);
    this.#apply({
      edits: this.#rewriteReferences(sheet.name, null, sheet),
      sheets: { before: this.#sheets, after },
      show: { before: active, after: active === sheet ? next : active },
      namedRanges:
        names.length !== this.#namedRanges.length
          ? { before: this.#namedRanges, after: names }
          : undefined,
    });
    return true;
  }

  /** Moves a sheet's tab to `index`. */
  moveSheet(sheet: SheetModel, index: number) {
    const from = this.#sheets.indexOf(sheet);
    const to = Math.max(0, Math.min(this.#sheets.length - 1, index));
    if (from === -1 || from === to) return;
    const after = this.#sheets.filter((s) => s !== sheet);
    after.splice(to, 0, sheet);
    this.#apply({ edits: [], sheets: { before: this.#sheets, after } });
  }

  /** Applies edits to sheets, and any other changes in `extra`, as one undoable step. */
  apply(edits: Step['edits'], extra: Omit<Step, 'edits'> = {}) {
    if (edits.length > 0 || Object.keys(extra).length > 0) this.#apply({ edits, ...extra });
  }

  /** Reverts the last step and returns it, or `null` if there is nothing to undo. */
  undo(): Step | null {
    if (!this.canEdit) return null;
    const step = this.#undo.pop();
    if (!step) return null;
    this.#write(step, 'before');
    this.#redo.push(step);
    this.onOps?.(stepOps(step, 'before'), stepOps(step, 'after'));
    return step;
  }

  redo(): Step | null {
    if (!this.canEdit) return null;
    const step = this.#redo.pop();
    if (!step) return null;
    this.#write(step, 'after');
    this.#undo.push(step);
    this.onOps?.(stepOps(step, 'after'), stepOps(step, 'before'));
    return step;
  }

  /** Called when sheets are added, removed, renamed or reordered, or another sheet is shown. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #createSheet(name: string, gid = this.#newGid()): SheetModel {
    return new SheetModel(this, this.#nextId++, gid, name);
  }

  /** A random gid no sheet has (random, so sheets added in two sessions at once don't clash). */
  #newGid(): number {
    for (;;) {
      const gid = Math.floor(Math.random() * 2_000_000_000) + 1;
      if (!this.sheetByGid(gid)) return gid;
    }
  }

  /** Every formula's references to sheet `from` changed to `to` (#REF! if null), except on `skip`. */
  #rewriteReferences(from: string, to: string | null, skip?: SheetModel): Step['edits'] {
    const edits: Step['edits'] = [];
    for (const sheet of this.#sheets) {
      if (sheet === skip) continue;
      const cells: CellChange[] = [];
      for (const [row, col, input] of sheet.allCells()) {
        if (!(input instanceof Formula)) continue;
        const text = renameSheetReferences(input.text, from, to);
        if (text !== input.text) cells.push({ row, col, before: input, after: new Formula(text) });
      }
      if (cells.length > 0) edits.push({ sheet, edit: { cells } });
    }
    return edits;
  }

  #apply(step: Step) {
    if (!this.canEdit) return;
    this.#write(step, 'after');
    this.#undo.push(step);
    if (this.#undo.length > MAX_HISTORY) this.#undo.shift();
    this.#redo.length = 0;
    this.onOps?.(stepOps(step, 'after'), stepOps(step, 'before'));
  }

  /**
   * Writes one side of a step. The sheets and their names change first and cell edits after (so
   * formulas name sheets that exist); undoing goes the other way.
   */
  #write(step: Step, side: 'before' | 'after') {
    const writeSheets = () => {
      if (step.sheets) this.#sheets = step.sheets[side];
      for (const change of step.names ?? []) change.sheet.name = change[side];
      for (const change of step.tabs ?? []) change.sheet.tab = change[side];
      // A new array tells React the tabs changed.
      if ((step.names || step.tabs) && !step.sheets) this.#sheets = [...this.#sheets];
      if (step.show) this.#activeId = step.show[side].id;
      if (step.namedRanges) this.#namedRanges = step.namedRanges[side];
    };
    if (side === 'after') writeSheets();
    const edits = side === 'after' ? step.edits : [...step.edits].reverse();
    for (const { sheet, edit } of edits) sheet.write(edit, side);
    if (side === 'before') writeSheets();
    // Cells or sheets moved or were renamed: every formula's dependencies change.
    const restructured = step.edits.some(({ edit }) => edit.structure);
    if (step.sheets || step.names || step.namedRanges || restructured) this.engine.rebuild();
    // Every sheet may show values that changed (formulas read other sheets and names).
    const touched = step.namedRanges ? this.#sheets : new Set(step.edits.map((e) => e.sheet));
    for (const sheet of touched) sheet.notify();
    if (step.sheets || step.names || step.tabs || step.show || step.namedRanges) this.#notify();
  }

  #notify() {
    for (const listener of this.#listeners) listener();
  }
}

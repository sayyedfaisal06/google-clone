import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useId, useState, useSyncExternalStore } from 'react';

import styles from './App.module.css';
import { ChartEditorPanel } from './components/ChartEditorPanel.tsx';
import { CommentsPanel } from './components/CommentsPanel.tsx';
import { ConditionalFormatPanel } from './components/ConditionalFormatPanel.tsx';
import { DataValidationPanel } from './components/DataValidationPanel.tsx';
import { FindReplace } from './components/FindReplace.tsx';
import { NamedRangesPanel } from './components/NamedRangesPanel.tsx';
import { FormulaBar } from './components/FormulaBar.tsx';
import { Grid } from './components/grid/Grid.tsx';
import type { SheetModel } from './components/grid/model.ts';
import { useWorkbook } from './components/grid/workbook-context.ts';
import { QuickSum, SheetTabs } from './components/SheetTabs.tsx';
import { spreadsheetsQuery } from './components/spreadsheets-query.ts';
import { VersionHistoryPanel } from './components/VersionHistoryPanel.tsx';
import { copySheet } from './lib/spreadsheets.ts';
import type { SpreadsheetSummary } from './lib/spreadsheets.ts';

/** Copy to › Existing spreadsheet asks which one; once copied, a copy can be opened. */
type CopyDialog =
  | { kind: 'pick'; sheet: SheetModel }
  | { kind: 'done'; to: Pick<SpreadsheetSummary, 'id' | 'title'> };

function App() {
  const panelId = useId();
  const { workbook, controller, sync } = useWorkbook();
  const queryClient = useQueryClient();
  const sheets = useSyncExternalStore(workbook.subscribe, () => workbook.sheets);
  const activeSheet = useSyncExternalStore(workbook.subscribe, () => workbook.activeSheet);
  const { panel, editValidation, finder, finderQuery, quickSum } = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
  );
  const [copy, setCopy] = useState<CopyDialog | null>(null);

  const withSheet = (id: number, action: (sheet: SheetModel) => void) => {
    const sheet = workbook.sheetById(id);
    if (sheet) action(sheet);
  };

  async function copyTo(sheet: SheetModel, to: string | null) {
    try {
      const copied = await copySheet(sheet.toSnapshot(), to);
      void queryClient.invalidateQueries({ queryKey: spreadsheetsQuery.queryKey });
      setCopy({ kind: 'done', to: copied });
    } catch {
      controller.showMessage('The sheet couldn’t be copied. Try again.');
    }
  }

  return (
    <div className={styles.workbook}>
      <FormulaBar />
      <div className={styles.body}>
        <div id={panelId} className={styles.sheet} role="tabpanel" aria-label={activeSheet.name}>
          {/* Each sheet's model keeps its data, sizes, history, scroll position and selection. */}
          <Grid key={activeSheet.id} model={activeSheet} controller={controller} />
          {finder && <FindReplace key={finderQuery} mode={finder} initialQuery={finderQuery} />}
        </div>
        {panel === 'conditional-formatting' && (
          <ConditionalFormatPanel key={activeSheet.id} sheet={activeSheet} />
        )}
        {panel === 'named-ranges' && <NamedRangesPanel />}
        {panel === 'chart' && <ChartEditorPanel key={activeSheet.id} sheet={activeSheet} />}
        {panel === 'data-validation' && (
          <DataValidationPanel
            key={`${activeSheet.id}:${editValidation?.request ?? 0}`}
            sheet={activeSheet}
            editId={editValidation?.id ?? null}
          />
        )}
        {panel === 'comments' && <CommentsPanel />}
        {panel === 'version-history' && <VersionHistoryPanel />}
      </div>
      <SheetTabs
        readOnly={!workbook.canEdit}
        sheets={sheets}
        activeSheetId={activeSheet.id}
        panelId={panelId}
        onSelect={(id) => workbook.setActiveSheet(id)}
        onAdd={() => workbook.addSheet()}
        onRename={(id, name) => {
          const sheet = workbook.sheetById(id);
          if (!sheet) return null;
          const error = workbook.nameError(sheet, name);
          if (!error) workbook.renameSheet(sheet, name);
          return error;
        }}
        onDuplicate={(id) => withSheet(id, (sheet) => workbook.duplicateSheet(sheet))}
        onDelete={(id) => withSheet(id, (sheet) => workbook.deleteSheet(sheet))}
        onMove={(id, index) =>
          withSheet(id, (sheet) => {
            // `index` is among the tabs shown (without this one); hidden sheets keep their places.
            const others = workbook.visibleSheets.filter((s) => s !== sheet);
            if (others.length === 0) return;
            const rest = workbook.sheets.filter((s) => s !== sheet);
            const to =
              index < others.length
                ? rest.indexOf(others[index])
                : rest.indexOf(others[others.length - 1]) + 1;
            workbook.moveSheet(sheet, to);
          })
        }
        onColor={(id, color) => withSheet(id, (sheet) => workbook.setTabColor(sheet, color))}
        onHide={(id) => withSheet(id, (sheet) => workbook.hideSheet(sheet))}
        onUnhide={(id) => withSheet(id, (sheet) => workbook.unhideSheet(sheet))}
        onCopy={(id, to) =>
          withSheet(id, (sheet) => {
            if (to === 'new') void copyTo(sheet, null);
            else setCopy({ kind: 'pick', sheet });
          })
        }
        onViewComments={() => controller.openPanel('comments')}
      >
        <QuickSum stats={quickSum} />
      </SheetTabs>
      {copy?.kind === 'pick' && (
        <PickSpreadsheetDialog
          exclude={sync.spreadsheetId}
          onClose={() => setCopy(null)}
          onPick={(id) => {
            setCopy(null);
            void copyTo(copy.sheet, id);
          }}
        />
      )}
      {copy?.kind === 'done' && (
        <Dialog title="Sheet copied successfully" onClose={() => setCopy(null)}>
          <div className={styles.dialogActions}>
            <button
              type="button"
              className={styles.textButton}
              onClick={() => {
                window.open(`/spreadsheets/d/${encodeURIComponent(copy.to.id)}/edit`, '_blank');
                setCopy(null);
              }}
            >
              Open spreadsheet
            </button>
            <button type="submit" className={styles.filledButton} autoFocus>
              OK
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** A modal dialog (the browser's <dialog>): Escape closes it, as does submitting its form. */
function Dialog({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  const open = (dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  };
  return (
    <dialog
      ref={open}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (onSubmit) onSubmit();
          else onClose();
        }}
      >
        <h2 id={titleId} className={styles.dialogTitle}>
          {title}
        </h2>
        {children}
      </form>
    </dialog>
  );
}

/**
 * Copy to › Existing spreadsheet: the other spreadsheets one can edit, most recently changed first.
 */
function PickSpreadsheetDialog({
  exclude,
  onClose,
  onPick,
}: {
  exclude: string;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  const { data, isPending, isError } = useQuery(spreadsheetsQuery);
  const [chosen, setChosen] = useState<string | null>(null);
  const spreadsheets = (data ?? []).filter(
    (spreadsheet) =>
      spreadsheet.id !== exclude &&
      (spreadsheet.access === 'owner' || spreadsheet.access === 'editor'),
  );
  return (
    <Dialog
      title="Select a spreadsheet to copy this sheet to"
      onClose={onClose}
      onSubmit={() => chosen && onPick(chosen)}
    >
      <div className={styles.pickList} role="listbox" aria-label="Spreadsheets">
        {isPending && <p className={styles.dialogText}>Loading…</p>}
        {isError && <p className={styles.dialogText}>Spreadsheets couldn’t be loaded.</p>}
        {!isPending && !isError && spreadsheets.length === 0 && (
          <p className={styles.dialogText}>There are no other spreadsheets.</p>
        )}
        {spreadsheets.map((spreadsheet) => (
          <div
            key={spreadsheet.id}
            role="option"
            tabIndex={0}
            aria-selected={spreadsheet.id === chosen}
            className={styles.pickOption}
            onClick={() => setChosen(spreadsheet.id)}
            onDoubleClick={() => onPick(spreadsheet.id)}
            onKeyDown={(event) => {
              if (event.key === ' ') {
                event.preventDefault();
                setChosen(spreadsheet.id);
              }
            }}
          >
            <span className={styles.pickTitle}>{spreadsheet.title}</span>
            <span className={styles.pickDate}>
              {new Date(spreadsheet.updatedAt).toLocaleDateString(undefined, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </span>
          </div>
        ))}
      </div>
      <div className={styles.dialogActions}>
        <button type="button" className={styles.textButton} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className={styles.filledButton} disabled={!chosen}>
          Select
        </button>
      </div>
    </Dialog>
  );
}

export default App;

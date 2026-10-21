import { useId, useSyncExternalStore } from 'react';

import styles from './App.module.css';
import { ChartEditorPanel } from './components/ChartEditorPanel.tsx';
import { ConditionalFormatPanel } from './components/ConditionalFormatPanel.tsx';
import { DataValidationPanel } from './components/DataValidationPanel.tsx';
import { FindReplace } from './components/FindReplace.tsx';
import { NamedRangesPanel } from './components/NamedRangesPanel.tsx';
import { FormulaBar } from './components/FormulaBar.tsx';
import { Grid } from './components/grid/Grid.tsx';
import { useWorkbook } from './components/grid/workbook-context.ts';
import { SheetTabs } from './components/SheetTabs.tsx';

function App() {
  const panelId = useId();
  const { workbook, controller } = useWorkbook();
  const sheets = useSyncExternalStore(workbook.subscribe, () => workbook.sheets);
  const activeSheet = useSyncExternalStore(workbook.subscribe, () => workbook.activeSheet);
  const { panel, finder } = useSyncExternalStore(controller.subscribe, controller.getState);

  return (
    <div className={styles.workbook}>
      <FormulaBar />
      <div className={styles.body}>
        <div id={panelId} className={styles.sheet} role="tabpanel" aria-label={activeSheet.name}>
          {/* Each sheet's model keeps its data, sizes, history, scroll position and selection. */}
          <Grid key={activeSheet.id} model={activeSheet} controller={controller} />
          {finder && <FindReplace mode={finder} />}
        </div>
        {panel === 'conditional-formatting' && (
          <ConditionalFormatPanel key={activeSheet.id} sheet={activeSheet} />
        )}
        {panel === 'named-ranges' && <NamedRangesPanel />}
        {panel === 'chart' && <ChartEditorPanel key={activeSheet.id} sheet={activeSheet} />}
        {panel === 'data-validation' && (
          <DataValidationPanel key={activeSheet.id} sheet={activeSheet} />
        )}
      </div>
      <SheetTabs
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
        onDuplicate={(id) => {
          const sheet = workbook.sheetById(id);
          if (sheet) workbook.duplicateSheet(sheet);
        }}
        onDelete={(id) => {
          const sheet = workbook.sheetById(id);
          if (sheet) workbook.deleteSheet(sheet);
        }}
        onMove={(id, index) => {
          const sheet = workbook.sheetById(id);
          if (sheet) workbook.moveSheet(sheet, index);
        }}
      />
    </div>
  );
}

export default App;

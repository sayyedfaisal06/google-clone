import { useId, useSyncExternalStore } from 'react';

import styles from './App.module.css';
import { ConditionalFormatPanel } from './components/ConditionalFormatPanel.tsx';
import { FormulaBar } from './components/FormulaBar.tsx';
import { Grid } from './components/grid/Grid.tsx';
import { useWorkbook } from './components/grid/workbook-context.ts';
import { SheetTabs } from './components/SheetTabs.tsx';

function App() {
  const panelId = useId();
  const { workbook, controller } = useWorkbook();
  const sheets = useSyncExternalStore(workbook.subscribe, () => workbook.sheets);
  const activeSheet = useSyncExternalStore(workbook.subscribe, () => workbook.activeSheet);
  const { panel } = useSyncExternalStore(controller.subscribe, controller.getState);

  return (
    <div className={styles.workbook}>
      <FormulaBar />
      <div className={styles.body}>
        <div id={panelId} className={styles.sheet} role="tabpanel" aria-label={activeSheet.name}>
          {/* Each sheet's model keeps its data, sizes, history, scroll position and selection. */}
          <Grid key={activeSheet.id} model={activeSheet} controller={controller} />
        </div>
        {panel === 'conditional-formatting' && (
          <ConditionalFormatPanel key={activeSheet.id} sheet={activeSheet} />
        )}
      </div>
      <SheetTabs
        sheets={sheets}
        activeSheetId={activeSheet.id}
        panelId={panelId}
        onSelect={(id) => workbook.setActiveSheet(id)}
        onAdd={() => workbook.setActiveSheet(workbook.addSheet().id)}
      />
    </div>
  );
}

export default App;

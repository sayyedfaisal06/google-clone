import { useId, useState, useSyncExternalStore } from 'react';

import styles from './App.module.css';
import { Grid } from './components/grid/Grid.tsx';
import { useWorkbook } from './components/grid/workbook-context.ts';
import { SheetTabs } from './components/SheetTabs.tsx';

function App() {
  const panelId = useId();
  const { workbook, controller } = useWorkbook();
  const sheets = useSyncExternalStore(
    (listener) => workbook.subscribe(listener),
    () => workbook.sheets,
  );
  const [activeSheetId, setActiveSheetId] = useState(() => workbook.sheets[0].id);
  const activeSheet = sheets.find((sheet) => sheet.id === activeSheetId) ?? sheets[0];

  return (
    <div className={styles.workbook}>
      <div id={panelId} className={styles.sheet} role="tabpanel" aria-label={activeSheet.name}>
        {/* Each sheet's model keeps its data, sizes, history, scroll position and selection. */}
        <Grid key={activeSheet.id} model={activeSheet} controller={controller} />
      </div>
      <SheetTabs
        sheets={sheets}
        activeSheetId={activeSheet.id}
        panelId={panelId}
        onSelect={setActiveSheetId}
        onAdd={() => setActiveSheetId(workbook.addSheet().id)}
      />
    </div>
  );
}

export default App;

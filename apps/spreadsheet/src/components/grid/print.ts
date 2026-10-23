import { usedSize } from './file-io.ts';
import type { Border } from './format.ts';
import type { SheetModel } from './model.ts';

const BORDER_CSS: Record<Border['style'], string> = {
  thin: '1px solid',
  medium: '2px solid',
  thick: '3px solid',
  dashed: '1px dashed',
  dotted: '1px dotted',
  double: '3px double',
};

/**
 * Prints a sheet (File > Print): its used range as a table with the cells' formatting, since the
 * canvas only holds what's on screen. Hidden rows and columns are left out.
 */
export function printSheet(sheet: SheetModel) {
  const { rows, columns } = usedSize(sheet);
  const root = document.createElement('div');
  root.dataset.printRoot = '';
  const title = document.createElement('h1');
  title.textContent = sheet.name;
  const table = document.createElement('table');
  const covered = new Set<string>();
  for (let row = 0; row < rows; row++) {
    if (sheet.isRowHidden(row)) continue;
    const tr = document.createElement('tr');
    tr.style.height = `${sheet.rows.size(row)}px`;
    for (let col = 0; col < columns; col++) {
      if (sheet.isColumnHidden(col) || covered.has(`${row}:${col}`)) continue;
      const td = document.createElement('td');
      const merge = sheet.mergeAt(row, col);
      if (merge) {
        td.rowSpan = merge.bottom - merge.top + 1;
        td.colSpan = merge.right - merge.left + 1;
        for (let r = merge.top; r <= merge.bottom; r++) {
          for (let c = merge.left; c <= merge.right; c++) covered.add(`${r}:${c}`);
        }
      }
      const display = sheet.getDisplay(row, col);
      const format = sheet.formatAt(row, col);
      td.textContent = display?.text ?? '';
      Object.assign(td.style, {
        minWidth: `${sheet.columns.size(col)}px`,
        textAlign: display?.align ?? 'left',
        verticalAlign:
          format?.verticalAlign === 'middle' ? 'middle' : (format?.verticalAlign ?? 'bottom'),
        whiteSpace: format?.wrap === 'wrap' ? 'pre-wrap' : 'pre',
        fontWeight: format?.bold ? '700' : '',
        fontStyle: format?.italic ? 'italic' : '',
        textDecoration: [format?.underline && 'underline', format?.strikethrough && 'line-through']
          .filter(Boolean)
          .join(' '),
        fontSize: format?.fontSize ? `${format.fontSize}px` : '',
        fontFamily: format?.fontFamily ?? '',
        color: format?.color ?? '',
        background: format?.fill ?? '',
      });
      for (const side of ['top', 'right', 'bottom', 'left'] as const) {
        const border = format?.borders?.[side];
        if (border)
          td.style.setProperty(`border-${side}`, `${BORDER_CSS[border.style]} ${border.color}`);
      }
      tr.append(td);
    }
    table.append(tr);
  }
  root.append(title, table);
  document.body.append(root);
  const cleanUp = () => root.remove();
  window.addEventListener('afterprint', cleanUp, { once: true });
  window.print();
}

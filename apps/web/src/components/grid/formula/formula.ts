import type { CellRange } from '../selection.ts';
import { parse } from './parse.ts';
import type { Node } from './parse.ts';

/** A cell or range a formula reads. `range.bottom` is Infinity for whole columns. */
export interface Reference {
  sheet?: string;
  range: CellRange;
}

const VOLATILE = new Set(['NOW', 'TODAY']);

/**
 * A formula a cell holds, e.g. `=SUM(A1:A3)`. Parsed once; a formula that doesn't parse
 * evaluates to #ERROR! (as in Sheets).
 */
export class Formula {
  readonly text: string;
  readonly ast: Node;
  /** Every cell and range the formula reads, for dependency tracking. */
  readonly references: Reference[];
  /** Uses NOW() or TODAY(), so it is recalculated on every change. */
  readonly volatile: boolean;

  constructor(text: string) {
    this.text = text;
    let ast: Node;
    try {
      ast = parse(text.slice(1));
    } catch {
      ast = { type: 'error', code: '#ERROR!' };
    }
    this.ast = ast;

    const references: Reference[] = [];
    let volatile = false;
    const visit = (node: Node) => {
      switch (node.type) {
        case 'cell':
          references.push({
            sheet: node.sheet,
            range: { top: node.row, bottom: node.row, left: node.col, right: node.col },
          });
          break;
        case 'range':
          references.push({ sheet: node.sheet, range: node });
          break;
        case 'unary':
        case 'percent':
          visit(node.operand);
          break;
        case 'binary':
          visit(node.left);
          visit(node.right);
          break;
        case 'call':
          if (VOLATILE.has(node.name)) volatile = true;
          node.args.forEach(visit);
          break;
      }
    };
    visit(ast);
    this.references = references;
    this.volatile = volatile;
  }
}

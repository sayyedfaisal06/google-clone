import type { CellRange } from '../selection.ts';
import { parse } from './parse.ts';
import type { Node } from './parse.ts';

/** A cell or range a formula reads. `range.bottom` is Infinity for whole columns. */
export interface Reference {
  sheet?: string;
  range: CellRange;
}

const VOLATILE = new Set(['NOW', 'TODAY']);
/** Functions whose result can be several values (an array). */
const ARRAY_FUNCTIONS = new Set(['ARRAYFORMULA', 'INDEX', 'SPLIT', 'XLOOKUP']);
/** Functions that return one of their arguments (an array if that is one). */
const PASS_THROUGH = new Set(['IF', 'IFERROR', 'IFS']);

/** Whether a formula's result can be an array: then it may spill into the cells around it. */
function mayReturnArray(node: Node): boolean {
  switch (node.type) {
    case 'range':
    case 'array':
      return true;
    case 'name':
      return true;
    case 'call':
      if (ARRAY_FUNCTIONS.has(node.name)) return true;
      return PASS_THROUGH.has(node.name) && node.args.some(mayReturnArray);
    default:
      return false;
  }
}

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
  /** Named ranges the formula reads (as written). */
  readonly names: string[];
  /** Its result can be an array, which spills into the cells next to it. */
  readonly mayReturnArray: boolean;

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
    const names: string[] = [];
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
        case 'array':
          node.rows.flat().forEach(visit);
          break;
        case 'name':
          names.push(node.name);
          break;
      }
    };
    visit(ast);
    this.references = references;
    this.volatile = volatile;
    this.names = names;
    this.mayReturnArray = mayReturnArray(ast);
  }
}

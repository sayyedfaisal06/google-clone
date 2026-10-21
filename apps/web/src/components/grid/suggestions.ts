import type { FunctionHelp } from './formula/help.ts';
import styles from './Grid.module.css';

let nextId = 0;

/**
 * The list of function names offered under the cell editor while a formula is typed (as in
 * Sheets). Focus stays in the editor, which points at the highlighted name through
 * aria-activedescendant; clicking a name picks it.
 */
export class FunctionSuggestions {
  readonly #list: HTMLElement;
  readonly #editor: HTMLElement;
  #names: string[] = [];
  #index = 0;

  constructor(container: HTMLElement, editor: HTMLElement, onPick: (name: string) => void) {
    const list = document.createElement('div');
    list.id = `function-suggestions-${nextId++}`;
    list.className = styles.suggestions;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Functions');
    list.hidden = true;
    // Keep focus (and the caret) in the editor.
    list.addEventListener('mousedown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => {
      const option = (event.target as Element).closest('[role=option]');
      if (option?.textContent) onPick(option.textContent);
    });
    container.append(list);
    this.#list = list;
    this.#editor = editor;
    editor.setAttribute('aria-autocomplete', 'list');
    editor.setAttribute('aria-controls', list.id);
    editor.setAttribute('aria-expanded', 'false');
  }

  get isOpen(): boolean {
    return !this.#list.hidden;
  }

  /** The highlighted name, if the list is open. */
  get selected(): string | undefined {
    return this.isOpen ? this.#names[this.#index] : undefined;
  }

  show(names: string[]) {
    if (names.join() !== this.#names.join()) {
      this.#names = names;
      this.#index = 0;
      this.#list.replaceChildren(
        ...names.map((name, i) => {
          const option = document.createElement('div');
          option.id = `${this.#list.id}-${i}`;
          option.className = styles.suggestion;
          option.setAttribute('role', 'option');
          option.textContent = name;
          return option;
        }),
      );
    }
    this.#list.hidden = false;
    this.#editor.setAttribute('aria-expanded', 'true');
    this.#highlight(this.#index);
    this.position();
  }

  /** Moves the highlight down (1) or up (-1), wrapping around. */
  move(delta: number) {
    this.#highlight((this.#index + delta + this.#names.length) % this.#names.length);
  }

  /** Keeps the list under the editor, or above it if there's no room below. */
  position() {
    if (!this.isOpen) return;
    const editor = this.#editor;
    const list = this.#list;
    const below = editor.offsetTop + editor.offsetHeight;
    const room = (list.offsetParent as HTMLElement | null)?.clientHeight ?? Infinity;
    const fitsAbove = editor.offsetTop >= list.offsetHeight;
    list.style.left = `${editor.offsetLeft}px`;
    list.style.top = `${below + list.offsetHeight > room && fitsAbove ? editor.offsetTop - list.offsetHeight : below}px`;
  }

  hide() {
    if (!this.isOpen) return;
    this.#list.hidden = true;
    this.#editor.setAttribute('aria-expanded', 'false');
    this.#editor.removeAttribute('aria-activedescendant');
  }

  destroy() {
    this.hide();
    this.#list.remove();
    for (const name of ['aria-autocomplete', 'aria-controls', 'aria-expanded']) {
      this.#editor.removeAttribute(name);
    }
  }

  #highlight(index: number) {
    this.#index = index;
    const options = this.#list.children;
    for (let i = 0; i < options.length; i++) {
      options[i].setAttribute('aria-selected', String(i === index));
    }
    const option = options[index] as HTMLElement | undefined;
    if (!option) return;
    this.#editor.setAttribute('aria-activedescendant', option.id);
    // Scroll only the list (scrollIntoView could also scroll the grid's clipped container).
    const list = this.#list;
    const bottom = option.offsetTop + option.offsetHeight;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }
}

/**
 * The argument hint under the cell editor while the caret is inside a function call (as in
 * Sheets): the function's arguments with the current one in bold, and what it does.
 */
export class FunctionHint {
  readonly #hint: HTMLElement;
  readonly #editor: HTMLElement;

  constructor(container: HTMLElement, editor: HTMLElement) {
    const hint = document.createElement('div');
    hint.id = `function-hint-${nextId++}`;
    hint.className = styles.hint;
    hint.setAttribute('role', 'tooltip');
    hint.hidden = true;
    container.append(hint);
    this.#hint = hint;
    this.#editor = editor;
  }

  show(name: string, help: FunctionHelp, argument: number) {
    const current = help.repeats ? Math.min(argument, help.args.length - 1) : argument;
    const syntax = document.createElement('div');
    syntax.className = styles.hintSyntax;
    syntax.append(`${name}(`);
    help.args.forEach((arg, i) => {
      if (i > 0) syntax.append(', ');
      const part = document.createElement(i === current ? 'strong' : 'span');
      part.textContent = arg;
      syntax.append(part);
    });
    syntax.append(')');
    const description = document.createElement('div');
    description.className = styles.hintDescription;
    description.textContent = help.description;
    this.#hint.replaceChildren(syntax, description);
    this.#hint.hidden = false;
    this.#editor.setAttribute('aria-describedby', this.#hint.id);
    this.position();
  }

  /** Under the editor, or above it if there's no room below. */
  position() {
    if (this.#hint.hidden) return;
    const editor = this.#editor;
    const hint = this.#hint;
    const below = editor.offsetTop + editor.offsetHeight;
    const room = (hint.offsetParent as HTMLElement | null)?.clientHeight ?? Infinity;
    const fitsAbove = editor.offsetTop >= hint.offsetHeight;
    hint.style.left = `${editor.offsetLeft}px`;
    hint.style.top = `${below + hint.offsetHeight > room && fitsAbove ? editor.offsetTop - hint.offsetHeight : below}px`;
  }

  hide() {
    if (this.#hint.hidden) return;
    this.#hint.hidden = true;
    this.#editor.removeAttribute('aria-describedby');
  }

  destroy() {
    this.hide();
    this.#hint.remove();
  }
}

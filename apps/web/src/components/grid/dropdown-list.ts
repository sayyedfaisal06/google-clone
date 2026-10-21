import styles from './Grid.module.css';
import { place } from './suggestions.ts';
import { svgIcon } from './svg-icon.ts';

/** A dropdown option as the list shows it: its value and chip colours. */
export interface DropdownChoice {
  value: string;
  fill: string;
  color: string;
}

export interface DropdownRequest {
  /** The cell's box in the container (px): the list opens under it, or over it if there's no room. */
  anchor: { left: number; top: number; bottom: number };
  options: readonly DropdownChoice[];
  chosen: readonly string[];
  /** Options look like chips (the chip display style), not plain text. */
  chips: boolean;
  /** Several can be chosen: clicking toggles one and the list stays open. */
  multiple: boolean;
  /** The chosen value (or, with `multiple`, all chosen values, in the options' order). */
  onChange(values: string[]): void;
  /** The pencil at the bottom, which opens the rule to edit it (none when null). */
  onEdit: (() => void) | null;
  /** Text typed into the cell: the list opens searching for it. */
  query?: string;
  /** A letter typed into the list (without a search box): editing the cell starts with it. */
  onType?: (text: string) => void;
}

/** Long lists get a search box, as in Sheets. */
const SEARCH_FROM = 7;

/**
 * A dropdown's options by its cell, as Sheets shows them: each option as a chip in its colour (or
 * as text), a tick on the chosen ones, a "Search for a value" box for long lists, and a pencil to
 * edit the dropdown. ↑/↓ move, Enter or a click chooses, Escape or clicking elsewhere closes.
 */
export class DropdownList {
  readonly #container: HTMLElement;
  readonly #restoreFocus: () => void;
  #list: HTMLElement | null = null;
  #listeners: AbortController | null = null;

  constructor(container: HTMLElement, restoreFocus: () => void) {
    this.#container = container;
    this.#restoreFocus = restoreFocus;
  }

  open(request: DropdownRequest) {
    this.close(false);
    const { options, multiple } = request;
    const chosen = new Set(request.chosen);
    const list = document.createElement('div');
    list.className = styles.dropdown;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Options');
    list.setAttribute('aria-multiselectable', String(multiple));
    list.tabIndex = -1;

    let search: HTMLInputElement | null = null;
    // Several can be chosen: always a search box, which typing into the cell starts (as in Sheets).
    if (options.length >= SEARCH_FROM || multiple || request.query !== undefined) {
      search = document.createElement('input');
      search.className = styles.dropdownSearch;
      search.placeholder = 'Search for a value';
      search.setAttribute('aria-label', 'Search for a value');
      search.value = request.query ?? '';
      list.append(search);
    }
    const body = document.createElement('div');
    body.className = styles.dropdownOptions;
    list.append(body);
    if (request.onEdit) {
      const footer = document.createElement('div');
      footer.className = styles.dropdownFooter;
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = styles.dropdownEdit;
      edit.setAttribute('aria-label', 'Edit');
      edit.title = 'Edit';
      edit.append(svgIcon('edit'));
      const onEdit = request.onEdit;
      edit.addEventListener('click', () => {
        this.close(false);
        onEdit();
      });
      footer.append(edit);
      list.append(footer);
    }

    let shown: HTMLElement[] = [];
    let active = 0;
    const choose = (value: string) => {
      if (!multiple) {
        this.close();
        request.onChange([value]);
        return;
      }
      if (chosen.has(value)) chosen.delete(value);
      else chosen.add(value);
      for (const item of shown) {
        const selected = chosen.has(item.dataset.value ?? '');
        item.setAttribute('aria-selected', String(selected));
        item.lastElementChild?.toggleAttribute('hidden', !selected);
      }
      request.onChange(options.filter((o) => chosen.has(o.value)).map((o) => o.value));
    };
    const highlight = (next: number) => {
      shown[active]?.removeAttribute('data-active');
      active = shown.length === 0 ? 0 : (next + shown.length) % shown.length;
      shown[active]?.setAttribute('data-active', '');
      shown[active]?.scrollIntoView({ block: 'nearest' });
    };
    const render = (query: string) => {
      const lower = query.trim().toLowerCase();
      const matching = options.filter((o) => o.value.toLowerCase().includes(lower));
      shown = matching.map((option) => {
        const item = document.createElement('div');
        item.className = styles.dropdownOption;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(chosen.has(option.value)));
        item.dataset.value = option.value;
        const label = document.createElement('span');
        label.textContent = option.value;
        if (request.chips) {
          label.className = styles.dropdownChip;
          label.style.background = option.fill;
          label.style.color = option.color;
        } else label.className = styles.dropdownText;
        const check = document.createElement('span');
        check.className = styles.dropdownCheck;
        check.append(svgIcon('check'));
        check.hidden = !chosen.has(option.value);
        item.append(label, check);
        // Keep focus where it is (the list or its search box).
        item.addEventListener('pointerdown', (event) => event.preventDefault());
        item.addEventListener('click', () => choose(option.value));
        return item;
      });
      body.replaceChildren(...shown);
      if (shown.length === 0) {
        const empty = document.createElement('div');
        empty.className = styles.dropdownEmpty;
        empty.textContent = options.length === 0 ? 'No options' : 'No matches';
        body.append(empty);
      }
      active = 0;
      highlight(
        Math.max(
          0,
          matching.findIndex((o) => chosen.has(o.value)),
        ),
      );
    };
    render(request.query ?? '');
    search?.addEventListener('input', () => render(search.value));

    this.#container.append(list);
    this.#list = list;
    // Under the cell, or over it when there's more room there (as Sheets turns it "upside down").
    const bounds = this.#container.getBoundingClientRect();
    const height = list.offsetHeight;
    const { anchor } = request;
    const below = bounds.height - anchor.bottom - 4;
    const top =
      height <= below || below >= anchor.top ? anchor.bottom + 2 : anchor.top - height - 2;
    list.style.left = `${Math.max(0, Math.min(anchor.left, bounds.width - list.offsetWidth - 4))}px`;
    list.style.top = `${Math.max(0, top)}px`;
    (search ?? list).focus();

    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    list.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Enter' && shown[active]) {
          event.preventDefault();
          choose(shown[active].dataset.value ?? '');
        } else if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          this.close();
        } else if (
          !search &&
          request.onType &&
          event.key.length === 1 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          // Typing edits the cell instead, its options suggested as it's typed (as in Sheets).
          event.preventDefault();
          this.close(false);
          request.onType(event.key);
        }
      },
      { signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!list.contains(event.target as Node)) this.close(false);
      },
      { signal, capture: true },
    );
  }

  close(restoreFocus = true) {
    if (!this.#list) return;
    this.#listeners?.abort();
    this.#list.remove();
    this.#list = null;
    if (restoreFocus) this.#restoreFocus();
  }
}

/**
 * The options that match text typed into a dropdown's cell, as Sheets matches them: at the start of
 * a word, ignoring case; all of them for blank text, and none for a formula (`=` or `+`). When the
 * cell's own text is shown (editing wasn't started by typing), all of them, the matching ones
 * first if there are many.
 */
export function matchingOptions<T extends { value: string }>(
  options: readonly T[],
  text: string,
  typed: boolean,
): T[] {
  if (/^[=+]/.test(text)) return [];
  if (!text.trim()) return [...options];
  const pattern = new RegExp(`(^|\\W+)${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
  const matching = options.filter((option) => pattern.test(option.value));
  if (typed) return matching;
  if (options.length <= ALL_UP_TO) return [...options];
  return [...matching, ...options.filter((option) => !matching.includes(option))];
}

/** Opened on a cell's own text, a dropdown lists all its options when it has at most this many. */
const ALL_UP_TO = 25;

export interface SuggestionsRequest {
  options: readonly DropdownChoice[];
  /** The text typed so far: its first match in each option is in bold. */
  query: string;
  chips: boolean;
  /** The cell's current value, ticked. */
  chosen: string | null;
  /** The option to start with highlighted (a dropdown that rejects other input), or -1 for none. */
  highlight: number;
  pick(value: string): void;
  onEdit: (() => void) | null;
}

let nextId = 0;

/**
 * A dropdown's options under its cell while text is typed into it, as Sheets suggests them: the
 * matching ones, as chips (or text) with the typed part in bold and the current value ticked. Focus
 * stays in the cell editor, which points at the highlighted option (aria-activedescendant); ↑/↓
 * move the highlight and the editor's Enter or Tab picks it.
 */
export class DropdownSuggestions {
  readonly #list: HTMLElement;
  readonly #body: HTMLElement;
  readonly #footer: HTMLElement;
  readonly #editor: HTMLElement;
  #values: string[] = [];
  #options: HTMLElement[] = [];
  #index = -1;
  /** The highlight last asked for (moving it from there is kept while the options stay). */
  #requested = -1;
  #onEdit: (() => void) | null = null;
  /** The editor's own aria-controls (the function suggestions), restored when this hides. */
  #controls: string | null = null;

  constructor(container: HTMLElement, editor: HTMLElement) {
    const list = document.createElement('div');
    list.id = `dropdown-suggestions-${nextId++}`;
    list.className = styles.dropdown;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Options');
    list.hidden = true;
    // Keep focus (and the caret) in the editor.
    list.addEventListener('mousedown', (event) => event.preventDefault());
    const body = document.createElement('div');
    body.className = styles.dropdownOptions;
    const footer = document.createElement('div');
    footer.className = styles.dropdownFooter;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.tabIndex = -1;
    edit.className = styles.dropdownEdit;
    edit.setAttribute('aria-label', 'Edit');
    edit.title = 'Edit';
    edit.append(svgIcon('edit'));
    edit.addEventListener('click', () => this.#onEdit?.());
    footer.append(edit);
    list.append(body, footer);
    container.append(list);
    this.#list = list;
    this.#body = body;
    this.#footer = footer;
    this.#editor = editor;
  }

  get isOpen(): boolean {
    return !this.#list.hidden;
  }

  /** The highlighted option's value, if one is. */
  get selected(): string | null {
    return this.#values[this.#index] ?? null;
  }

  show(request: SuggestionsRequest) {
    const values = request.options.map((option) => option.value);
    const same = values.join('\n') === this.#values.join('\n');
    this.#values = values;
    this.#onEdit = request.onEdit;
    this.#footer.hidden = !request.onEdit;
    const query = request.query.trim().toLowerCase();
    this.#options = request.options.map((option, i) => {
      const item = document.createElement('div');
      item.id = `${this.#list.id}-${i}`;
      item.className = styles.dropdownOption;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      const label = document.createElement('span');
      if (request.chips) {
        label.className = styles.dropdownChip;
        label.style.background = option.fill;
        label.style.color = option.color;
      } else label.className = styles.dropdownText;
      const at = query ? option.value.toLowerCase().indexOf(query) : -1;
      if (at === -1) label.textContent = option.value;
      else {
        const bold = document.createElement('b');
        bold.textContent = option.value.slice(at, at + query.length);
        label.append(option.value.slice(0, at), bold, option.value.slice(at + query.length));
      }
      item.append(label);
      if (option.value === request.chosen) {
        const check = document.createElement('span');
        check.className = styles.dropdownCheck;
        check.append(svgIcon('check'));
        item.append(check);
      }
      item.addEventListener('mouseenter', () => this.#highlight(i));
      item.addEventListener('click', () => request.pick(option.value));
      return item;
    });
    this.#body.replaceChildren(...this.#options);
    if (this.#list.hidden) {
      this.#controls = this.#editor.getAttribute('aria-controls');
      this.#editor.setAttribute('aria-controls', this.#list.id);
    }
    this.#list.hidden = false;
    this.#editor.setAttribute('aria-expanded', 'true');
    // Keep the highlight while the same options show; otherwise start again.
    const index = same && request.highlight === this.#requested ? this.#index : request.highlight;
    this.#requested = request.highlight;
    this.#highlight(Math.min(index, values.length - 1));
    this.position();
  }

  /** Moves the highlight down (1) or up (-1), wrapping around; from none, to the first or last. */
  move(delta: number) {
    const count = this.#values.length;
    if (count === 0) return;
    this.#highlight(
      this.#index === -1 ? (delta > 0 ? 0 : count - 1) : (this.#index + delta + count) % count,
    );
  }

  /** Under the editor, or over it when there's no room below. */
  position() {
    if (this.isOpen) place(this.#editor, this.#list);
  }

  hide() {
    if (!this.isOpen) return;
    this.#list.hidden = true;
    this.#values = [];
    this.#index = -1;
    this.#editor.setAttribute('aria-expanded', 'false');
    this.#editor.removeAttribute('aria-activedescendant');
    if (this.#controls) this.#editor.setAttribute('aria-controls', this.#controls);
  }

  destroy() {
    this.hide();
    this.#list.remove();
  }

  #highlight(index: number) {
    this.#index = index;
    this.#options.forEach((option, i) => {
      option.toggleAttribute('data-active', i === index);
      option.setAttribute('aria-selected', String(i === index));
    });
    const option = this.#options[index];
    if (!option) {
      this.#editor.removeAttribute('aria-activedescendant');
      return;
    }
    this.#editor.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }
}

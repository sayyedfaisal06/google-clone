import styles from './Grid.module.css';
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
    if (options.length >= SEARCH_FROM) {
      search = document.createElement('input');
      search.className = styles.dropdownSearch;
      search.placeholder = 'Search for a value';
      search.setAttribute('aria-label', 'Search for a value');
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
    render('');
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

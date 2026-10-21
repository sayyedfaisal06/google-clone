import styles from './Grid.module.css';

/**
 * A data-validation dropdown's options under its cell (role="listbox"): ↑/↓ move, Enter or a
 * click picks, Escape or clicking elsewhere closes and returns focus to the grid.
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

  open(x: number, y: number, options: string[], current: string, onPick: (value: string) => void) {
    this.close(false);
    const list = document.createElement('div');
    list.className = styles.dropdown;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Options');
    list.tabIndex = -1;
    const items = options.map((option) => {
      const item = document.createElement('div');
      item.className = styles.dropdownOption;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option === current));
      item.textContent = option;
      item.addEventListener('click', () => {
        this.close();
        onPick(option);
      });
      list.append(item);
      return item;
    });
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = styles.dropdownEmpty;
      empty.textContent = 'No options';
      list.append(empty);
    }
    this.#container.append(list);
    this.#list = list;
    const bounds = this.#container.getBoundingClientRect();
    list.style.left = `${Math.max(0, Math.min(x, bounds.width - list.offsetWidth - 4))}px`;
    list.style.top = `${Math.max(0, Math.min(y, bounds.height - list.offsetHeight - 4))}px`;

    let index = Math.max(0, options.indexOf(current));
    const highlight = (next: number) => {
      items[index]?.removeAttribute('data-active');
      index = (next + items.length) % items.length;
      items[index]?.setAttribute('data-active', '');
      items[index]?.scrollIntoView({ block: 'nearest' });
    };
    highlight(index);
    list.focus();

    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    list.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          highlight(index + (event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Enter' && items[index]) {
          event.preventDefault();
          this.close();
          onPick(options[index]);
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

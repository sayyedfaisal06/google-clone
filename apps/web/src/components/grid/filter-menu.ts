import styles from './Grid.module.css';

/** Most values listed at once; a search narrows the rest down (as Sheets' list scrolls). */
const MAX_LISTED = 500;

export interface FilterMenuOptions {
  /** Names the menu, e.g. "Filter column B". */
  label: string;
  /** The column's values as shown ('' for blank cells), in order. */
  values: string[];
  /** The values currently hidden. */
  hidden: ReadonlySet<string>;
  onSort: (ascending: boolean) => void;
  /** Called with the values to hide when OK is pressed. */
  onApply: (hidden: string[]) => void;
}

/**
 * The menu under a filter button: sort the filtered range by the column, or pick which of its
 * values to show. Escape, Cancel or clicking elsewhere closes it and returns focus to the grid.
 */
export class FilterMenu {
  readonly #container: HTMLElement;
  readonly #restoreFocus: () => void;
  #menu: HTMLElement | null = null;
  #listeners: AbortController | null = null;

  constructor(container: HTMLElement, restoreFocus: () => void) {
    this.#container = container;
    this.#restoreFocus = restoreFocus;
  }

  get isOpen(): boolean {
    return this.#menu !== null;
  }

  /** Opens with its top-left at (x, y) relative to the container, kept inside it. */
  open(x: number, y: number, options: FilterMenuOptions) {
    this.close(false);
    const hidden = new Set(options.hidden);
    const element = (tag: string, className: string, text?: string) => {
      const el = document.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const button = (text: string, onClick: () => void, className = styles.filterButton) => {
      const el = element('button', className, text) as HTMLButtonElement;
      el.type = 'button';
      el.addEventListener('click', onClick);
      return el;
    };

    const menu = element('div', styles.filterMenu);
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', options.label);
    const sort = (ascending: boolean) => () => {
      this.close();
      options.onSort(ascending);
    };
    menu.append(
      button('Sort A → Z', sort(true)),
      button('Sort Z → A', sort(false)),
      element('div', styles.filterSeparator),
      element('div', styles.filterTitle, 'Filter by values'),
    );

    const search = element('input', styles.filterSearch) as HTMLInputElement;
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search values');
    const list = element('div', styles.filterList);
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Values');
    const shown = () => {
      const query = search.value.toLowerCase();
      return options.values.filter((value) => value.toLowerCase().includes(query));
    };
    const renderList = () => {
      const values = shown();
      list.replaceChildren(
        ...values.slice(0, MAX_LISTED).map((value) => {
          const label = element('label', styles.filterValue);
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = !hidden.has(value);
          box.addEventListener('change', () => {
            if (box.checked) hidden.delete(value);
            else hidden.add(value);
          });
          label.append(box, value === '' ? '(Blanks)' : value);
          return label;
        }),
      );
      if (values.length > MAX_LISTED) {
        list.append(element('p', styles.filterNote, `Showing ${MAX_LISTED} of ${values.length}`));
      }
    };
    search.addEventListener('input', renderList);
    const actions = element('div', styles.filterActions);
    actions.append(
      button('Select all', () => {
        for (const value of shown()) hidden.delete(value);
        renderList();
      }),
      button('Clear', () => {
        for (const value of shown()) hidden.add(value);
        renderList();
      }),
    );
    const footer = element('div', styles.filterFooter);
    footer.append(
      button('Cancel', () => this.close()),
      button(
        'OK',
        () => {
          this.close();
          options.onApply([...hidden]);
        },
        `${styles.filterButton} ${styles.filterOk}`,
      ),
    );
    menu.append(search, actions, list, footer);
    renderList();

    this.#container.append(menu);
    this.#menu = menu;
    const bounds = this.#container.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(x, bounds.width - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, bounds.height - menu.offsetHeight - 4))}px`;
    search.focus();

    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    menu.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        }
        // Keep keys (arrows, typing) away from the grid.
        event.stopPropagation();
      },
      { signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!menu.contains(event.target as Node)) this.close();
      },
      { signal, capture: true },
    );
  }

  close(restoreFocus = true) {
    if (!this.#menu) return;
    this.#listeners?.abort();
    this.#menu.remove();
    this.#menu = null;
    if (restoreFocus) this.#restoreFocus();
  }
}

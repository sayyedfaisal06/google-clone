import styles from './Grid.module.css';

export interface MenuItem {
  label: string;
  action: () => void;
}

/**
 * A small accessible menu (role="menu") opened at a point: arrow keys/Home/End move between items,
 * Enter or Space activates, Escape, Tab or clicking elsewhere closes it and returns focus.
 */
export class ContextMenu {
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

  /** Opens at (x, y) relative to the container, kept inside it. */
  open(x: number, y: number, label: string, items: MenuItem[]) {
    this.close(false);
    const menu = document.createElement('div');
    menu.className = styles.menu;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', label);
    const buttons = items.map((item) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = styles.menuItem;
      button.setAttribute('role', 'menuitem');
      button.tabIndex = -1;
      button.textContent = item.label;
      button.addEventListener('click', () => {
        this.close();
        item.action();
      });
      menu.append(button);
      return button;
    });
    this.#container.append(menu);
    this.#menu = menu;

    const bounds = this.#container.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(x, bounds.width - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(0, Math.min(y, bounds.height - menu.offsetHeight - 4))}px`;
    buttons[0]?.focus();

    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    menu.addEventListener(
      'keydown',
      (event) => {
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 }[
          event.key
        ];
        if (move !== undefined) {
          event.preventDefault();
          buttons[(move + buttons.length) % buttons.length].focus();
        } else if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          this.close();
        }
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

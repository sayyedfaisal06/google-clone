import type { IconName } from '@spreedsheet-ai/ui/icon-paths';
import styles from './Grid.module.css';
import { place } from './suggestions.ts';
import { svgIcon } from './svg-icon.ts';

/** Something the @ menu offers: a person, file, date, dropdown or rating, in a section. */
export interface SmartChipItem {
  section: string;
  label: string;
  /** Shown after the label, dimmer (e.g. "You"). */
  detail?: string;
  icon?: IconName;
  /** People show their avatar instead of an icon. */
  avatar?: { initials: string; color: string };
  pick: () => void;
}

let nextId = 0;

/**
 * The smart chips menu under the cell editor while @ is typed at the start of a cell (as in
 * Sheets): people, files, dates, dropdowns and ratings, in sections, narrowed by what follows the
 * @. Focus stays in the editor, which points at the highlighted item (aria-activedescendant).
 */
export class SmartChipMenu {
  readonly #list: HTMLElement;
  readonly #editor: HTMLElement;
  #items: SmartChipItem[] = [];
  #options: HTMLElement[] = [];
  #index = 0;
  /** The editor's own aria-controls (the function suggestions), restored when this hides. */
  #controls: string | null = null;

  constructor(container: HTMLElement, editor: HTMLElement) {
    const list = document.createElement('div');
    list.id = `smart-chips-${nextId++}`;
    list.className = styles.smartChips;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Smart chips');
    list.hidden = true;
    // Keep focus (and the caret) in the editor.
    list.addEventListener('mousedown', (event) => event.preventDefault());
    container.append(list);
    this.#list = list;
    this.#editor = editor;
  }

  get isOpen(): boolean {
    return !this.#list.hidden;
  }

  show(items: SmartChipItem[]) {
    const key = items.map((item) => `${item.section}/${item.label}`).join('|');
    if (key !== this.#items.map((item) => `${item.section}/${item.label}`).join('|')) {
      this.#index = 0;
    }
    this.#items = items;
    this.#options = [];
    const children: HTMLElement[] = [];
    let section = '';
    items.forEach((item, i) => {
      if (item.section !== section) {
        section = item.section;
        const header = document.createElement('div');
        header.className = styles.smartChipsSection;
        header.setAttribute('role', 'presentation');
        header.textContent = section;
        children.push(header);
      }
      const option = document.createElement('div');
      option.id = `${this.#list.id}-${i}`;
      option.className = styles.smartChipsOption;
      option.setAttribute('role', 'option');
      const icon = document.createElement('span');
      icon.className = styles.smartChipsIcon;
      if (item.avatar) {
        icon.textContent = item.avatar.initials;
        icon.style.background = item.avatar.color;
        icon.dataset.avatar = '';
      } else if (item.icon) icon.append(svgIcon(item.icon));
      const label = document.createElement('span');
      label.className = styles.smartChipsLabel;
      label.textContent = item.label;
      option.append(icon, label);
      if (item.detail) {
        const detail = document.createElement('span');
        detail.className = styles.smartChipsDetail;
        detail.textContent = item.detail;
        option.append(detail);
      }
      option.addEventListener('mouseenter', () => this.#highlight(i));
      option.addEventListener('click', () => item.pick());
      this.#options.push(option);
      children.push(option);
    });
    this.#list.replaceChildren(...children);
    if (this.#list.hidden) {
      this.#controls = this.#editor.getAttribute('aria-controls');
      this.#editor.setAttribute('aria-controls', this.#list.id);
    }
    this.#list.hidden = false;
    this.#editor.setAttribute('aria-expanded', 'true');
    this.#highlight(Math.min(this.#index, items.length - 1));
    this.position();
  }

  /** Moves the highlight down (1) or up (-1), wrapping around. */
  move(delta: number) {
    this.#highlight((this.#index + delta + this.#items.length) % this.#items.length);
  }

  /** Chooses the highlighted item. */
  pick() {
    this.#items[this.#index]?.pick();
  }

  position() {
    if (this.isOpen) place(this.#editor, this.#list);
  }

  hide() {
    if (!this.isOpen) return;
    this.#list.hidden = true;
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
    this.#options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    const option = this.#options[index];
    if (!option) return;
    this.#editor.setAttribute('aria-activedescendant', option.id);
    const list = this.#list;
    const bottom = option.offsetTop + option.offsetHeight;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }
}

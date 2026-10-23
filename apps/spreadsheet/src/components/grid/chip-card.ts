import styles from './Grid.module.css';
import { svgIcon } from './svg-icon.ts';

/** What a smart chip's card shows: a person, or a file with a button to open it. */
export interface ChipCardContent {
  title: string;
  detail: string;
  /** A person's avatar, or a file's icon. */
  avatar: { initials: string; color: string } | 'file';
  action?: { label: string; run: () => void };
}

/**
 * A smart chip's card, shown by the chip while it's pointed at (as Sheets' chip previews): who a
 * person is, or which file a file chip is, with a button to open it.
 */
export class ChipCard {
  readonly #container: HTMLElement;
  #card: HTMLElement | null = null;
  #key: string | null = null;

  readonly #onHover: (inside: boolean) => void;

  /** `onHover` is told when the pointer goes into or out of the card (to keep it showing). */
  constructor(container: HTMLElement, onHover: (inside: boolean) => void) {
    this.#container = container;
    this.#onHover = onHover;
  }

  /** Which chip the card is for (a key the grid chooses), or null when hidden. */
  get key(): string | null {
    return this.#key;
  }

  contains(node: Node | null): boolean {
    return !!node && !!this.#card?.contains(node);
  }

  show(key: string, content: ChipCardContent, x: number, y: number) {
    if (key === this.#key) return;
    this.hide();
    const card = document.createElement('div');
    card.className = styles.chipCard;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', content.title);
    const avatar = document.createElement('span');
    avatar.className = styles.chipCardAvatar;
    if (content.avatar === 'file') {
      avatar.dataset.file = '';
      avatar.append(svgIcon('table_view', 24));
    } else {
      avatar.textContent = content.avatar.initials;
      avatar.style.background = content.avatar.color;
    }
    const text = document.createElement('span');
    text.className = styles.chipCardText;
    const title = document.createElement('span');
    title.className = styles.chipCardTitle;
    title.textContent = content.title;
    const detail = document.createElement('span');
    detail.className = styles.chipCardDetail;
    detail.textContent = content.detail;
    text.append(title);
    if (content.detail) text.append(detail);
    card.append(avatar, text);
    if (content.action) {
      const { run, label } = content.action;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = styles.chipCardButton;
      button.textContent = label;
      button.addEventListener('click', () => {
        this.hide();
        run();
      });
      card.append(button);
    }
    card.addEventListener('pointerenter', () => this.#onHover(true));
    card.addEventListener('pointerleave', () => this.#onHover(false));
    this.#container.append(card);
    const bounds = this.#container.getBoundingClientRect();
    card.style.left = `${Math.max(0, Math.min(x, bounds.width - card.offsetWidth - 8))}px`;
    card.style.top = `${Math.max(0, Math.min(y, bounds.height - card.offsetHeight - 8))}px`;
    this.#card = card;
    this.#key = key;
  }

  hide() {
    this.#card?.remove();
    this.#card = null;
    this.#key = null;
  }
}

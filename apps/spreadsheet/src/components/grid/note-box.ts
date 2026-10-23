import styles from './Grid.module.css';

/**
 * A cell's note, shown by its cell: on hover (read only), or to write or change (Shift+F2, the cell
 * menu). Ctrl/Cmd+Enter or clicking elsewhere saves; Escape cancels.
 */
export class NoteBox {
  readonly #container: HTMLElement;
  readonly #restoreFocus: () => void;
  #box: HTMLElement | null = null;
  #listeners: AbortController | null = null;
  #editing = false;

  constructor(container: HTMLElement, restoreFocus: () => void) {
    this.#container = container;
    this.#restoreFocus = restoreFocus;
  }

  get editing(): boolean {
    return this.#editing;
  }

  /** Shows a note (read only) with its top-left at (x, y) in the container. */
  show(text: string, x: number, y: number) {
    if (this.#editing) return;
    this.hide();
    const box = this.#create(x, y);
    box.textContent = text;
    box.setAttribute('role', 'note');
  }

  /** Opens `text` for editing; `onDone` gets the new text, or `null` if cancelled. */
  edit(text: string, x: number, y: number, label: string, onDone: (text: string | null) => void) {
    this.hide();
    const box = this.#create(x, y);
    const input = document.createElement('textarea');
    input.className = styles.noteInput;
    input.value = text;
    input.setAttribute('aria-label', label);
    box.append(input);
    this.#editing = true;
    input.focus();
    input.setSelectionRange(text.length, text.length);

    let done = false;
    const finish = (result: string | null) => {
      if (done) return;
      done = true;
      this.hide(true);
      onDone(result);
    };
    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    input.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(null);
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          finish(input.value);
        }
      },
      { signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!box.contains(event.target as Node)) finish(input.value);
      },
      { signal, capture: true },
    );
  }

  hide(restoreFocus = false) {
    if (!this.#box) return;
    this.#listeners?.abort();
    this.#listeners = null;
    this.#box.remove();
    this.#box = null;
    const wasEditing = this.#editing;
    this.#editing = false;
    if (restoreFocus && wasEditing) this.#restoreFocus();
  }

  #create(x: number, y: number): HTMLElement {
    const box = document.createElement('div');
    box.className = styles.note;
    this.#container.append(box);
    this.#box = box;
    const bounds = this.#container.getBoundingClientRect();
    box.style.left = `${Math.max(0, Math.min(x, bounds.width - 230))}px`;
    box.style.top = `${Math.max(0, Math.min(y, bounds.height - 120))}px`;
    return box;
  }
}

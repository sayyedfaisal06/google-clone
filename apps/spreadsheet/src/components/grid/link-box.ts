import type { IconName } from '@spreedsheet-ai/ui/icon-paths';
import type { PagePreview } from './controller.ts';
import styles from './Grid.module.css';
import { linkTarget } from './links.ts';
import { svgIcon } from './svg-icon.ts';

/** A place in the spreadsheet the link box offers: a sheet or a named range, and its link. */
export interface LinkPlace {
  label: string;
  link: string;
  kind: 'sheet' | 'range';
}

export interface LinkBoxRequest {
  /** The cell's box in the container (px): the box opens under it, or over it without room. */
  anchor: { left: number; top: number; bottom: number };
  /** The cell's text; an empty cell's box also asks for the text to show. */
  text: string;
  /**
   * Also ask for the text to show, starting from `text`: for a link on part of the cell's text (the
   * part selected while editing, or the link's own text).
   */
  editText?: boolean;
  /** The cell's link, when editing one. */
  link: string;
  sheets: readonly LinkPlace[];
  ranges: readonly LinkPlace[];
  /** Links the cell (with `text`, for an empty cell). */
  apply(text: string, link: string): void;
  /**
   * "Select a range of cells to link": the box closes while a range is picked on the grid. Not
   * offered without it (while the cell is being edited).
   */
  pickRange?: () => void;
}

/**
 * Insert > Link, as Sheets' link box: under the cell, a field to search for or paste a link (with
 * the text to show, for an empty cell) and Apply. Under it, the spreadsheet's sheets to link to (and
 * the typed address), and "Sheets and named ranges", which lists those and "Select a range of
 * cells to link". Enter applies, Escape or clicking elsewhere closes it.
 */
export class LinkBox {
  readonly #container: HTMLElement;
  readonly #restoreFocus: () => void;
  #box: HTMLElement | null = null;
  #listeners: AbortController | null = null;

  constructor(container: HTMLElement, restoreFocus: () => void) {
    this.#container = container;
    this.#restoreFocus = restoreFocus;
  }

  get isOpen(): boolean {
    return this.#box !== null;
  }

  contains(node: Node): boolean {
    return this.#box?.contains(node) ?? false;
  }

  open(request: LinkBoxRequest) {
    this.close(false);
    const box = document.createElement('div');
    box.className = styles.linkBox;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Edit or insert link');
    this.#container.append(box);
    this.#box = box;
    this.#listeners = new AbortController();
    const { signal } = this.#listeners;

    const textField =
      request.text && !request.editText
        ? null
        : field('text_fields', 'Text', 'Anchor text', request.editText ? request.text : '');
    const linkField = field('search', 'Search or paste a link', 'Link', request.link);
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = styles.linkApply;
    apply.textContent = 'Apply';
    const suggestions = document.createElement('div');
    suggestions.className = styles.linkSuggestions;
    suggestions.setAttribute('role', 'listbox');
    suggestions.setAttribute('aria-label', 'Suggestions');
    const more = document.createElement('button');
    more.type = 'button';
    more.className = styles.linkMore;
    const moreLabel = document.createElement('span');
    moreLabel.textContent = 'Sheets and named ranges';
    more.append(moreLabel, svgIcon('arrow_forward'));

    const search = document.createElement('div');
    search.className = styles.linkSearch;
    const linkRow = document.createElement('div');
    linkRow.className = styles.linkRow;
    linkRow.append(linkField.root, apply);
    if (textField) search.append(textField.root);
    search.append(linkRow, suggestions, more);

    const pick = (link: string) => {
      const text = textField?.input.value.trim() || request.text;
      this.close();
      request.apply(text || link, link);
    };
    const submit = () => {
      const link = linkTarget(linkField.input.value);
      if (link) pick(link);
    };
    const update = () => {
      const typed = linkField.input.value.trim();
      apply.disabled = linkTarget(typed) === null;
      const query = typed.toLowerCase();
      const rows: HTMLElement[] = [];
      const link = linkTarget(typed);
      if (link && !link.startsWith('#')) {
        rows.push(suggestion('public', typed, link, () => pick(link)));
      }
      for (const place of request.sheets) {
        if (query && !place.label.toLowerCase().includes(query)) continue;
        rows.push(suggestion('tab', place.label, null, () => pick(place.link)));
      }
      suggestions.replaceChildren(...rows);
    };
    linkField.input.addEventListener('input', update, { signal });
    apply.addEventListener('click', submit, { signal });
    more.addEventListener('click', () => showPlaces(), { signal });

    // "Sheets and named ranges": back to the search, then the sheets, the named ranges and picking
    // a range on the grid.
    const showPlaces = () => {
      const places = document.createElement('div');
      places.className = styles.linkPlaces;
      const back = document.createElement('button');
      back.type = 'button';
      back.className = styles.linkBack;
      back.append(svgIcon('arrow_back'), document.createTextNode('Search'));
      back.addEventListener('click', () => {
        places.replaceWith(search);
        linkField.input.focus();
      });
      const rows: HTMLElement[] = [back];
      const section = (title: string, list: readonly LinkPlace[]) => {
        if (list.length === 0) return;
        const heading = document.createElement('div');
        heading.className = styles.linkHeading;
        heading.textContent = title;
        rows.push(heading);
        for (const place of list) {
          rows.push(
            suggestion(place.kind === 'sheet' ? 'tab' : 'grid_on', place.label, null, () =>
              pick(place.link),
            ),
          );
        }
      };
      section('Sheets', request.sheets);
      section('Named ranges', request.ranges);
      const { pickRange } = request;
      if (pickRange) {
        const divider = document.createElement('div');
        divider.className = styles.linkDivider;
        rows.push(
          divider,
          suggestion('grid_on', 'Select a range of cells to link', null, () => {
            this.close(false);
            pickRange();
          }),
        );
      }
      places.append(...rows);
      search.replaceWith(places);
      back.focus();
    };

    box.append(search);
    update();
    box.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          if (event.target === textField?.input) linkField.input.focus();
          else submit();
        }
      },
      { signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (!box.contains(event.target as Node)) this.close(false);
      },
      { signal, capture: true },
    );

    // Under the cell, or over it when there's more room there.
    const bounds = this.#container.getBoundingClientRect();
    const { anchor } = request;
    const height = box.offsetHeight;
    const below = bounds.height - anchor.bottom - 4;
    const top =
      height <= below || below >= anchor.top ? anchor.bottom + 2 : anchor.top - height - 2;
    box.style.left = `${Math.max(4, Math.min(anchor.left + 4, bounds.width - box.offsetWidth - 4))}px`;
    box.style.top = `${Math.max(4, top)}px`;
    (textField?.input ?? linkField.input).focus();
  }

  close(restoreFocus = true) {
    if (!this.#box) return;
    this.#listeners?.abort();
    this.#box.remove();
    this.#box = null;
    if (restoreFocus) this.#restoreFocus();
  }
}

/** An outlined field with an icon at its start (Sheets' GM3 text field). */
function field(icon: IconName, placeholder: string, label: string, value: string) {
  const root = document.createElement('label');
  root.className = styles.linkField;
  const input = document.createElement('input');
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  input.value = value;
  input.spellcheck = false;
  input.autocomplete = 'off';
  root.append(svgIcon(icon), input);
  return { root, input };
}

/** A suggestion: an icon, its title and (for web addresses) the address under it. */
function suggestion(icon: IconName, title: string, detail: string | null, choose: () => void) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = styles.linkSuggestion;
  row.setAttribute('role', 'option');
  const text = document.createElement('span');
  text.className = styles.linkSuggestionText;
  const main = document.createElement('span');
  main.textContent = title;
  text.append(main);
  if (detail && detail !== title) {
    const sub = document.createElement('span');
    sub.className = styles.linkSuggestionDetail;
    sub.textContent = detail;
    text.append(sub);
  }
  row.append(svgIcon(icon), text);
  row.addEventListener('click', choose);
  return row;
}

/**
 * "Select a data range" while a range to link to is picked on the grid (as Sheets asks for one):
 * the selection's address, which can be typed over, and Cancel and OK.
 */
export class RangePrompt {
  readonly #container: HTMLElement;
  #box: HTMLElement | null = null;
  #input: HTMLInputElement | null = null;

  constructor(container: HTMLElement) {
    this.#container = container;
  }

  get isOpen(): boolean {
    return this.#box !== null;
  }

  /** `done` gets the address typed or selected (OK), or null (Cancel or Escape). */
  show(value: string, done: (value: string | null) => void) {
    this.hide();
    const box = document.createElement('div');
    box.className = styles.rangePrompt;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Select a data range');
    const title = document.createElement('div');
    title.className = styles.rangePromptTitle;
    title.textContent = 'Select a data range';
    const input = document.createElement('input');
    input.className = styles.rangePromptInput;
    input.setAttribute('aria-label', 'Range');
    input.value = value;
    input.spellcheck = false;
    const buttons = document.createElement('div');
    buttons.className = styles.rangePromptButtons;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = styles.rangePromptCancel;
    cancel.textContent = 'Cancel';
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = styles.rangePromptOk;
    ok.textContent = 'OK';
    buttons.append(cancel, ok);
    box.append(title, input, buttons);
    const finish = (result: string | null) => {
      this.hide();
      done(result);
    };
    cancel.addEventListener('click', () => finish(null));
    ok.addEventListener('click', () => finish(input.value.trim()));
    box.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') finish(null);
      else if (event.key === 'Enter') finish(input.value.trim());
    });
    // Picking on the grid shouldn't move focus here.
    box.addEventListener('mousedown', (event) => {
      if (event.target !== input) event.preventDefault();
    });
    // Dragged by its title, out of the way of the cells to pick (as Sheets' is).
    title.addEventListener('pointerdown', (event) => {
      const start = {
        x: event.clientX,
        y: event.clientY,
        left: box.offsetLeft,
        top: box.offsetTop,
      };
      title.setPointerCapture(event.pointerId);
      const move = (moved: PointerEvent) => {
        box.style.left = `${start.left + moved.clientX - start.x}px`;
        box.style.top = `${Math.max(0, start.top + moved.clientY - start.y)}px`;
      };
      const up = () => {
        title.removeEventListener('pointermove', move);
        title.removeEventListener('pointerup', up);
      };
      title.addEventListener('pointermove', move);
      title.addEventListener('pointerup', up);
    });
    this.#container.append(box);
    box.style.left = `${Math.max(8, this.#container.clientWidth - box.offsetWidth - 24)}px`;
    this.#box = box;
    this.#input = input;
  }

  /** The grid's selection changed: its address replaces what's in the box. */
  update(value: string) {
    if (this.#input) this.#input.value = value;
  }

  hide() {
    this.#box?.remove();
    this.#box = null;
    this.#input = null;
  }
}

export interface LinkPreviewContent {
  link: string;
  /** What the link is to: a sheet or range here, or the web address. */
  title: string;
  /** The address under the title (none for places in this spreadsheet). */
  detail: string | null;
  internal: boolean;
  /**
   * A web page's title and icon, on their way: the title shows (with the address under it) once
   * they come.
   */
  page?: Promise<PagePreview | null>;
  open(): void;
  copy(): void;
  /** Edit and remove (none for a link a formula makes). */
  edit?: () => void;
  remove?: () => void;
}

/**
 * A link's card, by its cell while it's pointed at or selected (as Sheets' link preview): what it
 * links to, to open it, and buttons to copy, edit or remove the link.
 */
export class LinkPreview {
  readonly #container: HTMLElement;
  readonly #onHover: (inside: boolean) => void;
  #card: HTMLElement | null = null;
  #key: string | null = null;

  /** `onHover` is told when the pointer goes into or out of the card (to keep it showing). */
  constructor(container: HTMLElement, onHover: (inside: boolean) => void) {
    this.#container = container;
    this.#onHover = onHover;
  }

  /** Which cell the card is for (a key the grid chooses), or null when hidden. */
  get key(): string | null {
    return this.#key;
  }

  show(
    key: string,
    content: LinkPreviewContent,
    anchor: { left: number; top: number; bottom: number },
  ) {
    if (key === this.#key) return;
    this.hide();
    const card = document.createElement('div');
    card.className = styles.linkPreview;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Link');
    const icon = document.createElement('span');
    icon.className = styles.linkPreviewIcon;
    icon.append(svgIcon(content.internal ? 'tab' : 'public'));
    const text = document.createElement('span');
    text.className = styles.linkPreviewText;
    const title = document.createElement('a');
    title.className = styles.linkPreviewTitle;
    title.textContent = content.title;
    title.href = content.link;
    if (!content.internal) {
      title.target = '_blank';
      title.rel = 'noreferrer';
    }
    title.addEventListener('click', (event) => {
      event.preventDefault();
      this.hide();
      content.open();
    });
    text.append(title);
    if (content.detail) {
      const detail = document.createElement('span');
      detail.className = styles.linkPreviewDetail;
      detail.textContent = content.detail;
      text.append(detail);
    }
    const buttons = document.createElement('span');
    buttons.className = styles.linkPreviewButtons;
    const button = (name: IconName, label: string, run: () => void) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = styles.linkPreviewButton;
      element.setAttribute('aria-label', label);
      element.title = label;
      element.append(svgIcon(name));
      element.addEventListener('click', () => {
        this.hide();
        run();
      });
      return element;
    };
    buttons.append(button('content_copy', 'Copy link', content.copy));
    if (content.edit) buttons.append(button('edit', 'Edit link', content.edit));
    if (content.remove) buttons.append(button('link_off', 'Remove link', content.remove));
    card.append(icon, text, buttons);
    void content.page?.then((page) => {
      if (this.#card !== card || !page) return;
      if (page.icon) {
        const image = document.createElement('img');
        image.className = styles.linkPreviewFavicon;
        image.src = page.icon;
        image.alt = '';
        image.addEventListener('error', () => image.remove());
        icon.replaceChildren(image);
      }
      if (page.title) {
        title.textContent = page.title;
        const detail = document.createElement('span');
        detail.className = styles.linkPreviewDetail;
        detail.textContent = content.link;
        text.replaceChildren(title, detail);
      }
    });
    card.addEventListener('pointerenter', () => this.#onHover(true));
    card.addEventListener('pointerleave', () => this.#onHover(false));
    // Keep focus in the grid.
    card.addEventListener('mousedown', (event) => event.preventDefault());
    this.#container.append(card);
    this.#card = card;
    this.#key = key;

    // Under the cell, or over it without room; kept inside the grid on the right.
    const bounds = this.#container.getBoundingClientRect();
    const height = card.offsetHeight;
    const top =
      anchor.bottom + height + 4 <= bounds.height ? anchor.bottom + 2 : anchor.top - height - 2;
    card.style.left = `${Math.max(4, Math.min(anchor.left, bounds.width - card.offsetWidth - 4))}px`;
    card.style.top = `${Math.max(4, top)}px`;
  }

  hide() {
    this.#card?.remove();
    this.#card = null;
    this.#key = null;
  }
}

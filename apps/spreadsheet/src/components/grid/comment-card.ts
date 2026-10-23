import { colorIndex, currentUser, initials, PERSON_COLORS } from '@spreedsheet-ai/ui/user';
import type { CommentMessage, CommentThread } from './comments.ts';
import styles from './Grid.module.css';

export interface CommentCardActions {
  /** Posts a comment: the first of a new thread, or a reply. */
  post(text: string): void;
  resolve(): void;
  remove(message: CommentMessage): void;
  /** Closed from the keyboard (Escape): focus goes back to the grid. */
  close(): void;
}

const WIDTH = 280;

/**
 * A cell's comments, in a card by the cell, as in Sheets: the thread (with Resolve, and Delete for
 * your own), and a box to comment or reply (for those who may comment). Ctrl/Cmd+Enter posts;
 * Escape closes.
 */
export class CommentCard {
  readonly #container: HTMLElement;
  readonly #canComment: () => boolean;
  #card: HTMLElement | null = null;
  #messages: HTMLElement | null = null;
  #input: HTMLTextAreaElement | null = null;
  #post: HTMLButtonElement | null = null;
  #listeners: AbortController | null = null;
  #actions: CommentCardActions | null = null;
  #thread: CommentThread | undefined;
  #key: string | null = null;

  constructor(container: HTMLElement, canComment: () => boolean) {
    this.#container = container;
    this.#canComment = canComment;
  }

  /** The cell the card is open for (a key the grid chooses), or `null` when it's closed. */
  get key(): string | null {
    return this.#key;
  }

  /** A comment is being written (the card stays put while it is). */
  get composing(): boolean {
    const input = this.#input;
    return !!input && (document.activeElement === input || input.value.trim() !== '');
  }

  /** Shows the thread (or a box for the first comment) of the cell `key`; `label` names it. */
  show(
    key: string,
    thread: CommentThread | undefined,
    label: string,
    actions: CommentCardActions,
    focus: boolean,
  ) {
    if (key !== this.#key) {
      this.hide();
      this.#create(label);
      this.#key = key;
      this.#thread = undefined;
      this.#renderThread(thread);
    } else if (thread !== this.#thread) {
      this.#renderThread(thread);
    }
    this.#actions = actions;
    if (focus) this.#input?.focus();
  }

  /** Puts the card's top-left at (x, y) in the container, kept inside it. */
  place(x: number, y: number) {
    const card = this.#card;
    if (!card) return;
    const bounds = this.#container.getBoundingClientRect();
    card.style.left = `${Math.max(0, Math.min(x, bounds.width - WIDTH - 8))}px`;
    card.style.top = `${Math.max(0, Math.min(y, bounds.height - card.offsetHeight - 8))}px`;
  }

  hide() {
    this.#listeners?.abort();
    this.#listeners = null;
    this.#card?.remove();
    this.#card = this.#messages = this.#input = this.#post = null;
    this.#key = null;
    this.#thread = undefined;
  }

  #create(label: string) {
    const card = document.createElement('div');
    card.className = styles.commentCard;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', label);
    const messages = document.createElement('div');
    messages.className = styles.commentMessages;
    const input = document.createElement('textarea');
    input.className = styles.commentInput;
    input.rows = 1;
    const buttons = document.createElement('div');
    buttons.className = styles.commentButtons;
    const cancel = button('Cancel', styles.commentSecondary);
    const post = button('Comment', styles.commentPrimary);
    post.disabled = true;
    buttons.append(cancel, post);
    card.append(messages, input, buttons);
    // A viewer only reads.
    input.hidden = buttons.hidden = !this.#canComment();
    this.#container.append(card);
    this.#card = card;
    this.#messages = messages;
    this.#input = input;
    this.#post = post;

    this.#listeners = new AbortController();
    const { signal } = this.#listeners;
    const send = () => {
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      this.#sync();
      this.#actions?.post(text);
    };
    input.addEventListener('input', () => this.#sync(), { signal });
    input.addEventListener('focus', () => this.#sync(), { signal });
    input.addEventListener('blur', () => this.#sync(), { signal });
    post.addEventListener('click', send, { signal });
    cancel.addEventListener(
      'click',
      () => {
        input.value = '';
        input.blur();
        if (this.#thread) this.#sync();
        else this.#actions?.close();
      },
      { signal },
    );
    // Keys typed here aren't the grid's.
    card.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          input.value = '';
          this.#actions?.close();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          send();
        }
      },
      { signal },
    );
    // Clicking elsewhere drops a comment not posted.
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (card.contains(event.target as Node) || !input.value) return;
        input.value = '';
        this.#sync();
      },
      { signal, capture: true },
    );
  }

  #renderThread(thread: CommentThread | undefined) {
    const messages = this.#messages;
    const input = this.#input;
    if (!messages || !input) return;
    this.#thread = thread;
    const me = currentUser().id;
    messages.replaceChildren(
      ...(thread?.messages ?? []).map((message, i) => {
        const item = document.createElement('div');
        item.className = styles.commentMessage;
        const head = document.createElement('div');
        head.className = styles.commentHead;
        const avatar = document.createElement('span');
        avatar.className = styles.commentAvatar;
        avatar.style.background = PERSON_COLORS[colorIndex(message.authorId)];
        avatar.textContent = initials(message.authorName);
        avatar.setAttribute('aria-hidden', 'true');
        const who = document.createElement('div');
        who.className = styles.commentWho;
        const name = document.createElement('div');
        name.className = styles.commentAuthor;
        name.textContent = message.authorName;
        const time = document.createElement('time');
        time.className = styles.commentTime;
        time.dateTime = new Date(message.time).toISOString();
        time.textContent = formatTime(message.time);
        who.append(name, time);
        head.append(avatar, who);
        const canComment = this.#canComment();
        if (i === 0 && canComment) {
          const resolve = iconButton('✓', 'Resolve', () => this.#actions?.resolve());
          head.append(resolve);
        }
        if (message.authorId === me && canComment) {
          const label = i === 0 ? 'Delete comment thread' : 'Delete reply';
          head.append(iconButton('×', label, () => this.#actions?.remove(message)));
        }
        const text = document.createElement('div');
        text.className = styles.commentText;
        text.textContent = message.text;
        item.append(head, text);
        return item;
      }),
    );
    messages.hidden = !thread;
    input.placeholder = thread ? 'Reply' : 'Comment';
    input.setAttribute('aria-label', thread ? 'Reply' : 'Comment');
    if (this.#post) this.#post.textContent = thread ? 'Reply' : 'Comment';
    this.#sync();
  }

  /** The buttons show while writing (always, for a new thread); posting needs some text. */
  #sync() {
    const card = this.#card;
    const input = this.#input;
    if (!card || !input) return;
    card.toggleAttribute(
      'data-composing',
      !this.#thread || document.activeElement === input || input.value !== '',
    );
    if (this.#post) this.#post.disabled = input.value.trim() === '';
    // The box grows with what's typed.
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }
}

function button(text: string, className: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.textContent = text;
  return element;
}

function iconButton(text: string, label: string, onClick: () => void): HTMLButtonElement {
  const element = button(text, styles.commentIcon);
  element.setAttribute('aria-label', label);
  element.title = label;
  element.addEventListener('click', onClick);
  return element;
}

/** "10:24 AM Today", "10:24 AM Yesterday", "Oct 20" or "Oct 20, 2025", as Sheets shows times. */
export function formatTime(time: number, now = Date.now()): string {
  const date = new Date(time);
  const today = new Date(now);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(today) - day(date)) / 86_400_000);
  const clock = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return `${clock} Today`;
  if (days === 1) return `${clock} Yesterday`;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  });
}

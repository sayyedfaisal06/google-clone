/** Who is editing: a guest with a random id and a name of their choosing, kept in this browser. */
export interface User {
  id: string;
  name: string;
}

const STORAGE_KEY = 'spreedsheet-ai:user';
// Guests start as "Anonymous <animal>", as anonymous viewers are named in Sheets.
const ANIMALS = [
  'Axolotl',
  'Badger',
  'Capybara',
  'Dolphin',
  'Fox',
  'Giraffe',
  'Hedgehog',
  'Koala',
  'Lemur',
  'Narwhal',
  'Otter',
  'Penguin',
  'Quokka',
  'Raccoon',
  'Squirrel',
  'Turtle',
];

const listeners = new Set<() => void>();
let current: User | null = null;

function read(): User | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<User> | null;
    if (typeof value?.id === 'string' && typeof value.name === 'string' && value.name.trim()) {
      return { id: value.id, name: value.name };
    }
  } catch {
    // Unreadable or blocked storage: start a new guest.
  }
  return null;
}

function write(user: User) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Storage blocked: the name lasts until the page closes.
  }
}

/** This browser's guest (made on first use). */
export function currentUser(): User {
  if (!current) {
    current = read() ?? {
      id: crypto.randomUUID(),
      name: `Anonymous ${ANIMALS[Math.floor(Math.random() * ANIMALS.length)]}`,
    };
    write(current);
  }
  return current;
}

export function setUserName(name: string) {
  const trimmed = name.trim().slice(0, 100);
  if (!trimmed || trimmed === currentUser().name) return;
  current = { ...currentUser(), name: trimmed };
  write(current);
  for (const listener of listeners) listener();
}

export function subscribeUser(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Colours for people (avatars, others' selections), as Sheets gives each person one. */
export const PERSON_COLORS = [
  '#e8710a',
  '#1a73e8',
  '#d01884',
  '#188038',
  '#9334e6',
  '#c5221f',
  '#12b5cb',
  '#f9ab00',
  '#7cb342',
  '#795548',
];

/** Where an id's colour is in PERSON_COLORS (the same id always gets the same one). */
export function colorIndex(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % PERSON_COLORS.length;
  return hash;
}

/** Initials for an avatar: "Ada Lovelace" → "AL", "Anonymous Fox" → "AF". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2)
  ).toUpperCase();
}

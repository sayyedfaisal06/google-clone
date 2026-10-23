/** A person: someone signed in, as others see them. */
export interface User {
  id: string;
  name: string;
}

/** The account signed in here. */
export interface Account extends User {
  email: string;
}

const listeners = new Set<() => void>();
let current: Account | null = null;

/**
 * The account signed in here. Every page but signing in and up is shown only to someone signed in
 * (see routes/__root.tsx), so it's there wherever it's asked for.
 */
export function currentUser(): Account {
  if (!current) throw new Error('No one is signed in');
  return current;
}

/** Who is signed in here (see lib/auth.ts): on signing in, and when they change their name. */
export function setCurrentUser(user: Account) {
  current = user;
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

/** What someone a spreadsheet is shared with may do with it, as in Sheets. */
export type Role = 'viewer' | 'commenter' | 'editor';

/** Someone's access to a spreadsheet: a role it was shared with them with, or owning it. */
export type Access = Role | 'owner';

export const ROLES: readonly Role[] = ['viewer', 'commenter', 'editor'];

const RANK: Record<Access, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

/** Whether `access` allows what `needed` does (an editor may comment, the owner may edit, …). */
export function allows(access: Access, needed: Access): boolean {
  return RANK[access] >= RANK[needed];
}

/** The more of two kinds of access, either of which may be none. */
export function most(a: Access | null, b: Access | null): Access | null {
  if (!a || !b) return a ?? b;
  return RANK[a] >= RANK[b] ? a : b;
}

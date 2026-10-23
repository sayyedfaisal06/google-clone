import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import type { FormEvent, ReactNode } from 'react';
import { useId, useState } from 'react';
import { colorIndex, currentUser, initials, PERSON_COLORS } from '@spreedsheet-ai/ui/user';
import { Icon } from '@spreedsheet-ai/ui/Icon';

import { getSharing, setLinkRole, sharePerson, unsharePerson } from '../lib/spreadsheets.ts';
import type { Access, Role, Sharing } from '../lib/spreadsheets.ts';
import { Dropdown } from './Dropdown.tsx';
import type { DropdownOption } from './Dropdown.tsx';
import styles from './ShareDialog.module.css';

const ROLES: DropdownOption<Role>[] = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'commenter', label: 'Commenter' },
  { value: 'editor', label: 'Editor' },
];

/** A person's role, or taking their access away, as Sheets' menu by each person has them. */
const PERSON_CHOICES: DropdownOption<Role | 'remove'>[] = [
  ...ROLES,
  { value: 'remove', label: 'Remove access', divider: true },
];

const GENERAL_ACCESS: DropdownOption<'restricted' | 'anyone'>[] = [
  { value: 'restricted', label: 'Restricted' },
  { value: 'anyone', label: 'Anyone with the link' },
];

const LINK_TEXT: Record<Role, string> = {
  viewer: 'Anyone signed in with the link can view',
  commenter: 'Anyone signed in with the link can comment',
  editor: 'Anyone signed in with the link can edit',
};

interface ShareDialogProps {
  spreadsheetId: string;
  title: string;
  access: Access;
  onClose: () => void;
}

/**
 * Share, as Sheets' dialog: the owner adds people by email as viewers, commenters or editors,
 * changes or removes their access, and sets what anyone with the link may do ("General access").
 * Editors see who has access; viewers and commenters can only copy the link.
 */
export function ShareDialog({ spreadsheetId, title, access, onClose }: ShareDialogProps) {
  const titleId = useId();
  const queryClient = useQueryClient();
  const owner = access === 'owner';
  const canSee = owner || access === 'editor';
  const queryKey = ['sharing', spreadsheetId];
  const sharing = useQuery({
    queryKey,
    queryFn: () => getSharing(spreadsheetId),
    enabled: canSee,
  });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const change = useMutation({
    mutationFn: (run: () => Promise<Sharing>) => run(),
    // The list being loaded would come back as it was before the change.
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, data);
      setError(null);
    },
    onError: (failure) => setError(errorMessage(failure)),
  });

  function add(event: FormEvent) {
    event.preventDefault();
    const address = email.trim();
    if (!address) return;
    setEmail('');
    change.mutate(() => sharePerson(spreadsheetId, address, role), {
      onError: () => setEmail(address),
    });
  }

  function copyLink() {
    const link = `${window.location.origin}/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  const open = (dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  };
  const me = currentUser();
  const data = sharing.data;
  const link = data?.link ?? null;
  // Changes wait for the list (and for each other).
  const busy = change.isPending || !data;

  return (
    <dialog
      ref={open}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onClose}
    >
      <h2 id={titleId} className={styles.title}>
        Share “{title}”
      </h2>

      {owner && (
        <form className={styles.add} onSubmit={add}>
          <input
            className={styles.email}
            type="email"
            placeholder="Add people by email"
            aria-label="Add people by email"
            value={email}
            maxLength={254}
            onChange={(event) => setEmail(event.target.value)}
            autoFocus
          />
          <Dropdown
            label="Role for the people added"
            value={role}
            options={ROLES}
            onChange={setRole}
            align="end"
          />
          <button
            type="submit"
            className={styles.filled}
            disabled={!email.trim() || change.isPending}
          >
            Share
          </button>
        </form>
      )}
      <p className={styles.error} role="alert">
        {error ?? (sharing.isError ? 'Who has access couldn’t be loaded.' : null)}
      </p>

      {canSee ? (
        <>
          <h3 className={styles.heading}>People with access</h3>
          <ul className={styles.people} aria-label="People with access">
            {data?.owner && (
              <Person
                name={data.owner.name}
                email={data.owner.email}
                you={data.owner.email === me.email}
              >
                <span className={styles.role}>Owner</span>
              </Person>
            )}
            {data?.people.map((person) => (
              <Person
                key={person.email}
                name={person.name ?? person.email}
                email={person.email}
                you={person.email === me.email}
              >
                {owner ? (
                  <Dropdown
                    label={`Access for ${person.email}`}
                    value={person.role}
                    options={PERSON_CHOICES}
                    disabled={busy}
                    align="end"
                    onChange={(value) =>
                      change.mutate(() =>
                        value === 'remove'
                          ? unsharePerson(spreadsheetId, person.email)
                          : sharePerson(spreadsheetId, person.email, value),
                      )
                    }
                  />
                ) : (
                  <span className={styles.role}>{roleLabel(person.role)}</span>
                )}
              </Person>
            ))}
          </ul>

          <h3 className={styles.heading}>General access</h3>
          <div className={styles.general}>
            <span className={styles.generalIcon} data-public={link ? '' : undefined}>
              <Icon name={link ? 'public' : 'lock'} />
            </span>
            <div className={styles.generalText}>
              {owner ? (
                <span>
                  <Dropdown
                    label="General access"
                    value={link ? 'anyone' : 'restricted'}
                    options={GENERAL_ACCESS}
                    disabled={busy}
                    emphasis
                    onChange={(value) =>
                      change.mutate(() =>
                        setLinkRole(spreadsheetId, value === 'anyone' ? 'viewer' : null),
                      )
                    }
                  />
                </span>
              ) : (
                <span className={styles.generalTitle}>
                  {link ? 'Anyone with the link' : 'Restricted'}
                </span>
              )}
              <span className={styles.detail}>
                {link ? LINK_TEXT[link] : 'Only people with access can open with the link'}
              </span>
            </div>
            {link &&
              (owner ? (
                <Dropdown
                  label="Role for anyone with the link"
                  value={link}
                  options={ROLES}
                  disabled={busy}
                  align="end"
                  onChange={(value) => change.mutate(() => setLinkRole(spreadsheetId, value))}
                />
              ) : (
                <span className={styles.role}>{roleLabel(link)}</span>
              ))}
          </div>
        </>
      ) : (
        <p className={styles.text}>
          You can {access === 'commenter' ? 'comment on' : 'view'} this spreadsheet. Only its owner
          can change who has access.
        </p>
      )}

      <div className={styles.actions}>
        <button type="button" className={styles.outlined} onClick={copyLink}>
          <Icon name="link" />
          {copied ? 'Link copied' : 'Copy link'}
        </button>
        <button type="button" className={styles.filled} onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
}

/** A person with access: their avatar, name and email, and their access at the right. */
function Person({
  name,
  email,
  you,
  children,
}: {
  name: string;
  email: string;
  you: boolean;
  children: ReactNode;
}) {
  return (
    <li className={styles.person}>
      <span
        className={styles.avatar}
        style={{ background: PERSON_COLORS[colorIndex(email)] }}
        aria-hidden="true"
      >
        {initials(name)}
      </span>
      <span className={styles.who}>
        <span className={styles.name}>{you ? `${name} (you)` : name}</span>
        {name !== email && <span className={styles.detail}>{email}</span>}
      </span>
      {children}
    </li>
  );
}

function roleLabel(role: Role): string {
  return ROLES.find((option) => option.value === role)?.label ?? role;
}

/** What to say when a change to sharing fails: the server's reason, else that it can't be reached. */
function errorMessage(error: unknown): string {
  if (isAxiosError<{ error?: { message?: string } }>(error)) {
    const message = error.response?.data?.error?.message;
    if (message) return message;
  }
  return 'Couldn’t reach the server. Try again.';
}

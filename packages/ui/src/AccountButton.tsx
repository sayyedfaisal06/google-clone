import { useId, useRef, useState, useSyncExternalStore } from 'react';

import styles from './AccountButton.module.css';
import { rename, signOut } from './auth.ts';
import { currentUser, initials, subscribeUser } from './user.ts';

/**
 * The account signed in: its avatar, which opens a box with its email, its name (as others see it,
 * which can be changed here) and Sign out.
 */
export function AccountButton({ className }: { className: string }) {
  const user = useSyncExternalStore(subscribeUser, currentUser);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(user.name);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        aria-label={`Account: ${user.name}`}
        title={`${user.name}\n${user.email}`}
        aria-haspopup="dialog"
        popoverTarget={id}
      >
        {initials(user.name)}
      </button>
      <form
        ref={popoverRef}
        id={id}
        popover="auto"
        className={styles.popover}
        aria-label="Account"
        onToggle={(event) => {
          const anchor = buttonRef.current?.getBoundingClientRect();
          const popover = popoverRef.current;
          if (event.newState !== 'open' || !anchor || !popover) return;
          setName(currentUser().name);
          popover.style.top = `${anchor.bottom + 6}px`;
          popover.style.left = `${Math.max(8, anchor.right - popover.offsetWidth)}px`;
        }}
        onSubmit={(event) => {
          event.preventDefault();
          popoverRef.current?.hidePopover();
          if (name.trim() && name.trim() !== user.name) void rename(name.trim()).catch(() => {});
        }}
      >
        <div className={styles.email}>{user.email}</div>
        <label className={styles.field}>
          Your name, as others see it
          <input
            className={styles.input}
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className={styles.actions}>
          <button type="button" className={styles.secondary} onClick={() => void signOut()}>
            Sign out
          </button>
          <button type="submit" className={styles.primary} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </form>
    </>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { KeyboardEvent } from 'react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';

import { listVersions, loadVersion } from '../lib/spreadsheets.ts';
import type { VersionSummary } from '../lib/spreadsheets.ts';
import styles from './ConditionalFormatPanel.module.css';
import { download } from './grid/file-io.ts';
import { useWorkbook } from './grid/workbook-context.ts';
import { Workbook } from './grid/workbook.ts';
import { writeXlsx } from './grid/xlsx.ts';

/** "October 21, 10:24 AM", as Sheets lists versions. */
function versionDate(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    month: 'long',
    day: 'numeric',
    ...(new Date(time).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Version history (File > Version history), as in Sheets: versions saved every so often while
 * people edit, and ones named by someone. A version can be restored (for everyone, undoably by
 * restoring another) or downloaded as Excel; the current version can be named.
 */
export function VersionHistoryPanel() {
  const { workbook, controller, sync } = useWorkbook();
  const { title } = useSyncExternalStore(sync.subscribe, sync.getState);
  const queryClient = useQueryClient();
  const queryKey = ['spreadsheets', sync.spreadsheetId, 'versions'];
  const versions = useQuery({
    queryKey,
    queryFn: () => listVersions(sync.spreadsheetId),
    staleTime: 0,
  });
  const [name, setName] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => headingRef.current?.focus(), []);

  async function run(task: () => Promise<void>, failure: string) {
    setBusy(true);
    try {
      await task();
    } catch {
      controller.showMessage(failure);
    } finally {
      setBusy(false);
    }
  }

  const label = (version: VersionSummary) => version.name ?? versionDate(version.createdAt);

  const nameCurrent = () =>
    run(async () => {
      const trimmed = name?.trim();
      if (!trimmed) return;
      await sync.nameVersion(trimmed);
      setName(null);
      await queryClient.invalidateQueries({ queryKey });
    }, "The version couldn't be named.");

  const restore = (version: VersionSummary) =>
    run(async () => {
      workbook.restore(await loadVersion(sync.spreadsheetId, version.id));
      setConfirming(null);
      controller.showMessage(`Restored "${label(version)}".`);
    }, "The version couldn't be restored.");

  const downloadVersion = (version: VersionSummary) =>
    run(async () => {
      const snapshot = await loadVersion(sync.spreadsheetId, version.id);
      const blob = await writeXlsx(Workbook.fromSnapshot(snapshot));
      download(blob, `${title} (${label(version)}).xlsx`);
    }, "The version couldn't be downloaded.");

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (name !== null) setName(null);
    else controller.closePanel();
  }

  return (
    <aside className={styles.panel} aria-labelledby={headingId} onKeyDown={handleKeyDown}>
      <div className={styles.header}>
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
          Version history
        </h2>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Close"
          onClick={() => controller.closePanel()}
        >
          ×
        </button>
      </div>
      <div className={styles.body}>
        <ul className={styles.list}>
          <li className={styles.card} aria-current="true">
            <span className={styles.cardAuthor}>Current version</span>
            {name === null ? (
              <button type="button" className={styles.secondary} onClick={() => setName('')}>
                Name current version
              </button>
            ) : (
              <form
                className={styles.field}
                onSubmit={(event) => {
                  event.preventDefault();
                  void nameCurrent();
                }}
              >
                <input
                  className={styles.input}
                  aria-label="Version name"
                  placeholder="Name this version"
                  value={name}
                  maxLength={200}
                  autoFocus
                  onChange={(event) => setName(event.target.value)}
                />
                <div className={styles.actions}>
                  <span className={styles.spacer} />
                  <button type="button" className={styles.secondary} onClick={() => setName(null)}>
                    Cancel
                  </button>
                  <button type="submit" className={styles.primary} disabled={busy || !name.trim()}>
                    Save
                  </button>
                </div>
              </form>
            )}
          </li>
          {versions.data?.map((version) => (
            <li key={version.id} className={styles.card}>
              <span className={styles.cardWho}>
                <span className={styles.cardAuthor}>{label(version)}</span>
                <span className={styles.cardMeta}>
                  {version.name ? `${versionDate(version.createdAt)} · ` : ''}
                  {version.userName}
                </span>
              </span>
              <div className={styles.cardActions}>
                {confirming === version.id ? (
                  <>
                    <button
                      type="button"
                      className={styles.primary}
                      disabled={busy}
                      onClick={() => void restore(version)}
                    >
                      Restore this version
                    </button>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.secondary}
                      onClick={() => setConfirming(version.id)}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      className={styles.secondary}
                      disabled={busy}
                      onClick={() => void downloadVersion(version)}
                    >
                      Download .xlsx
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
        {versions.isPending && <p className={styles.empty}>Loading versions…</p>}
        {versions.isError && <p className={styles.error}>Versions couldn't be loaded.</p>}
        {versions.data?.length === 0 && (
          <p className={styles.empty}>
            Versions are saved every few minutes while people edit, and when you name one.
          </p>
        )}
      </div>
    </aside>
  );
}

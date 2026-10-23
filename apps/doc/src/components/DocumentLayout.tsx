import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { DocumentEditor } from '../editor/DocumentEditor.tsx';
import { printDocument } from '../lib/export.ts';
import { useDocument } from './document-context.ts';
import { DocumentActions, DocumentTitle } from './DocumentHeader.tsx';
import styles from './DocumentLayout.module.css';
import { Logo } from './Logo.tsx';
import { MenuBar } from './MenuBar.tsx';
import { IS_MAC } from './menus.ts';
import { Toolbar } from './Toolbar.tsx';

/** View > Show ruler, as this browser last left it (on at first, as in Docs). */
const RULER_KEY = 'spreedsheet-ai:docs-ruler';

function storedRuler(): boolean {
  try {
    return localStorage.getItem(RULER_KEY) !== 'hidden';
  } catch {
    return true;
  }
}

function storeRuler(shown: boolean) {
  try {
    localStorage.setItem(RULER_KEY, shown ? 'shown' : 'hidden');
  } catch {
    // The choice lasts until the page closes.
  }
}

/**
 * The document page, laid out as Docs: the header (logo, title, menus, people), the toolbar, then
 * the ruler and the pages. Ctrl+Shift+F (or the toolbar's arrow) hides the header, as Docs' "Hide
 * the menus" does; ⌘P prints the document and ⌘⇧C counts its words, as in Docs.
 */
export function DocumentLayout() {
  const { editor, setView, run } = useDocument();
  const [menusHidden, setMenusHidden] = useState(false);
  const [wordCount, setWordCount] = useState(false);
  const [showRuler, setShowRuler] = useState(storedRuler);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = IS_MAC ? event.metaKey : event.ctrlKey;
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === 'KeyF') {
        setMenusHidden((hidden) => !hidden);
      } else if (mod && !event.shiftKey && !event.altKey && event.code === 'KeyP') {
        void printDocument(editor.layout);
      } else if (mod && event.shiftKey && !event.altKey && event.code === 'KeyC') {
        setWordCount(true);
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    // Before the editor, which would take some of these keys.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [editor]);

  const toggleMenus = () => setMenusHidden((hidden) => !hidden);
  const toggleRuler = () => {
    storeRuler(!showRuler);
    setShowRuler(!showRuler);
  };

  return (
    <div className={styles.layout} data-menus={menusHidden ? 'hidden' : 'shown'}>
      {!menusHidden && (
        <header className={styles.header}>
          <Link to="/" className={styles.home} aria-label="Docs home" title="Docs home">
            <Logo />
          </Link>
          <div className={styles.headerMain}>
            <DocumentTitle />
            <MenuBar
              onWordCount={() => setWordCount(true)}
              onToggleMenus={toggleMenus}
              showRuler={showRuler}
              onToggleRuler={toggleRuler}
            />
          </div>
          <DocumentActions />
        </header>
      )}
      <Toolbar className={styles.toolbar} menusHidden={menusHidden} onToggleMenus={toggleMenus} />
      <main className={styles.main}>
        <DocumentEditor editor={editor} showRuler={showRuler} onView={setView} />
      </main>
      {wordCount && (
        <WordCount
          onClose={() => {
            setWordCount(false);
            run(() => {});
          }}
        />
      )}
    </div>
  );
}

/** Tools > Word count: of the selection, if there is one, and of the whole document. */
function WordCount({ onClose }: { onClose: () => void }) {
  const { editor } = useDocument();
  const { from, to } = editor.range;
  const text = editor.model.text;
  const count = (part: string) => ({
    words: part.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0,
    characters: [...part.replace(/[\n\v\f]/g, '')].length,
    nonSpace: [...part.replace(/\s/g, '')].length,
  });
  const all = count(text.slice(1, -1));
  const selected = from < to ? count(text.slice(from, to)) : null;
  const rows: [string, number, number | null][] = [
    ['Pages', editor.layout.pages.length, null],
    ['Words', all.words, selected?.words ?? null],
    ['Characters', all.characters, selected?.characters ?? null],
    ['Characters excluding spaces', all.nonSpace, selected?.nonSpace ?? null],
  ];
  return (
    <dialog
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      className={styles.dialog}
      aria-labelledby="word-count-title"
      onClose={onClose}
    >
      <h2 id="word-count-title" className={styles.dialogTitle}>
        Word count
      </h2>
      <dl className={styles.counts}>
        {rows.map(([label, total, part]) => (
          <div key={label} style={{ display: 'contents' }}>
            <dt>{label}</dt>
            <dd>
              {part === null
                ? total.toLocaleString()
                : `${part.toLocaleString()} of ${total.toLocaleString()}`}
            </dd>
          </div>
        ))}
      </dl>
      <form method="dialog" className={styles.dialogActions}>
        <button type="submit" className={styles.filledButton} autoFocus>
          OK
        </button>
      </form>
    </dialog>
  );
}

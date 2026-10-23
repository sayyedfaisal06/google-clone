import { useEffect, useRef } from 'react';

import type { GridController } from './controller.ts';
import styles from './Grid.module.css';
import { GridView } from './grid-view.ts';
import type { SheetModel } from './model.ts';

interface GridProps {
  model: SheetModel;
  /** Connects the grid to the toolbar. */
  controller?: GridController;
}

/**
 * Canvas-rendered, virtualized spreadsheet grid: only the visible cells are painted, on one canvas
 * kept under a transparent native scroll container. Interaction, editing, formulas (through the
 * model's workbook), formatting and accessibility are handled by GridView.
 */
export function Grid({ model, controller }: GridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const announcerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    const scroller = scrollerRef.current;
    const spacer = spacerRef.current;
    const controls = controlsRef.current;
    const editor = editorRef.current;
    const mirror = mirrorRef.current;
    const announcer = announcerRef.current;
    if (
      !container ||
      !canvas ||
      !overlay ||
      !scroller ||
      !spacer ||
      !controls ||
      !editor ||
      !mirror ||
      !announcer
    ) {
      return;
    }

    const view = new GridView(
      { container, canvas, overlay, scroller, spacer, controls, editor, mirror, announcer },
      model,
      controller,
    );
    return () => view.destroy();
  }, [model, controller]);

  return (
    <div ref={containerRef} className={styles.grid}>
      <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
      <div ref={overlayRef} className={styles.overlay} />
      <div ref={scrollerRef} className={styles.scroller} tabIndex={-1}>
        <div ref={spacerRef} />
      </div>
      <div ref={controlsRef} className={styles.controls} />
      <div
        ref={editorRef}
        className={styles.editor}
        role="textbox"
        tabIndex={0}
        contentEditable="plaintext-only"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        suppressContentEditableWarning
      />
      <div ref={mirrorRef} className={styles.srOnly} />
      <div ref={announcerRef} className={styles.srOnly} />
    </div>
  );
}

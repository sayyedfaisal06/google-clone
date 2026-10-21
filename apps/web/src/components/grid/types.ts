/** Colors and font read from the grid's CSS custom properties (see Grid.module.css). */
export interface GridTheme {
  background: string;
  outsideBackground: string;
  gridLine: string;
  text: string;
  headerBackground: string;
  headerText: string;
  headerLine: string;
  /** Headers of rows/columns that are partly selected. */
  headerSelectedBackground: string;
  headerSelectedText: string;
  /** Headers of whole selected rows/columns. */
  headerFullBackground: string;
  headerFullText: string;
  freezeLine: string;
  fontFamily: string;
}

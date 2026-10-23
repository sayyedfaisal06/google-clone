interface ImportMetaEnv {
  /** Where the spreadsheet app (apps/spreadsheet) is. */
  readonly VITE_SPREADSHEET_URL: string;
  /** Where the doc app (apps/doc) is. */
  readonly VITE_DOC_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

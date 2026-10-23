/** One of the suite's apps, as its launcher shows it. */
export interface SuiteApp {
  name: string;
  description: string;
  /** Where it is (from the suite's .env). */
  url: string;
  /** The colour of its icon, a page with its kind of content on it. */
  color: string;
  kind: 'sheet' | 'doc';
}

/** The apps the suite links to. */
export const APPS: readonly SuiteApp[] = [
  {
    name: 'Spreadsheet',
    description: 'Spreadsheets to work on together',
    url: import.meta.env.VITE_SPREADSHEET_URL,
    color: '#0f9d58',
    kind: 'sheet',
  },
  {
    name: 'Docs',
    description: 'Documents',
    url: import.meta.env.VITE_DOC_URL,
    color: '#4285f4',
    kind: 'doc',
  },
];

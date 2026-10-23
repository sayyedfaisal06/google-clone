interface ImportMetaEnv {
  /** Base URL of the API server (apps/server), set by each app (its .env). */
  readonly VITE_API_URL: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

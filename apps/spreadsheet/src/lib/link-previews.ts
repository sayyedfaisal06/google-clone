import { isAxiosError } from 'axios';
import { api } from '@spreedsheet-ai/ui/api';

import type { PagePreview } from '../components/grid/controller.ts';

/** Previews asked for in this session, by address, so each page is asked about once. */
const previews = new Map<string, Promise<PagePreview | null>>();

/**
 * A web page's title and icon, which the server reads from the page; null when it can't be read
 * (or the server doesn't read pages). Asked again later if the request itself failed.
 */
export function pagePreview(url: string): Promise<PagePreview | null> {
  let preview = previews.get(url);
  if (!preview) {
    preview = api
      .get<PagePreview>('/api/link-preview', { params: { url } })
      .then(({ data }) => data)
      .catch((error: unknown) => {
        const status = isAxiosError(error) ? error.response?.status : undefined;
        if (status === undefined || status === 429 || status >= 500) previews.delete(url);
        return null;
      });
    previews.set(url, preview);
  }
  return preview;
}

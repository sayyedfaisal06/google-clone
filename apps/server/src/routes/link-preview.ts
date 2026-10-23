import { Router } from 'express';

import { HttpError } from '../lib/http-error.js';
import { BlockedAddressError, pagePreview, previewUrl } from '../link-previews/page-preview.js';
import type { PagePreview } from '../link-previews/page-preview.js';

/**
 * `GET /?url=…`: a web page's title and icon, for a link's card. The server visits the page, so
 * only public http(s) addresses on the usual ports are read.
 */
export function createLinkPreviewRouter(preview: (url: URL) => Promise<PagePreview> = pagePreview) {
  const router = Router();

  router.get('/', async (req, res) => {
    const { url: text } = req.query;
    const url = typeof text === 'string' && text.length <= 2048 ? previewUrl(text) : null;
    if (!url) throw new HttpError(400, 'Expected an http(s) address as `url`', 'INVALID_URL');
    try {
      res.set('Cache-Control', 'private, max-age=3600').json(await preview(url));
    } catch (error) {
      if (!(error instanceof BlockedAddressError)) throw error;
      throw new HttpError(403, "This address can't be previewed", 'URL_NOT_ALLOWED');
    }
  });

  return router;
}

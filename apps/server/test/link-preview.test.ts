import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp, createServices } from '../src/app.js';
import type { AppServices } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  isPublicAddress,
  pagePreview,
  previewUrl,
  readPage,
} from '../src/link-previews/page-preview.js';

describe('link preview addresses', () => {
  it('only reaches public addresses', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '64:ff9b::a00:1',
      'not an address',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it('only reads http(s) on the usual ports, without a user name', () => {
    expect(previewUrl('https://example.com/a?b=c')?.href).toBe('https://example.com/a?b=c');
    expect(previewUrl('http://example.com:80/')?.href).toBe('http://example.com/');
    for (const url of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://example.com/',
      'http://user:pass@example.com/',
      'http://example.com:8080/',
      'example.com',
    ]) {
      expect(previewUrl(url), url).toBeNull();
    }
  });

  it('refuses names and literal addresses of this machine before connecting', async () => {
    await expect(pagePreview(new URL('http://127.0.0.1/'))).rejects.toThrow('not a public');
    await expect(pagePreview(new URL('http://[::1]/'))).rejects.toThrow('not a public');
    await expect(pagePreview(new URL('http://localhost/'))).rejects.toThrow('not a public');
  });
});

describe('readPage', () => {
  const url = new URL('https://example.com/docs/page');

  it('reads the title and the icon', () => {
    const page = readPage(
      `<html><head><title>
        Example &amp; Co &#8212; Docs</title>
        <link rel="apple-touch-icon" href="/touch.png">
        <link rel="shortcut icon" href="favicon.png?v=2"></head></html>`,
      url,
    );
    expect(page.title).toBe('Example & Co — Docs');
    expect(page.icon.href).toBe('https://example.com/docs/favicon.png?v=2');
  });

  it("prefers the page's og:title, and falls back to /favicon.ico", () => {
    const page = readPage(
      `<meta content='Shared title' property="og:title"><title>Tab title</title>`,
      url,
    );
    expect(page.title).toBe('Shared title');
    expect(page.icon.href).toBe('https://example.com/favicon.ico');
    expect(readPage('<p>No head</p>', url).title).toBeNull();
  });
});

describe('GET /api/link-preview', () => {
  /** A client signed in to an app with these services. */
  async function signedIn(services: Partial<AppServices> = {}) {
    const agent = request.agent(createApp(env, { ...createServices(':memory:'), ...services }));
    await agent
      .post('/api/auth/signup')
      .send({ name: 'Ada', email: 'ada@example.com', password: 'correct horse' })
      .expect(201);
    return agent;
  }

  it('returns what the page says about itself', async () => {
    const asked: string[] = [];
    const agent = await signedIn({
      pagePreview: (url) => {
        asked.push(url.href);
        return Promise.resolve({ title: 'Example', icon: null });
      },
    });
    const res = await agent.get('/api/link-preview').query({ url: 'https://example.com/' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ title: 'Example', icon: null });
    expect(asked).toEqual(['https://example.com/']);
  });

  it('is only for someone signed in', async () => {
    const res = await request(createApp(env))
      .get('/api/link-preview')
      .query({ url: 'https://example.com/' });

    expect(res.status).toBe(401);
  });

  it('rejects addresses it may not read', async () => {
    const agent = await signedIn();
    const missing = await agent.get('/api/link-preview');
    const script = await agent.get('/api/link-preview').query({ url: 'javascript:alert(1)' });
    const local = await agent.get('/api/link-preview').query({ url: 'http://127.0.0.1/admin' });

    expect(missing.status).toBe(400);
    expect(script.body.error).toMatchObject({ code: 'INVALID_URL' });
    expect(local.status).toBe(403);
    expect(local.body.error).toMatchObject({ code: 'URL_NOT_ALLOWED' });
  });

  it('is off with LINK_PREVIEWS=false', async () => {
    const res = await request(createApp({ ...env, LINK_PREVIEWS: false }))
      .get('/api/link-preview')
      .query({ url: 'https://example.com/' });

    expect(res.status).toBe(404);
  });
});

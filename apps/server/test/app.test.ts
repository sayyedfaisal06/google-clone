import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';

const app = createApp(env);

describe('app', () => {
  it('responds to health checks', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok' });
  });

  it('sets security headers and hides the framework', async () => {
    const res = await request(app).get('/health');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('allows configured CORS origins only', async () => {
    const allowed = await request(app).get('/health').set('Origin', env.CORS_ORIGINS[0]!);
    const blocked = await request(app).get('/health').set('Origin', 'https://evil.example');

    expect(allowed.headers['access-control-allow-origin']).toBe(env.CORS_ORIGINS[0]);
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('generates a request ID, or reuses an incoming one', async () => {
    const generated = await request(app).get('/health');
    const forwarded = await request(app).get('/health').set('X-Request-Id', 'abc-123');

    expect(generated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(forwarded.headers['x-request-id']).toBe('abc-123');
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('rejects malformed JSON with a 400', async () => {
    const res = await request(app)
      .post('/anything')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'entity.parse.failed' });
  });

  it('rejects bodies larger than the configured limit with a 413', async () => {
    const limited = createApp({ ...env, BODY_LIMIT: '10b' });
    const res = await request(limited)
      .post('/anything')
      .send({ text: 'x'.repeat(100) });

    expect(res.status).toBe(413);
  });

  it('rate limits clients that exceed the configured max', async () => {
    const limited = createApp({ ...env, RATE_LIMIT_MAX: 2 });

    await request(limited).get('/anything');
    await request(limited).get('/anything');
    const res = await request(limited).get('/anything');

    expect(res.status).toBe(429);
    expect(res.body.error).toMatchObject({ code: 'RATE_LIMITED' });
    expect(res.headers['ratelimit-policy']).toBeDefined();
  });

  it('does not rate limit health checks', async () => {
    const limited = createApp({ ...env, RATE_LIMIT_MAX: 1 });

    await request(limited).get('/health');
    const res = await request(limited).get('/health');

    expect(res.status).toBe(200);
  });
});

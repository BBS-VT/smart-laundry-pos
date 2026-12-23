import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyCors,
  buildWhatsPointsUrl,
  callWhatsPoints,
  getWhatsPointsConfig,
  normalizePhone,
} from './_whatspoints.js';

const baseEnv = {
  WHATSAPP_API_URL: 'https://wa.example.com/',
  WHATSAPP_USERNAME: 'admin',
  WHATSAPP_PASSWORD: 'secret',
};

function mockRes() {
  const headers = {};
  return { headers, setHeader: (k, v) => { headers[k] = v; } };
}

describe('getWhatsPointsConfig', () => {
  it('fails when URL or password is missing', () => {
    expect(getWhatsPointsConfig({}).ok).toBe(false);
    expect(getWhatsPointsConfig({ WHATSAPP_API_URL: 'https://x' }).ok).toBe(false);
  });

  it('sends Basic Auth only when no service token is configured', () => {
    const config = getWhatsPointsConfig(baseEnv);
    expect(config.ok).toBe(true);
    expect(config.baseUrl).toBe('https://wa.example.com');
    expect(config.headers.Authorization).toBe(`Basic ${Buffer.from('admin:secret').toString('base64')}`);
    expect(config.headers['CF-Access-Client-Id']).toBeUndefined();
    expect(config.usesCloudflareAccess).toBe(false);
  });

  it('adds Cloudflare Access headers when both token parts are set', () => {
    const config = getWhatsPointsConfig({
      ...baseEnv,
      CF_ACCESS_CLIENT_ID: 'id.access',
      CF_ACCESS_CLIENT_SECRET: 'shh',
    });
    expect(config.headers['CF-Access-Client-Id']).toBe('id.access');
    expect(config.headers['CF-Access-Client-Secret']).toBe('shh');
    expect(config.usesCloudflareAccess).toBe(true);
  });

  it('rejects half a service token', () => {
    const config = getWhatsPointsConfig({ ...baseEnv, CF_ACCESS_CLIENT_ID: 'id.access' });
    expect(config.ok).toBe(false);
    expect(config.error).toMatch(/CF_ACCESS_CLIENT_SECRET/);
  });
});

describe('buildWhatsPointsUrl', () => {
  it('appends the path, or keeps a base that already includes it', () => {
    expect(buildWhatsPointsUrl('https://wa.example.com', '/api/send-message')).toBe(
      'https://wa.example.com/api/send-message'
    );
    expect(buildWhatsPointsUrl('https://wa.example.com/api/send-message', '/api/send-message')).toBe(
      'https://wa.example.com/api/send-message'
    );
  });
});

describe('callWhatsPoints', () => {
  afterEach(() => vi.unstubAllGlobals());

  const config = getWhatsPointsConfig({
    ...baseEnv,
    CF_ACCESS_CLIENT_ID: 'id.access',
    CF_ACCESS_CLIENT_SECRET: 'shh',
  });

  it('sends the configured headers and does not follow redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"success":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await callWhatsPoints(config, '/api/senders', { method: 'GET' });

    expect(result).toMatchObject({ ok: true, status: 200, data: { success: true }, accessDenied: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://wa.example.com/api/senders');
    expect(init.redirect).toBe('manual');
    expect(init.headers['CF-Access-Client-Id']).toBe('id.access');
  });

  it('reports a Cloudflare Access login redirect as access denied', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'https://team.cloudflareaccess.com/' } })
      )
    );
    const result = await callWhatsPoints(config, '/api/senders', { method: 'GET' });
    expect(result.accessDenied).toBe(true);
    expect(result.ok).toBe(false);
  });

  it('reports a Cloudflare Access 403 as access denied', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('Forbidden', { status: 403, headers: { 'cf-access-domain': 'wa.example.com' } })
      )
    );
    const result = await callWhatsPoints(config, '/api/senders', { method: 'GET' });
    expect(result.accessDenied).toBe(true);
  });

  it('passes through a WhatsPoints 403 that is not from Access', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 403 })));
    const result = await callWhatsPoints(config, '/api/senders', { method: 'GET' });
    expect(result).toMatchObject({ ok: false, status: 403, accessDenied: false, raw: 'nope' });
  });
});

describe('applyCors', () => {
  it('keeps "*" when no allowlist is configured', () => {
    const res = mockRes();
    applyCors({ headers: { origin: 'https://evil.example' } }, res, {});
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*');
  });

  it('echoes only allowed origins', () => {
    const env = { WHATSAPP_ALLOWED_ORIGINS: 'https://pos.example.com, http://localhost:8080' };

    const allowed = mockRes();
    applyCors({ headers: { origin: 'http://localhost:8080' } }, allowed, env);
    expect(allowed.headers['Access-Control-Allow-Origin']).toBe('http://localhost:8080');

    const blocked = mockRes();
    applyCors({ headers: { origin: 'https://evil.example' } }, blocked, env);
    expect(blocked.headers['Access-Control-Allow-Origin']).toBeUndefined();
    expect(blocked.headers.Vary).toBe('Origin');
  });
});

describe('normalizePhone', () => {
  it('defaults to Indonesia (62)', () => {
    expect(normalizePhone('0812 3456 7890', {})).toBe('6281234567890');
  });

  it('uses WHATSAPP_DEFAULT_COUNTRY_CODE', () => {
    const env = { WHATSAPP_DEFAULT_COUNTRY_CODE: '+27' };
    expect(normalizePhone('082 123 4567', env)).toBe('27821234567');
    expect(normalizePhone('+27 82 123 4567', env)).toBe('27821234567');
  });
});

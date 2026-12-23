// Shared helpers for the Vercel functions that talk to WhatsPoints
// (api/whatsapp-send.js, api/wa-sender-register.js).
//
// The leading underscore keeps Vercel from deploying this file as its own
// function; it is only imported.
//
// WhatsPoints is expected to sit behind a Cloudflare Tunnel protected by a
// Cloudflare Access service-token policy (see docs/WHATSPOINTS_DEPLOYMENT.md).
// When CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET are set, every request
// carries the service token, so Cloudflare lets it through to the tunnel;
// anything without it is rejected at Cloudflare's edge and never reaches the
// WhatsPoints host. Basic Auth is still sent as a second layer.

/**
 * Reads the WhatsPoints connection settings from the environment.
 * Returns { ok: false, error } when required settings are missing.
 */
export function getWhatsPointsConfig(env = process.env) {
  const baseUrl = (env.WHATSAPP_API_URL || '').replace(/\/+$/, '');
  const username = env.WHATSAPP_USERNAME || 'admin';
  const password = env.WHATSAPP_PASSWORD;
  const cfClientId = env.CF_ACCESS_CLIENT_ID;
  const cfClientSecret = env.CF_ACCESS_CLIENT_SECRET;

  if (!baseUrl || !password) {
    return { ok: false, error: 'WhatsApp API configuration incomplete' };
  }

  // Half a service token is always a mistake - fail loudly rather than
  // silently sending requests Cloudflare will reject.
  if (Boolean(cfClientId) !== Boolean(cfClientSecret)) {
    return {
      ok: false,
      error: 'Cloudflare Access configuration incomplete: set both CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET',
    };
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
  if (cfClientId) {
    headers['CF-Access-Client-Id'] = cfClientId;
    headers['CF-Access-Client-Secret'] = cfClientSecret;
  }

  return { ok: true, baseUrl, headers, usesCloudflareAccess: Boolean(cfClientId) };
}

/**
 * Builds the full URL for a WhatsPoints API path. Accepts a base URL that
 * already ends in the path (older WHATSAPP_API_URL values included
 * /api/send-message).
 */
export function buildWhatsPointsUrl(baseUrl, path) {
  return baseUrl.endsWith(path) ? baseUrl : `${baseUrl}${path}`;
}

/**
 * fetch() against WhatsPoints with the configured headers and a timeout.
 *
 * Redirects are not followed: Cloudflare Access answers an unauthenticated
 * request with a 302 to its login page, which fetch would otherwise follow
 * and report as a 200 HTML page. A redirect here therefore means the service
 * token is missing or wrong, and is reported as such.
 */
export async function callWhatsPoints(config, path, { timeoutMs = 20000, ...options } = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(buildWhatsPointsUrl(config.baseUrl, path), {
      ...options,
      headers: { ...config.headers, ...options.headers },
      redirect: 'manual',
      signal: controller.signal,
    });

    if (isAccessRejection(response)) {
      return {
        ok: false,
        status: 502,
        data: null,
        raw: '',
        accessDenied: true,
      };
    }

    const raw = await response.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    return { ok: response.ok, status: response.status, data, raw, accessDenied: false };
  } finally {
    clearTimeout(timeoutId);
  }
}

function isAccessRejection(response) {
  if (response.type === 'opaqueredirect') return true;
  if (response.status >= 300 && response.status < 400) return true;
  // Access returns 403 with this header when a service token is rejected.
  return response.status === 403 && response.headers.get('cf-access-domain') !== null;
}

/** Error body for a request Cloudflare Access refused. */
export const ACCESS_DENIED_ERROR =
  'WhatsApp API rejected by Cloudflare Access - check CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET';

/**
 * Sets CORS headers. With WHATSAPP_ALLOWED_ORIGINS set (comma-separated, e.g.
 * "https://laundry.example.com,http://localhost:8080"), only those origins
 * are echoed back; without it the old "*" behaviour is kept so existing
 * deployments don't break on upgrade.
 *
 * CORS only restrains browsers. The native app (CapacitorHttp) and scripts
 * are not affected, so this is not an access control on its own.
 */
export function applyCors(req, res, env = process.env) {
  const allowed = (env.WHATSAPP_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  if (allowed.length === 0) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else {
    const origin = req.headers?.origin;
    if (origin && allowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, X-Requested-With');
}

/**
 * Normalises a phone number to international digits. The default country
 * code comes from WHATSAPP_DEFAULT_COUNTRY_CODE (e.g. "27" for South Africa),
 * falling back to "62" (Indonesia), the code the app was built with.
 * Mirrors WhatsAppClient.formatPhoneNumber in src/integrations/whatsapp/client.ts.
 */
export function normalizePhone(phoneNumber, env = process.env) {
  const defaultCountryCode = (env.WHATSAPP_DEFAULT_COUNTRY_CODE || '62').replace(/\D/g, '');
  const cleaned = String(phoneNumber || '').replace(/\D/g, '');
  if (cleaned.startsWith(defaultCountryCode)) return cleaned;
  if (cleaned.startsWith('0')) return `${defaultCountryCode}${cleaned.substring(1)}`;
  return `${defaultCountryCode}${cleaned}`;
}

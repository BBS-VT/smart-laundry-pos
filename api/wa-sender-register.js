// Vercel serverless function for WhatsApp sender registration.
// Connection settings, Cloudflare Access headers, CORS and phone
// normalisation live in api/_whatspoints.js. Proxies to the same
// WhatsPoints instance used by whatsapp-send.js.
//
// Named outside the "whatsapp-*" prefix so it isn't swallowed by the
// vite.config.ts dev proxy rule for '/api/whatsapp' (which rewrites to
// '/api' on the WhatsPoints host); this function is developed against via
// `vercel dev` instead, exercising the same code path as production.
//
// A single POST endpoint with an `action` field (rather than separate GET
// routes) so it stays outside the service worker's cache-first GET handling
// (public/sw.js), which would otherwise serve a stale "pending" status
// forever once cached.
import {
  ACCESS_DENIED_ERROR,
  applyCors,
  callWhatsPoints,
  getWhatsPointsConfig,
  normalizePhone,
} from './_whatspoints.js';

export default async function handler(req, res) {
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({
      success: false,
      error: 'Method Not Allowed. Only POST requests are supported.',
    });
  }

  const config = getWhatsPointsConfig();
  if (!config.ok) {
    return res.status(500).json({ success: false, error: config.error });
  }

  // Wraps the shared client so a Cloudflare Access rejection surfaces as a
  // clear configuration error instead of a generic upstream failure.
  const whatsPoints = async (path, options) => {
    const result = await callWhatsPoints(config, path, { timeoutMs: 20000, ...options });
    if (result.accessDenied) {
      console.error('WhatsApp sender registration:', ACCESS_DENIED_ERROR);
      throw Object.assign(new Error(ACCESS_DENIED_ERROR), { accessDenied: true });
    }
    return result;
  };

  try {
    const { action } = req.body || {};

    switch (action) {
      case 'qr': {
        const result = await whatsPoints('/api/register-sender-qr', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        if (!result.ok || !result.data) {
          return res.status(result.status || 500).json({
            success: false,
            error: 'Failed to start QR registration',
            details: result.raw,
          });
        }
        return res.status(200).json({
          success: !!result.data.success,
          session_id: result.data.session_id,
          qr_code: result.data.qr_code,
          message: result.data.message,
        });
      }

      case 'code': {
        const { phone_number: phoneNumber } = req.body || {};
        if (!phoneNumber) {
          return res.status(400).json({ success: false, error: 'phone_number is required' });
        }
        const normalized = normalizePhone(phoneNumber);
        const result = await whatsPoints('/api/register-sender-code', {
          method: 'POST',
          body: JSON.stringify({ phone_number: normalized }),
        });
        if (!result.data) {
          return res.status(result.status || 500).json({
            success: false,
            error: 'Failed to start pairing code registration',
            details: result.raw,
          });
        }
        return res.status(result.ok ? 200 : result.status).json({
          success: !!result.data.success,
          session_id: result.data.session_id,
          pairing_code: result.data.pairing_code,
          phone_number: result.data.phone_number,
          message: result.data.message,
        });
      }

      case 'status': {
        const { session_id: sessionId } = req.body || {};
        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'session_id is required' });
        }
        const result = await whatsPoints(`/api/register-sender-status/${encodeURIComponent(sessionId)}`, {
          method: 'GET',
        });
        if (!result.data) {
          return res.status(result.status || 500).json({
            success: false,
            error: 'Failed to fetch registration status',
            details: result.raw,
          });
        }
        return res.status(200).json({
          success: !!result.data.success,
          status: result.data.status,
          sender_id: result.data.sender_id,
          qr_code: result.data.qr_code,
          message: result.data.message,
        });
      }

      case 'check': {
        const { phone_number: phoneNumber } = req.body || {};
        if (!phoneNumber) {
          return res.status(400).json({ success: false, error: 'phone_number is required' });
        }
        const normalized = normalizePhone(phoneNumber);
        const result = await whatsPoints('/api/senders', { method: 'GET' });
        if (!result.ok || !result.data) {
          return res.status(result.status || 500).json({
            success: false,
            error: 'Failed to check sender status',
            details: result.raw,
          });
        }
        // Only the match is returned - the full sender list (every tenant's
        // numbers) never leaves this function.
        const senders = Array.isArray(result.data.senders) ? result.data.senders : [];
        const match = senders.find((s) => normalizePhone(s.phone_number) === normalized);
        return res.status(200).json({
          success: true,
          registered: !!match,
          sender_id: match ? match.id : null,
        });
      }

      default:
        return res.status(400).json({
          success: false,
          error: 'Invalid action. Supported: qr, code, status, check',
        });
    }
  } catch (error) {
    console.error('WhatsApp sender registration error:', error);
    if (error && error.accessDenied) {
      return res.status(502).json({ success: false, error: ACCESS_DENIED_ERROR });
    }
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    return res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout ? 'Request to WhatsApp API timed out' : 'Internal server error',
      details: error instanceof Error ? error.message : undefined,
    });
  }
}

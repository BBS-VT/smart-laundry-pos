// Vercel serverless function: proxies message sending to WhatsPoints.
// Connection settings, Cloudflare Access headers and CORS live in
// api/_whatspoints.js.
import {
  ACCESS_DENIED_ERROR,
  applyCors,
  callWhatsPoints,
  getWhatsPointsConfig,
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

  try {
    const { to, message, from } = req.body || {};

    if (!to || !message) {
      return res.status(400).json({
        success: false,
        error: 'Both "to" and "message" fields are required',
      });
    }

    const config = getWhatsPointsConfig();
    if (!config.ok) {
      return res.status(500).json({ success: false, error: config.error });
    }

    // Message text and recipient are customer data - log metadata only.
    console.log('📱 WhatsApp send request', {
      hasFrom: Boolean(from),
      viaCloudflareAccess: config.usesCloudflareAccess,
      timestamp: new Date().toISOString(),
    });

    const requestBody = { to, message };
    if (from) {
      requestBody.from = from;
    }

    const result = await callWhatsPoints(config, '/api/send-message', {
      method: 'POST',
      body: JSON.stringify(requestBody),
      timeoutMs: 20000,
    });

    if (result.accessDenied) {
      console.error('❌', ACCESS_DENIED_ERROR);
      return res.status(502).json({ success: false, error: ACCESS_DENIED_ERROR });
    }

    console.log('📥 WhatsApp API response status:', result.status);

    if (!result.ok) {
      return res.status(result.status).json({
        success: false,
        error: `WhatsApp API error: ${result.status}`,
        details: result.raw,
      });
    }

    res.status(200).json(
      result.data ?? {
        success: true,
        message: 'Message sent successfully',
        id: 'unknown',
        raw: result.raw,
      }
    );
  } catch (error) {
    console.error('❌ WhatsApp API Error:', error);
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: isTimeout ? 'Request to WhatsApp API timed out' : 'Internal server error',
      details: error instanceof Error ? error.message : undefined,
    });
  }
}

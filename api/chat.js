// Serverless Gemini API proxy (Vercel / Node.js)
// Keeps GEMINI_API_KEY 100% hidden on the server so every phone works with zero setup.

export default async function handler(req, res) {
  // CORS headers (supports both same-origin Vercel and GitHub Pages frontend if needed)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  // Health check so the frontend knows the hidden server key is active
  if (req.method === 'GET') {
    const configured = Boolean(process.env.GEMINI_API_KEY);
    return res.status(200).json({
      ok: configured,
      provider: 'gemini-proxy',
      model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      error: 'GEMINI_API_KEY is not configured in server environment variables.',
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { systemText, contents, model } = body;

    if (!Array.isArray(contents) || contents.length === 0) {
      return res.status(400).json({ error: 'Missing contents array' });
    }

    const allowedModels = new Set([
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-2.5-flash',
    ]);
    const requestedModel = allowedModels.has(model)
      ? model
      : (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');

    const candidatesToTry = [
      requestedModel,
      ...['gemini-3.5-flash-lite', 'gemini-3.5-flash'].filter((m) => m !== requestedModel),
    ];

    let lastStatus = 500;
    let lastError = 'Gemini API error';

    for (const targetModel of candidatesToTry) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;

      const upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          system_instruction: systemText ? { parts: [{ text: String(systemText).slice(0, 2000) }] } : undefined,
          contents: contents.slice(-14),
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 280,
          },
        }),
      });

      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        lastStatus = upstream.status;
        lastError = data?.error?.message || `Gemini API error (${upstream.status})`;
        // Retry next fallback model only if this model is unavailable/deprecated
        if (upstream.status === 404 || /no longer available|not found|not supported/i.test(lastError)) {
          continue;
        }
        return res.status(upstream.status).json({ error: lastError });
      }

      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('')
        .replace(/\*\*/g, '')
        .replace(/\*/g, '')
        .trim();

      if (!text) {
        return res.status(502).json({ error: 'Empty response from Gemini' });
      }

      return res.status(200).json({ ok: true, text, model: targetModel });
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Internal proxy error' });
  }
}

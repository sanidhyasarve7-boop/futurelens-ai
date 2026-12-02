module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const KEY = process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_KEY;
  if (!KEY) {
    return res.status(500).json({ error: 'OPENROUTER_API_KEY is not configured on the server. Set it in Vercel Environment Variables.' });
  }

  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const { prompt } = body;
  if (!prompt) {
    return res.status(400).json({ error: 'No prompt provided' });
  }

  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + KEY,
        'HTTP-Referer': (req.headers && req.headers.origin) || 'https://futurelens-ai.vercel.app',
        'X-Title': 'FutureLens AI'
      },
      body: JSON.stringify({
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        models: ['meta-llama/llama-3.3-70b-instruct:free', 'openrouter/free'],
        messages: [
          {
            role: 'system',
            content: 'You are a JSON API. You ONLY output raw valid JSON. Never output markdown code fences, never add text before or after the JSON object. Your entire response must start with { and end with }.'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.4,
        max_tokens: 4096
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const rawDetail = data.error && data.error.metadata && data.error.metadata.raw;
      const baseMsg = (data.error && data.error.message) ? data.error.message : 'HTTP ' + response.status;
      const errMsg = rawDetail ? `${baseMsg}: ${rawDetail}` : baseMsg;
      return res.status(response.status).json({ error: errMsg });
    }

    const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    return res.status(200).json({ content });

  } catch (e) {
    return res.status(500).json({ error: e.message || 'Server error' });
  }
}

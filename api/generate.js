const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const SYSTEM_PROMPT = 'You are a JSON API. You ONLY output raw valid JSON. Never output markdown code fences, never add text before or after the JSON object. Your entire response must start with { and end with }.';

function extractContent(data) {
  const choice = data && data.choices && data.choices[0];
  const msg = choice && choice.message;
  if (!msg) return { content: '', finishReason: choice && choice.finish_reason };

  let content = '';
  if (typeof msg.content === 'string') {
    content = msg.content;
  } else if (Array.isArray(msg.content)) {
    content = msg.content.map(part => (part && typeof part.text === 'string' ? part.text : '')).join('');
  }

  // Last-resort: some models emit JSON inside reasoning if they fail to close thinking
  if (!content.trim()) {
    const reasoningText = msg.reasoning || msg.reasoning_content || '';
    if (typeof reasoningText === 'string' && reasoningText.includes('"overview"') && reasoningText.includes('{')) {
      content = reasoningText;
    }
  }

  return { content, finishReason: choice && choice.finish_reason };
}

async function callOpenRouter({ key, model, prompt, origin, timeoutMs, useReasoningHint }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const payload = {
    model,
    provider: { sort: 'throughput' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: prompt }
    ],
    temperature: 0.4,
    max_tokens: 4096
  };
  if (useReasoningHint) {
    payload.reasoning = { effort: 'low', exclude: true };
  }

  try {
    const response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + key,
        'HTTP-Referer': origin || 'https://futurelens-ai.vercel.app',
        'X-Title': 'FutureLens AI'
      },
      body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const rawDetail = data.error && data.error.metadata && data.error.metadata.raw;
      const baseMsg = (data.error && data.error.message) ? data.error.message : 'HTTP ' + response.status;
      const errMsg = rawDetail ? `${baseMsg}: ${rawDetail}` : baseMsg;
      const err = new Error(errMsg);
      err.status = response.status;
      throw err;
    }

    const { content, finishReason } = extractContent(data);
    if (!content.trim()) {
      const usedModel = data.model || model;
      const err = new Error(`AI returned an empty response (model: ${usedModel}, finish_reason: ${finishReason || 'unknown'}).`);
      err.status = 502;
      throw err;
    }
    return content;
  } catch (e) {
    if (e && e.name === 'AbortError') {
      const err = new Error('OpenRouter request timed out.');
      err.status = 504;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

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

  const origin = req.headers && req.headers.origin;
  const attempts = [
    { model: 'meta-llama/llama-3.3-70b-instruct:free', timeoutMs: 18000, useReasoningHint: false },
    { model: 'openrouter/free', timeoutMs: 18000, useReasoningHint: true },
    { model: 'openrouter/free', timeoutMs: 18000, useReasoningHint: false }
  ];

  let lastErr = null;
  for (const attempt of attempts) {
    try {
      const content = await callOpenRouter({
        key: KEY,
        model: attempt.model,
        prompt,
        origin,
        timeoutMs: attempt.timeoutMs,
        useReasoningHint: attempt.useReasoningHint
      });
      return res.status(200).json({ content });
    } catch (e) {
      lastErr = e;
      // Do not retry on auth/bad-key errors
      if (e.status === 401 || e.status === 403) {
        return res.status(e.status).json({ error: e.message || 'Authentication failed' });
      }
    }
  }

  const status = (lastErr && lastErr.status) || 504;
  return res.status(status).json({ error: (lastErr && lastErr.message) || 'AI request timed out. Please try again.' });
}

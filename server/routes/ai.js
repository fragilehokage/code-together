const { Router } = require('express');
const { getGeminiModel, getGeminiModelCandidates } = require('../lib/gemini');

const router = Router();

const MAX_CODE_CHARS = 40_000;
const MAX_HISTORY_ITEMS = 12;
const MAX_MESSAGE_CHARS = 8_000;

function isTransientError(err) {
  const msg = err?.message || '';
  return err?.status === 503 || err?.status === 429 || /503 Service Unavailable|429 Too Many Requests|high demand/i.test(msg);
}

async function withModelFallback(fn) {
  const candidates = getGeminiModelCandidates();
  let lastErr;
  for (const modelName of candidates) {
    const model = getGeminiModel(modelName);
    if (!model) continue;
    try {
      return await fn(model);
    } catch (err) {
      lastErr = err;
      if (!isTransientError(err)) throw err;
    }
  }
  throw lastErr;
}

router.post('/chat', async (req, res) => {
  if (!getGeminiModel()) {
    return res.status(503).json({ error: 'AI not configured. Set GEMINI_API_KEY in .env' });
  }

  const { message, code, language, history } = req.body;
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'message is required' });
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return res.status(413).json({ error: `message exceeds ${MAX_MESSAGE_CHARS} characters` });
  }

  const safeCode = typeof code === 'string' ? code.slice(0, MAX_CODE_CHARS) : '';
  const safeHistory = Array.isArray(history) ? history.slice(-MAX_HISTORY_ITEMS) : [];

  try {
    const systemPrompt = `You are an expert AI coding assistant embedded in a real-time collaborative IDE.
You help developers understand, write, fix, and improve code.
${safeCode ? `\nThe developer is currently working on a ${language || 'code'} file. Here is the current code:\n\`\`\`${language || ''}\n${safeCode}\n\`\`\`` : ''}
Keep responses concise, practical, and well-formatted with code blocks where helpful.
When suggesting code fixes, provide the complete corrected snippet.`;

    const chatHistory = safeHistory
      .filter((msg) => msg && typeof msg.content === 'string')
      .map((msg) => ({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content.slice(0, MAX_MESSAGE_CHARS) }],
      }));

    const result = await withModelFallback(async (model) => {
      const chat = model.startChat({
        history: [
          { role: 'user', parts: [{ text: systemPrompt }] },
          { role: 'model', parts: [{ text: "Understood! I'm ready to help with your code. What do you need?" }] },
          ...chatHistory,
        ],
      });
      return chat.sendMessage(message);
    });

    res.json({ reply: result.response.text() });
  } catch (err) {
    console.error('❌ Gemini chat error:', err.message);
    res.status(isTransientError(err) ? 503 : 500).json({ error: err.message });
  }
});

router.post('/fix', async (req, res) => {
  if (!getGeminiModel()) {
    return res.status(503).json({ error: 'AI not configured.' });
  }

  const { code, language, error: runtimeError } = req.body;
  if (typeof code !== 'string' || !code.length) {
    return res.status(400).json({ error: 'code is required' });
  }
  if (code.length > MAX_CODE_CHARS) {
    return res.status(413).json({ error: `code exceeds ${MAX_CODE_CHARS} characters` });
  }

  try {
    const safeError = typeof runtimeError === 'string' ? runtimeError.slice(0, 2000) : '';
    const prompt = `Fix the following ${language || 'code'} code${safeError ? ` that has this error: "${safeError}"` : ''}.
Return ONLY the corrected code with no explanation, wrapped in a code block.

\`\`\`${language || ''}
${code}
\`\`\``;

    const result = await withModelFallback((model) => model.generateContent(prompt));
    const text = result.response.text();
    const codeMatch = text.match(/```(?:\w+)?\n([\s\S]*?)```/);
    const fixedCode = codeMatch ? codeMatch[1].trim() : text.trim();

    res.json({ fixedCode, explanation: text });
  } catch (err) {
    console.error('❌ Gemini fix error:', err.message);
    res.status(isTransientError(err) ? 503 : 500).json({ error: err.message });
  }
});

module.exports = router;

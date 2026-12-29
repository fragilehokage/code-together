/**
 * POST /api/run
 * Executes code via a Piston API instance (configurable with PISTON_API_URL)
 * and returns stdout/stderr.
 *
 * NOTE: As of 2026-02-15, the public emkc.org Piston /execute endpoint is
 * whitelist-only (HTTP 401). Set PISTON_API_URL in server/.env to a
 * self-hosted Piston instance (or whitelisted endpoint).
 */

const { Router } = require('express');
const axios = require('axios');
const { PISTON_API_URL } = require('../lib/config');

const router = Router();

const MAX_CODE_LENGTH = 100_000;
const MAX_STDIN_LENGTH = 20_000;

// Hardcoded fallbacks — used when the live version check fails
const FALLBACK_LANG_MAP = {
  javascript: { language: 'javascript', version: '18.15.0', ext: 'js' },
  typescript: { language: 'typescript', version: '5.0.3',   ext: 'ts' },
  python:     { language: 'python',     version: '3.10.0',  ext: 'py' },
  java:       { language: 'java',       version: '15.0.2',  ext: 'java' },
  cpp:        { language: 'c++',        version: '10.2.0',  ext: 'cpp' },
  c:          { language: 'c',          version: '10.2.0',  ext: 'c' },
  rust:       { language: 'rust',       version: '1.50.0',  ext: 'rs' },
  go:         { language: 'go',         version: '1.16.2',  ext: 'go' },
  php:        { language: 'php',        version: '8.2.3',   ext: 'php' },
  ruby:       { language: 'ruby',       version: '3.0.1',   ext: 'rb' },
};

// Maps our language identifiers → Piston language name
const LANG_NAME_MAP = {
  javascript: 'javascript',
  typescript: 'typescript',
  python:     'python',
  java:       'java',
  cpp:        'c++',
  c:          'c',
  rust:       'rust',
  go:         'go',
  php:        'php',
  ruby:       'ruby',
};

// Resolved at startup; falls back to FALLBACK_LANG_MAP on error
let PISTON_LANG_MAP = { ...FALLBACK_LANG_MAP };

async function resolvePistonVersions() {
  try {
    const { data: runtimes } = await axios.get(`${PISTON_API_URL}/runtimes`, { timeout: 8000 });

    const resolved = {};
    for (const [ourKey, pistonName] of Object.entries(LANG_NAME_MAP)) {
      const matches = runtimes
        .filter((r) => r.language === pistonName || r.aliases?.includes(pistonName))
        .sort((a, b) => {
          const parts = (v) => v.split('.').map(Number);
          const [aMaj, aMin = 0, aPat = 0] = parts(a.version);
          const [bMaj, bMin = 0, bPat = 0] = parts(b.version);
          return bMaj - aMaj || bMin - aMin || bPat - aPat;
        });

      const fallback = FALLBACK_LANG_MAP[ourKey];
      resolved[ourKey] = matches.length > 0
        ? { language: matches[0].language, version: matches[0].version, ext: fallback.ext }
        : fallback;
    }

    PISTON_LANG_MAP = resolved;
    console.log(
      `✅  Piston runtimes resolved from ${PISTON_API_URL}:`,
      Object.entries(resolved).map(([k, v]) => `${k}@${v.version}`).join(', ')
    );
  } catch (err) {
    console.warn(`⚠️  Could not fetch Piston runtimes from ${PISTON_API_URL} — using fallbacks.`, err.message);
  }
}

resolvePistonVersions();

function getEntryFilename(language, code, ext) {
  if (language === 'java') {
    const match = code.match(/public\s+class\s+([A-Za-z_]\w*)/);
    return `${match ? match[1] : 'Main'}.java`;
  }
  return `main.${ext || 'txt'}`;
}

// ── Route ─────────────────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  const { code, language, stdin } = req.body;
  if (typeof code !== 'string' || !code.length) {
    return res.status(400).json({ error: 'code is required' });
  }
  if (code.length > MAX_CODE_LENGTH) {
    return res.status(413).json({ error: `Code exceeds maximum allowed size (${MAX_CODE_LENGTH} chars).` });
  }
  if (typeof stdin === 'string' && stdin.length > MAX_STDIN_LENGTH) {
    return res.status(413).json({ error: `Input exceeds maximum allowed size (${MAX_STDIN_LENGTH} chars).` });
  }

  const langConfig = PISTON_LANG_MAP[language] || PISTON_LANG_MAP.javascript;
  const filename = getEntryFilename(langConfig.language, code, langConfig.ext);

  try {
    const response = await axios.post(
      `${PISTON_API_URL}/execute`,
      {
        language: langConfig.language,
        version: langConfig.version,
        files: [{ name: filename, content: code }],
        stdin: typeof stdin === 'string' ? stdin : '',
      },
      { timeout: 20000 }
    );

    const { run, compile } = response.data;
    res.json({
      stdout:         run?.stdout || '',
      stderr:         run?.stderr || '',
      compile_output: compile?.stderr || compile?.stdout || '',
      exit_code:      run?.code ?? 0,
      language:       langConfig.language,
      version:        langConfig.version,
    });
  } catch (err) {
    const status = err.response?.status;
    const upstreamMsg = err.response?.data?.message || err.message;
    console.error('❌ Code execution error:', status ? `HTTP ${status} - ${upstreamMsg}` : err.message);

    if (status === 401 || status === 403) {
      return res.status(503).json({
        error: 'Code execution backend rejected the request (public Piston API is whitelist-only). Configure PISTON_API_URL to a self-hosted instance.',
        details: upstreamMsg,
      });
    }

    res.status(502).json({
      error: 'Code execution service unavailable.',
      details: upstreamMsg,
    });
  }
});

module.exports = router;

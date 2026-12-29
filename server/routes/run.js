const { Router } = require('express');
const axios = require('axios');
const { PISTON_API_URL, JUDGE0_API_URL } = require('../lib/config');

const router = Router();

const MAX_CODE_LENGTH = 100_000;
const MAX_STDIN_LENGTH = 20_000;

const JUDGE0_LANG_MAP = {
  javascript: { id: 102, language: 'javascript', version: 'Node.js 22.08.0' },
  typescript: { id: 101, language: 'typescript', version: '5.6.2' },
  python:     { id: 71,  language: 'python',     version: '3.8.1' },
  java:       { id: 62,  language: 'java',       version: 'OpenJDK 13.0.1' },
  cpp:        { id: 54,  language: 'c++',        version: 'GCC 9.2.0' },
  c:          { id: 50,  language: 'c',          version: 'GCC 9.2.0' },
  rust:       { id: 108, language: 'rust',       version: '1.85.0' },
  go:         { id: 107, language: 'go',         version: '1.23.5' },
  php:        { id: 98,  language: 'php',        version: '8.3.11' },
  ruby:       { id: 72,  language: 'ruby',       version: '2.7.0' },
};

const FALLBACK_PISTON_MAP = {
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

let PISTON_LANG_MAP = { ...FALLBACK_PISTON_MAP };

async function resolvePistonVersions() {
  if (!PISTON_API_URL) return;
  try {
    const { data: runtimes } = await axios.get(`${PISTON_API_URL}/runtimes`, { timeout: 8000 });
    const resolved = {};
    for (const [ourKey, fallback] of Object.entries(FALLBACK_PISTON_MAP)) {
      const matches = runtimes
        .filter((r) => r.language === fallback.language || r.aliases?.includes(fallback.language))
        .sort((a, b) => {
          const parts = (v) => v.split('.').map(Number);
          const [aMaj, aMin = 0, aPat = 0] = parts(a.version);
          const [bMaj, bMin = 0, bPat = 0] = parts(b.version);
          return bMaj - aMaj || bMin - aMin || bPat - aPat;
        });
      resolved[ourKey] = matches.length > 0
        ? { language: matches[0].language, version: matches[0].version, ext: fallback.ext }
        : fallback;
    }
    PISTON_LANG_MAP = resolved;
    console.log(`✅  Piston runtimes resolved from ${PISTON_API_URL}`);
  } catch (err) {
    console.warn(`⚠️  Could not fetch Piston runtimes from ${PISTON_API_URL}:`, err.message);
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

async function runViaJudge0({ code, language, stdin }) {
  const langConfig = JUDGE0_LANG_MAP[language] || JUDGE0_LANG_MAP.javascript;
  const response = await axios.post(
    `${JUDGE0_API_URL}/submissions?base64_encoded=false&wait=true`,
    {
      source_code: code,
      language_id: langConfig.id,
      stdin: typeof stdin === 'string' ? stdin : '',
    },
    { timeout: 25000 }
  );

  const data = response.data || {};
  const accepted = data.status?.id === 3;
  const fallbackErr = !accepted && !data.stderr && !data.compile_output
    ? (data.message || data.status?.description || 'Execution failed')
    : '';

  return {
    stdout:         data.stdout || '',
    stderr:         data.stderr || fallbackErr,
    compile_output: data.compile_output || '',
    exit_code:      typeof data.exit_code === 'number' ? data.exit_code : (accepted ? 0 : 1),
    language:       langConfig.language,
    version:        langConfig.version,
  };
}

async function runViaPiston({ code, language, stdin }) {
  const langConfig = PISTON_LANG_MAP[language] || PISTON_LANG_MAP.javascript;
  const filename = getEntryFilename(langConfig.language, code, langConfig.ext);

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
  return {
    stdout:         run?.stdout || '',
    stderr:         run?.stderr || '',
    compile_output: compile?.stderr || compile?.stdout || '',
    exit_code:      run?.code ?? 0,
    language:       langConfig.language,
    version:        langConfig.version,
  };
}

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

  try {
    const result = PISTON_API_URL
      ? await runViaPiston({ code, language, stdin })
      : await runViaJudge0({ code, language, stdin });
    res.json(result);
  } catch (err) {
    const status = err.response?.status;
    const upstreamMsg = err.response?.data?.message || err.response?.data?.error || err.message;
    console.error('❌ Code execution error:', status ? `HTTP ${status} - ${upstreamMsg}` : err.message);

    if (status === 401 || status === 403) {
      return res.status(503).json({
        error: 'Code execution backend rejected the request. Check PISTON_API_URL or JUDGE0_API_URL.',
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

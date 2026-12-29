const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const axios = require('axios');

// Ensure config.js does not exit during unit tests and Judge0 path is active
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/collaborative_ide_test';
delete process.env.GEMINI_API_KEY;
delete process.env.PISTON_API_URL;

const healthRouter = require('../routes/health');
const aiRouter = require('../routes/ai');
const runRouter = require('../routes/run');

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/health', healthRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/run', runRouter);

  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function request(baseUrl, path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = await res.json();
  return { status: res.status, body };
}

test('GET /api/health returns ok status', async () => {
  const { server, baseUrl } = await createTestServer();
  try {
    const { status, body } = await request(baseUrl, '/api/health');
    assert.equal(status, 200);
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.ai, 'boolean');
    assert.equal(typeof body.db, 'boolean');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/ai/chat returns 503 when GEMINI_API_KEY is unset', async () => {
  const { server, baseUrl } = await createTestServer();
  try {
    const { status, body } = await request(baseUrl, '/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'Hello' }),
    });
    assert.equal(status, 503);
    assert.match(body.error, /AI not configured/i);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/run validates missing and oversized code', async () => {
  const { server, baseUrl } = await createTestServer();
  try {
    const emptyRes = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({ code: '', language: 'javascript' }),
    });
    assert.equal(emptyRes.status, 400);

    const bigRes = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({ code: 'a'.repeat(100_001), language: 'javascript' }),
    });
    assert.equal(bigRes.status, 413);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/run executes via Judge0 CE and maps 401/errors cleanly', async () => {
  const { server, baseUrl } = await createTestServer();
  const originalPost = axios.post;

  try {
    // 1. Mock Judge0 401 rejection -> 503
    axios.post = async () => {
      const err = new Error('Request failed with status code 401');
      err.response = { status: 401, data: { message: 'Unauthorized' } };
      throw err;
    };

    const rejected = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({ code: 'console.log(1)', language: 'javascript' }),
    });
    assert.equal(rejected.status, 503);
    assert.match(rejected.body.error, /rejected the request/i);

    // 2. Mock successful Judge0 submission for Python
    let capturedUrl = '';
    let capturedPayload = null;
    axios.post = async (url, payload) => {
      capturedUrl = url;
      capturedPayload = payload;
      return {
        data: {
          status: { id: 3, description: 'Accepted' },
          stdout: '42\n',
          stderr: null,
          compile_output: null,
          exit_code: 0,
        },
      };
    };

    const ok = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({
        code: 'print(42)',
        language: 'python',
      }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.stdout, '42\n');
    assert.equal(ok.body.exit_code, 0);
    assert.match(capturedUrl, /\/submissions\?base64_encoded=false&wait=true$/);
    assert.equal(capturedPayload.language_id, 71);
  } finally {
    axios.post = originalPost;
    await new Promise((r) => server.close(r));
  }
});

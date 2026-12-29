const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const axios = require('axios');

// Ensure config.js does not exit during unit tests
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/collaborative_ide_test';
delete process.env.GEMINI_API_KEY;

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

test('POST /api/run maps Piston 401 to 503 and passes Java class filename on success', async () => {
  const { server, baseUrl } = await createTestServer();
  const originalPost = axios.post;

  try {
    // 1. Mock Piston 401 whitelist rejection
    axios.post = async () => {
      const err = new Error('Request failed with status code 401');
      err.response = { status: 401, data: { message: 'Whitelist only' } };
      throw err;
    };

    const rejected = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({ code: 'console.log(1)', language: 'javascript' }),
    });
    assert.equal(rejected.status, 503);
    assert.match(rejected.body.error, /whitelist-only/i);

    // 2. Mock successful Java execution and verify filename matches public class
    let capturedPayload = null;
    axios.post = async (_url, payload) => {
      capturedPayload = payload;
      return {
        data: {
          run: { stdout: 'Hello\n', stderr: '', code: 0 },
          compile: { stdout: '', stderr: '' },
        },
      };
    };

    const ok = await request(baseUrl, '/api/run', {
      method: 'POST',
      body: JSON.stringify({
        code: 'public class DemoApp { public static void main(String[] a) {} }',
        language: 'java',
      }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.stdout, 'Hello\n');
    assert.equal(ok.body.exit_code, 0);
    assert.equal(capturedPayload.files[0].name, 'DemoApp.java');
  } finally {
    axios.post = originalPost;
    await new Promise((r) => server.close(r));
  }
});

require('dotenv').config();

const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const WebSocket = require('ws');

const rateLimit = require('express-rate-limit');

const { PORT, IS_PRODUCTION, ALLOWED_ORIGINS } = require('./lib/config');
const { connectToMongoDB, closeConnection } = require('./lib/db');
const { getGeminiModel } = require('./lib/gemini');
const { setupWebSocket, flushAllRooms } = require('./lib/websocket');

const healthRouter = require('./routes/health');
const aiRouter = require('./routes/ai');
const runRouter = require('./routes/run');

const app = express();
app.set('trust proxy', 1);

app.use(
  cors((req, callback) => {
    const origin = req.header('Origin');
    if (!origin) {
      return callback(null, { origin: true, credentials: true });
    }
    const normalizedOrigin = origin.replace(/\/+$/, '');
    const sameOrigin = `${req.protocol}://${req.get('host')}`;
    const allowed = normalizedOrigin === sameOrigin || ALLOWED_ORIGINS.includes(normalizedOrigin);
    callback(null, { origin: allowed, credentials: allowed });
  })
);
app.use(express.json({ limit: '2mb' }));

const runLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many code execution requests — please wait a moment.' },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many AI requests — please wait a moment.' },
});

app.use('/api/health', healthRouter);
app.use('/api/ai', aiLimiter, aiRouter);
app.use('/api/run', runLimiter, runRouter);

if (IS_PRODUCTION) {
  const clientDist = path.join(__dirname, '..', 'client', 'dist');

  app.use(express.static(clientDist, { index: false }));

  app.use((req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/ws') ||
      req.path.match(/\.(js|css|png|jpg|jpeg|svg|ico|json|woff|woff2|ttf|map)$/)
    ) {
      return next();
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });
setupWebSocket(wss);

async function shutdown(signal) {
  console.log(`\n${signal} received — shutting down gracefully...`);

  await flushAllRooms();

  wss.clients.forEach((client) => client.close());
  wss.close();
  server.close(async () => {
    await closeConnection();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

async function start() {
  await connectToMongoDB();

  server.listen(PORT, () => {
    console.log(`🚀  Server running on http://localhost:${PORT}`);
    console.log(`🔌  WebSocket path: ws://localhost:${PORT}/ws`);
    console.log(`🤖  AI endpoint: http://localhost:${PORT}/api/ai/chat`);
    console.log(`▶️   Run endpoint: http://localhost:${PORT}/api/run`);
    console.log(`🌍  Environment: ${IS_PRODUCTION ? 'production' : 'development'}`);
    if (IS_PRODUCTION) console.log('📦  Serving client build from client/dist');
    console.log(getGeminiModel() ? '✨  Gemini AI: ACTIVE' : '⚠️   Gemini AI: DISABLED');
  });
}

start().catch((err) => {
  console.error('❌  Failed to start server:', err.message);
  process.exit(1);
});

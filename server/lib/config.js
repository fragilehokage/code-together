const PORT = Number(process.env.PORT) || 4050;
const MONGO_URI = process.env.MONGO_URI;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
const PISTON_API_URL = (process.env.PISTON_API_URL || '').replace(/\/+$/, '');
const JUDGE0_API_URL = (process.env.JUDGE0_API_URL || 'https://ce.judge0.com').replace(/\/+$/, '');
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const DB_NAME = process.env.MONGO_DB_NAME || 'collaborative_ide';
const COLLECTION_NAME = 'documents';

const DEFAULT_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:4173',
  `http://localhost:${PORT}`,
];

const ALLOWED_ORIGINS = process.env.CLIENT_ORIGIN
  ? process.env.CLIENT_ORIGIN.split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean)
  : DEFAULT_ORIGINS;

if (!MONGO_URI || MONGO_URI.includes('<username>') || MONGO_URI.includes('<password>')) {
  console.error('❌  MONGO_URI is not configured.');
  console.error('    Copy server/.env.example to server/.env and set your MongoDB connection string.');
  process.exit(1);
}

if (!GEMINI_API_KEY || GEMINI_API_KEY === 'your_gemini_api_key_here') {
  console.warn('⚠️  GEMINI_API_KEY not set — AI features will be disabled.');
}

module.exports = {
  PORT,
  MONGO_URI,
  GEMINI_API_KEY,
  GEMINI_MODEL,
  PISTON_API_URL,
  JUDGE0_API_URL,
  NODE_ENV,
  IS_PRODUCTION,
  DB_NAME,
  COLLECTION_NAME,
  ALLOWED_ORIGINS,
};

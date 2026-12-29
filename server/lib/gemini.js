const { GoogleGenerativeAI } = require('@google/generative-ai');
const { GEMINI_API_KEY, GEMINI_MODEL } = require('./config');

let genAI = null;
let primaryModel = null;

if (GEMINI_API_KEY && GEMINI_API_KEY !== 'your_gemini_api_key_here') {
  genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
  primaryModel = genAI.getGenerativeModel({ model: GEMINI_MODEL });
}

function getGeminiModel(modelName) {
  if (!genAI) return null;
  if (!modelName || modelName === GEMINI_MODEL) return primaryModel;
  return genAI.getGenerativeModel({ model: modelName });
}

function getGeminiModelCandidates() {
  const candidates = [GEMINI_MODEL, 'gemini-flash-latest', 'gemini-3.1-flash-lite'];
  return [...new Set(candidates)];
}

module.exports = { getGeminiModel, getGeminiModelCandidates };

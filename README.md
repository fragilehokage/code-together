# Collaborative IDE

Real-time collaborative code editor built with React, Monaco Editor, Yjs, Express, WebSockets, MongoDB, Google Gemini, and Judge0 CE.

## Features

- **Real-time collaboration** via Yjs CRDTs and WebSockets (`/ws?room=<name>`)
- **Multi-file workspace** with create, rename, delete, and live file tree sync
- **Live presence** with collaborator list and colored remote cursors
- **Code execution** for JavaScript, TypeScript, Python, Java, C, C++, Rust, Go, PHP, and Ruby (via Judge0 CE, or self-hosted Piston)
- **AI Assistant** for code Q&A and one-click file fixes (Google Gemini)
- **MongoDB persistence** per room with debounced writes and graceful shutdown flush
- **Editor preferences & tools**: light/dark theme, font size, word wrap, minimap, and network latency/packet-loss simulation

## Project Structure

```
client/   React + Vite + Monaco + Yjs frontend
server/   Express 5 + ws + MongoDB + Gemini + Judge0/Piston backend
```

In production, Express serves the built frontend from `client/dist` on the same port as the API and WebSocket server.

## Prerequisites

- **Node.js 18+**
- **MongoDB Atlas** cluster (or compatible MongoDB instance)
- **Gemini API key** *(optional, for AI Assistant)*

## Local Development

### 1. Install dependencies

```bash
npm install
npm run install:all
```

### 2. Configure environment

```bash
cp server/.env.example server/.env
cp client/.env.example client/.env.development
```

Edit `server/.env`:

| Variable | Required | Default | Description |
|---|---|---|---|
| `MONGO_URI` | Yes | — | MongoDB connection string (include `/collaborative_ide` db name) |
| `MONGO_DB_NAME` | No | `collaborative_ide` | Override database name |
| `GEMINI_API_KEY` | No | — | Google AI Studio key for AI chat and fix |
| `GEMINI_MODEL` | No | `gemini-3.8-flash` | Primary Gemini model (falls back automatically on `503`/`429`) |
| `JUDGE0_API_URL` | No | `https://ce.judge0.com` | Judge0 CE endpoint for code execution |
| `PISTON_API_URL` | No | — | Optional self-hosted Piston URL (overrides Judge0 when set) |
| `PORT` | No | `4050` | HTTP & WebSocket server port |
| `CLIENT_ORIGIN` | No | localhost defaults | Comma-separated allowed CORS origins |

### 3. Run in development

Start the backend and frontend in two terminals:

```bash
npm run dev:server
npm run dev:client
```

Open [http://localhost:5173](http://localhost:5173), join a room, and open the same URL in another tab to test live collaboration.

## Scripts

| Command | Description |
|---|---|
| `npm run build` | Build production frontend into `client/dist` |
| `npm start` | Start production server (serves `client/dist` + API + WS) |
| `npm test` | Run server API route tests |
| `npm run lint --prefix client` | Run ESLint on the frontend |

## Docker Deployment

```bash
cp .env.example .env
# Fill in MONGO_URI, GEMINI_API_KEY, and CLIENT_ORIGIN in .env
docker compose up -d --build
```

The app will be available at [http://localhost:4050](http://localhost:4050). Stop with `docker compose down`.

## Deploy to Render

1. Push this repository to GitHub.
2. Create a **Web Service** on [Render](https://render.com) (using the included `render.yaml` and `Dockerfile`).
3. Set the environment variables in Render:
   - `MONGO_URI` — MongoDB Atlas connection string (ensure Render/Atlas Network Access allows `0.0.0.0/0`)
   - `GEMINI_API_KEY` — Google AI Studio API key *(optional)*
   - `CLIENT_ORIGIN` — your Render URL (e.g. `https://your-app.onrender.com`)
4. Deploy. Render builds the multi-stage Docker image and checks `/api/health`.

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/health` | Server, database, and AI status |
| `POST` | `/api/ai/chat` | AI coding assistant |
| `POST` | `/api/ai/fix` | Auto-fix active file |
| `POST` | `/api/run` | Execute code (Judge0 CE or Piston) |
| `WS` | `/ws?room=<name>` | Yjs document & awareness sync |

## Security Notes

- Never commit `.env` files (already in `.gitignore`).
- Rooms have no authentication by default; anyone with a room URL can join.

## License

ISC

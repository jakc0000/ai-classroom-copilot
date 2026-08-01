# AI Classroom Copilot

[中文文档](docs/README.zh-CN.md)

AI Classroom Copilot is a web MVP for live classroom translation and learning support.

The first version runs as a single Node.js server:

- Browser app for lesson sessions, microphone capture, live transcript/translation, chat, and summaries.
- Node backend for REST APIs, WebSocket audio streaming, OpenAI calls, context handling, and persistence.
- Local SQLite storage for classroom sessions, transcripts, summaries, chat, and board snapshots.

## Quick Start

```bash
npm install
cp .env.example .env
npm start
```

Open `http://localhost:3000`.

Without `OPENAI_API_KEY`, the app runs in demo mode and returns sample transcript/translation/chat data so the UI and session flow can be tested.


## Configuration

Copy `.env.example` to `.env`, then set a strong login password and session secret.
API keys are optional: without an OpenAI key, the app starts in demo mode.

Run the smoke tests with:

```bash
npm run test:smoke
```

## MVP Flow

1. Click **Start Lesson**.
2. Click **Start Mic** and allow microphone access.
3. Speak English.
4. The page displays teacher English transcript and Chinese translation.
5. Ask questions in AI Chat.
6. Click **End Lesson** to generate a Chinese lesson summary.

## Current API

- `POST /api/sessions`
- `GET /api/sessions/:id`
- `POST /api/sessions/:id/end`
- `GET /api/sessions/:id/summary`
- `POST /api/chat`
- `POST /api/sessions/:id/uploads`
- `GET /api/health`
- `WebSocket /ws/session/:id/audio`

## Storage

The formal local database is SQLite and is configured with `DATABASE_PATH`.
For production, point `DATABASE_PATH` at a persistent directory outside the repository:

```env
DATABASE_PATH=/var/lib/ai-classroom-copilot/classroom.sqlite
```

For local development, the fallback default remains `./data/classroom.sqlite`. If an older `.env` still
points at `./data/classroom.json`, the app automatically uses the matching `./data/classroom.sqlite`
file and treats the JSON file as a one-time legacy import source.

Core tables:

- `lesson_sessions`
- `transcript_chunks`
- `translation_chunks`
- `chat_messages`
- `summaries`
- `board_snapshots`

Later phases can replace the storage wrapper with PostgreSQL and Prisma while keeping service boundaries similar.

## Notes

- Browser audio is sent through `MediaRecorder` as small chunks.
- The backend sends each audio chunk to the ASR service, then translates the transcript into Chinese.
- AI chat uses the latest lesson context, defaulting to the most recent 15 minutes.
- PDF, PPT, and image upload endpoints are placeholders for the next OCR/RAG phase.

## License

MIT

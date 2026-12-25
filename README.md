<div align="center">
  <img src="frontend/public/footage-flow.png" alt="FootageFlow Logo" width="68" />
  <h1>FootageFlow</h1>
  <p>An AI-powered workspace for uploading videos, searching what was said inside them, and stitching stories together.</p>
  <p><a href="https://footageflow.voidaditya.in">Live App</a> · <em>Currently under active development</em></p>
</div>

---

> **Note:** This project is still under active development — things may change or break as features are refined.

## Features

- **Cloud Uploads** — Upload videos to Cloudinary with staged progress tracking and background processing.
- **Auto Transcription** — Generates timestamped multilingual transcripts using Groq Whisper with Deepgram fallback.
- **Moment Search** — Search titles, tags, and spoken words, then jump straight to the exact timestamp.
- **Readable Transcripts** — Preview lines under the video or open the full transcript with search highlighting and `.txt` / `.srt` / `.vtt` export.
- **AI Stories** — Turn one or multiple videos into a written story or a stitched MP4 using Gemini and FFmpeg.
- **Retryable Rendering** — Tracks real rendering states and lets you retry failed video renders without re-running AI planning.
- **Auth & Feedback** — Firebase Auth (Google & Email/Password) with owner-scoped data and a built-in feedback form.

## Tech Stack

- **Frontend:** React, Vite, TypeScript, Tailwind CSS, Framer Motion
- **Backend:** Node.js, Express, Prisma, PostgreSQL (Neon)
- **Media & AI:** Cloudinary, FFmpeg, Google Gemini, Groq Whisper, Deepgram
- **Auth & Email:** Firebase Auth, JWT, EmailJS
- **Hosting:** Vercel & Render

---

<p align="center">
  <img src="frontend/public/FootageFlow.png" alt="FootageFlow Preview" width="95%" />
</p>

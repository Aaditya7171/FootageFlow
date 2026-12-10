# FootageFlow - AI-Powered Video Management Platform

Transform your videos with artificial intelligence. FootageFlow is a cutting-edge video management platform that uses advanced AI to transcribe, analyze, and create compelling stories from your video content.

 **Live Demo**: https://footage-flow-zeta.vercel.app

![FootageFlow Interface](frontend/public/footage-flow.png)

## Tech Stack

### Backend
- Node.js with Express.js
- PostgreSQL (Neon.tech)
- Prisma ORM
- Google OAuth2 + JWT
- Cloudinary for video storage
- OpenAI GPT-4, Whisper
- Google Cloud Vision API
- AssemblyAI

### Frontend
- React 18 with TypeScript and Vite
- Tailwind CSS
- Framer Motion
- React Router
- Axios

## Quick Start

### Prerequisites
- Node.js 24.x and its bundled npm
- Modern web browser (Chrome, Firefox, Safari, Edge)

### Frontend

Run `npm ci` and `npm run dev` from `frontend/`. Vite serves the app on port `5173` and proxies `/api` to the backend on port `5175` by default. Set `API_PROXY_TARGET` in `frontend/.env.local` if your backend uses a different origin.

Use `VITE_FIREBASE_*` for the Firebase web configuration. For Vercel, set the root directory to `frontend` and configure `VITE_API_URL` with the deployed backend origin alongside the Firebase settings. `npm run build` type-checks the app and writes the production bundle to `frontend/dist/`.

## API Endpoints

### Authentication
- `GET /auth/google` - Initiate Google OAuth
- `GET /auth/google/callback` - OAuth callback
- `POST /auth/logout` - Logout user
- `GET /auth/me` - Get current user info

### Videos
- `GET /api/videos` - Get user videos with tags
- `GET /api/videos/:id` - Get single video details
- `PUT /api/videos/:id` - Update video metadata
- `DELETE /api/videos/:id` - Delete video and related data
- `GET /api/videos/search?query=...` - Basic video search

### Upload
- `POST /api/upload` - Upload video (triggers AI processing)
- `GET /api/upload/status/:videoId` - Get upload status

### AI Processing
- `POST /api/ai/transcribe/:videoId` - Start transcription
- `POST /api/ai/analyze/:videoId` - Start vision analysis
- `POST /api/ai/process/:videoId` - Start both transcription and vision
- `GET /api/ai/status/:videoId` - Get processing status
- `GET /api/ai/search?query=...&type=...` - Enhanced AI search
- `GET /api/ai/tags/stats` - Get tag statistics

### Stories
- `POST /api/stories/generate` - Generate new story
- `GET /api/stories` - Get user stories
- `GET /api/stories/:id` - Get single story
- `DELETE /api/stories/:id` - Delete story
- `GET /api/stories/:id/status` - Get story generation status
- `POST /api/stories/:id/regenerate` - Regenerate story
- `GET /api/stories/suggestions/prompts` - Get story prompt suggestions

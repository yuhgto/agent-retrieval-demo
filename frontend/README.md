# Agent Retrieval Demo

A Next.js demo app for comparing retrieval-powered movie agents. The main experience, Ask Al, uses LangChain, Anthropic, Shaped retrieval tools, and PostHog tracing to answer movie questions with structured search and filtering.

## Features

- Smart movie assistant at `/` with lexical search, cast search, description search, and structured filters.
- Naive baseline assistant at `/naive` with semantic description search only.
- Shaped API integration for MovieLens retrieval.
- PostHog AI tracing for agent and tool execution.
- Tailwind-based responsive chat UI with light and dark themes.

## Getting Started

Install dependencies:

```bash
npm install
```

Create a local environment file named `.env.local`:

```bash
touch .env.local
```

Add the required values:

```bash
ANTHROPIC_API_KEY=your_anthropic_api_key
SHAPED_API_KEY=your_shaped_api_key
POSTHOG_API_KEY=your_posthog_project_api_key
POSTHOG_HOST=https://us.i.posthog.com
```

Run the development server:

```bash
npm run dev
```

Open `http://localhost:3000`.

## Scripts

- `npm run dev` starts the local Next.js development server.
- `npm run build` creates a production build.
- `npm run start` serves the production build.
- `npm run lint` runs ESLint.
- `npm run deploy` deploys to Vercel production.

## Notes

Local secrets belong in `.env.local`. Environment files are ignored by git via `.env*`.
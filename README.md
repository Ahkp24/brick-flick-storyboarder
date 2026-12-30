# Brick-Flick AI Storyboarder

Minimal LEGO stop-motion storyboard generator powered by Gemini via a zero-dependency Vercel Serverless Function.

## Deploy in 3 Steps

1. **Push to GitHub** — Create a new repo and push these files (`public/index.html`, `api/storyboard.js`, `vercel.json`, `README.md`).
2. **Import in Vercel** — Go to [vercel.com/new](https://vercel.com/new), import the repo, and click **Deploy** (no build command or npm install needed).
3. **Add `GEMINI_API_KEY` & Redeploy** — In Vercel Project Settings → **Environment Variables**, add `GEMINI_API_KEY` with your Google AI Studio key (optional: `GEMINI_MODEL`, defaults to `gemini-2.5-flash`), then trigger a redeploy.

## Security Tip

In Vercel Project Settings → **Firewall**, add a rate-limit rule on `/api/storyboard` (for example, 10 requests per minute per IP) to protect your Gemini API quota.

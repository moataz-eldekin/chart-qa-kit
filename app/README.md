# Chart Q&A app

The Next.js app for the [Chart Q&A Kit](../README.md).

## Setup

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open http://localhost:3000. Without a Sully key the app runs in **demo mode**: the 8 sample record files replay a recorded live run (the read, and the answer to each of their 8 sample questions), and no Sully request is sent. OCR still runs, locally. Your own questions need keys.

| Variable | What it does |
|---|---|
| `SULLY_ACCOUNT_ID`, `SULLY_API_KEY` | Your Sully API credentials from [dashboard.api.sully.ai](https://dashboard.api.sully.ai). Leave the key empty for demo mode. |
| `SULLY_API_BASE_URL` | `https://api.sully.ai` |
| `SESSION_SECRET` | Signs the session cookie. Use `openssl rand -hex 32`. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The admin account created on first run. |

How many facts each question sends (all of them up to 250, else the closest 250), the answer length (6 sentences at most), the rule M1 answers by, the synonyms the fact match uses, the gap length (60 days) and the findings that must not change between documents are in [`config/qa-rules.json`](config/qa-rules.json). The organization name printed on the transcript is in [`config/clinic.json`](config/clinic.json). Both are written for this kit; have a clinician review them.

## Logins

| Role | Default login | Can do |
|---|---|---|
| Admin | `admin@example.com` / `change-me` | Manage provider accounts, view every chart and its questions (read only) |
| Provider | `dr.rivera@example.com` / `change-me` | Add record files, read them, ask questions, remove questions, print the transcript |

Change both passwords before anyone else can reach the app.

## Where things are

| Path | What it is |
|---|---|
| `lib/pages.ts` | PDF text layer, OCR for scans (tesseract.js), TIFF and image pages, pasted text, blank pages, and repeated pages (fax and copy stamps left out when comparing) |
| `lib/extract.ts` | Read: the Text to JSON schema (page headers; facts with their page and exact words) and the chunks of pages |
| `lib/facts.ts` | Read: quotes checked on their page, header dates that must be written on the page, pages about another patient, text addressed to an AI, merged facts, month-only dates, denied history |
| `lib/events.ts` | Read: the visits (documents joined into one visit; pharmacy and log pages split per date) and missing records |
| `lib/flags.ts` | Read: conflicts (denied history, doses, stopped medicines, allergies, left and right, restrictions, stable findings), gaps in care, missing records, undated visits |
| `lib/answer.ts` | Ask: which facts to send, the M1 prompt, the answer JSON, cites limited to the facts sent, conflict pointers, the flags an answer touches |
| `lib/checks.ts` | Ask: plain-code checks on every sentence of an answer |
| `lib/pipeline.ts` | The read (once per chart) and the ask (once per question): the one rewrite, and the last pass that removes a sentence still failing a check |
| `app/(print)/transcript/[id]` | The printable questions and answers |
| `scripts/eval.py` | The live eval against `test-data/charts/*/questions.json` |
| `scripts/make-scans.mjs` | Renders each sample's scanned page as an image |

Records are stored as JSON under `data/` (gitignored). Use a real database before real patient data.

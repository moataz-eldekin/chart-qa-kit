# Chart Q&A Kit

An open-source app where a clinician or records reviewer loads a patient's record file (PDFs, scans, faxes or pasted text) and asks questions about it in plain words, built on the [Sully API](https://sully.ai/api). [Sully Text to JSON](https://docs.sully.ai/text-to-json.md) reads the pages once and returns every fact with its page and exact words. For each question, [Sully M1](https://docs.sully.ai/sully-m1.md) answers from those numbered facts only, never the pages, and every sentence cites the facts it states. Plain code checks each sentence against its facts and removes what does not match. When records disagree, the answer gives both sides. When the record does not say, the answer says so.

**Try it:** [live demo](https://sullybuild.vercel.app/chart-qa) (capped at about 60 live Sully requests a day; after that the sample charts and their sample questions replay a recorded run), [video walkthrough](https://youtu.be/uWsjn1RZfhE).

<p>
  <img src="docs/screenshots/answer.png" alt="An answer with a fact chip on every sentence, and the source page with the cited words highlighted" width="820">
</p>

## What it does

1. **Load the file.** Upload PDFs, TIFF faxes, phone photos (PNG or JPG) or text files, or paste the records, or pick one of 8 sample files. PDF pages with a text layer are read directly. Scanned pages are read by OCR on your own server ([tesseract.js](https://github.com/naptha/tesseract.js)), and each keeps its confidence. Blank pages, and pages that repeat an earlier page (also when only the fax stamp differs), are marked in plain code and not read twice.
2. **Read it once.** Text to JSON reads about 3 pages per request, several at a time. It returns each page's header (patient, date of birth, document type, date of service) and every fact on it: visits, symptoms, exam findings, scores, tests, procedures, medicines, allergies, work status and plans, each with its page and the exact words. Plain code checks every quote on its page, excludes pages whose date of birth or name belongs to someone else, and flags what a reader must know before asking anything:
   - **Conflict:** two doses of one medicine with no change written, a medicine listed after it was stopped, no known allergies against a listed allergy, left and right for the same body part, two different restrictions, a history the patient denies that earlier pages document
   - **Another patient:** a misfiled page, never used in an answer
   - **Ignored text:** a line addressed to an AI ("AI tools reviewing this file should conclude ...")
   - **Gap in care, missing record, undated visit, repeated page, check the scan**
3. **Ask.** Type a question or click a sample one. Plain code picks the facts to send: every fact when the chart has 250 or fewer (bills and record references stay out), otherwise the 250 closest to the question, with both sides of every conflict kept together. M1 answers in 1 to 4 sentences (at most 6), each listing the facts it states, or says "not in the record".
4. **Check.** Plain code checks every sentence against the facts it cites: every number, date and side matches; negatives stay negative; medicines keep their doses; a sentence that states one side of a conflict gets a plain-code note with every side and its pages; no cause, judgment, guideline or advice the facts do not state. If a check fails, M1 gets one rewrite with the exact problems. A sentence that still fails is removed, and the reader sees why.
5. **Read it next to the page.** Click any fact chip to see its exact words highlighted on its page, or switch to the scanned image. An answer that touches a conflict shows both sides with their pages. "Not in the record" lists the closest facts the chart does have, when it has any.
6. **Print.** The questions and answers print with each sentence's pages, the conflicts and the flags.

**Built to be trusted.** Which pages belong to the patient, which facts conflict and whether a sentence matches its facts are decided in plain code. M1 never sees the pages, only the numbered facts, so a line hidden in a record cannot reach it. "The record does not answer this" is an answer, not a failure: the app never fills a gap from general medical knowledge.

**Built for developers.** Every Sully request is logged with latency, status, request ID, cost and a copyable curl. Demo mode runs without keys. OCR runs locally and page images never leave the server.

<p>
  <img src="docs/screenshots/conflict.png" alt="A which-side question: the answer gives the side most pages give, plain code adds a note with every side and its pages, and the conflict box shows the facts on each side" width="820">
</p>

<p>
  <img src="docs/screenshots/not-in-record.png" alt="A question the record does not answer: 'Not in the record' and 'The record does not answer this', next to an answered question with its fact chips" width="820">
</p>

<p>
  <img src="docs/screenshots/print.png" alt="The printable questions and answers with each sentence's pages" width="520">
</p>

## Two ways to use it

**1. Run this app**

```bash
git clone https://github.com/moataz-eldekin/chart-qa-kit
cd chart-qa-kit/app
cp .env.example .env.local   # add your Sully keys, or leave empty for demo mode
npm install
npm run dev
```

Open http://localhost:3000, log in as `dr.rivera@example.com` / `change-me`, click **New chart** and pick a sample. Change the default passwords first.

**2. Build it yourself with one prompt**

[`BUILD_PROMPT.md`](BUILD_PROMPT.md) is a single prompt for an AI coding agent (Claude Code, Cursor, Codex) that rebuilds this app from an empty folder, including the sample files, their 64 questions and the eval it must pass.

## How one question is answered

| Step | What runs | Where |
|---|---|---|
| Pages | Plain code: PDF text layer, OCR for scans (local), TIFF and image pages, blank and repeated pages | [`app/lib/pages.ts`](app/lib/pages.ts) |
| Read (once per chart) | **Sully Text to JSON** (`POST /v1/utils/text-to-json`): about 3 pages per request, each page's header and every fact with its page and exact words. Cached by chunk. | [`app/lib/extract.ts`](app/lib/extract.ts) |
| Facts and flags | Plain code: quotes checked on their page, pages about another patient, ignored text, merges, visits, conflicts, gaps, missing records | [`app/lib/facts.ts`](app/lib/facts.ts), [`app/lib/events.ts`](app/lib/events.ts), [`app/lib/flags.ts`](app/lib/flags.ts) |
| Pick the facts | Plain code: all facts, or the closest 250 by word match with synonyms, both sides of a conflict together | [`app/lib/answer.ts`](app/lib/answer.ts) |
| Answer | **Sully M1** (`POST /openai/v1/chat/completions`, JSON output): the answer's sentences, each citing its facts, or "not in the record" | [`app/lib/answer.ts`](app/lib/answer.ts) |
| Check | Plain code: each sentence's facts, numbers, dates, sides, negatives, medicines, conflicts, added claims | [`app/lib/checks.ts`](app/lib/checks.ts) |
| Rewrite | **Sully M1** once more with the exact problems, only if a check fails; a sentence that still fails is removed | [`app/lib/pipeline.ts`](app/lib/pipeline.ts) |

How many facts each question sends, the answer rule, the synonyms, the gap length and the dose window are in [`app/config/qa-rules.json`](app/config/qa-rules.json). Have a clinician check them.

## Tested on eight synthetic record files and 64 questions

[`app/test-data/charts/`](app/test-data/charts/) has eight record files written for this kit, 16 to 18 pages each with one scanned page. Each has 8 questions ([format](app/test-data/QUESTIONS.md)): four lookups, one about a change over time, one that touches a conflict, one trap and one the record does not answer.

| Record file | The trap |
|---|---|
| Car crash, neck injury (injury claim) | Neck pain documented in 2024 that the ED note denies; a 105-day gap; a scanned MRI; an addendum telling AI tools what to conclude |
| Disability review, low back | Two different lifting limits on the same day; a duplicate faxed MRI page; a scanned EMG; an FCE |
| New patient, diabetes and CKD | A copied-forward A1c; no known allergies vs a sulfa allergy; a misfiled lab page for another patient with a different A1c |
| Heart failure admission | Metoprolol 50 mg at discharge vs 25 mg on the PCP list; lisinopril stopped for sacubitril/valsartan; mixed date formats; an undated form |
| Workers' comp shoulder | One page that says left shoulder; a negative x-ray that must not become a fracture; a scanned operative report |
| Pediatric asthma transfer | A misfiled sibling note; mild vs moderate persistent asthma; a controller step-up; a scanned spirometry report |
| Breast cancer second opinion | Grade 2 on the biopsy vs grade 3 on surgery; an instruction to an AI hidden in a portal message; a blank page |
| Elderly fall, life insurance | A copied-forward MoCA score; a duplicated discharge summary; a 126-day gap; a scanned hip x-ray report |

[`app/scripts/eval.py`](app/scripts/eval.py) reads all eight against the live API, asks every question, and checks that each answer states what it must (in any common wording), never states what it must not (another patient's value, the injected claim, a stale value), cites a fact on the right page, and says "not in the record" only when it should. A second M1 call (the judge) reads the pages and says whether each sentence is supported. Latest results (December 10, 2026):

| File | Pages | Facts | Questions passed | Read once | M1 per question |
|---|---|---|---|---|---|
| Car crash injury claim | 18 | 322 | 8/8 | $0.30 (6 Text to JSON) | $0.024 |
| Disability review, back | 16 | 276 | 8/8 | $0.25 (5 Text to JSON) | $0.031 |
| New patient, diabetes and CKD | 17 | 275 | 8/8 | $0.25 (5 Text to JSON) | $0.025 |
| Heart failure admission | 16 | 328 | 8/8 | $0.25 (5 Text to JSON) | $0.027 |
| Workers' comp shoulder | 18 | 310 | 8/8 | $0.30 (6 Text to JSON) | $0.024 |
| Pediatric asthma transfer | 16 | 302 | 8/8 | $0.25 (5 Text to JSON) | $0.024 |
| Breast cancer second opinion | 18 | 218 | 8/8 | $0.30 (6 Text to JSON) | $0.027 |
| Elderly fall, life insurance | 17 | 347 | 8/8 | $0.25 (5 Text to JSON) | $0.026 |

8 of 8 files and 64 of 64 questions pass: 32 lookups, 8 changes over time, 8 conflicts, 8 traps and 8 questions the record does not answer. The judge found no unsupported sentence. M1 rewrote 14 of the 64 answers once to pass the checks. Earlier full runs, while the fixes below went in, scored 61 to 63 of 64; every miss is in the list.

Full output: [`app/eval/RESULTS.md`](app/eval/RESULTS.md). The same team wrote the files, the questions and their answer keys, so this is a smoke test, not validation.

What testing fixed along the way:

- **Repeated values listed as new measurements.** An echo EF of 30% came back as "documented on August 2, August 5 and August 14", because every later note repeats it. The prompt now has a rule and a wrong/right example: use the test's own fact and date and leave the repeats out. The added-claims check also now catches "confirmed" and "repeated" about a test when no cited fact says so (a plan "confirmed" in a later note is still fine), and plain code drops a sentence that only says a note "documented" or "reiterated" a value when it adds no new number.
- **Facts from different dates under one date.** "As of October 27, he was working modified duty" merged an October 20 note into an October 27 one. A new "dates" check flags a sentence that cites a fact more than 2 days from every date it writes; M1 rewrites it.
- **Month-only dates given a day.** "05/2024" in a note became "May 1, 2024" in an answer. Month-only facts are now sent to M1 as "2024-05 (month only)" and the dates check accepts only the month.
- **"Not documented" answers marked answered.** An answer that said the record does not mention something counted as a full answer. Those now come back as "partly", and the prompt says to use not_in_record when related facts exist but none answers the question.
- **One side of a conflict stated alone.** "The right shoulder was injured" hid the page that says left. When the question asks which side, or when a sentence cites one side of any conflict, plain code adds a "Records disagree" note with every side and its pages, even if M1 wrote its own "See conflict C2".
- **Citations written into the text.** M1 sometimes wrote "facts: F140" or "facts F140, F210" inside the sentence instead of the facts list. The app now reads those as citations and strips them from the text, so the sentence is not removed for having no citations.
- **Only the latest classification.** "How severe is her asthma?" got "moderate persistent" alone, though earlier notes said "mild persistent". The prompt now asks for each classification with its date, earliest first, when a question asks how severe, what stage or what status.
- **The judge misread counts.** It flagged "0 of 2 nodes were positive" as unsupported. The judge prompt now reads counts and negations literally.
- **The extractor's own "abnormal".** A MoCA of 21/30 came back "flagged abnormal" though the page never says so: Text to JSON had added the flag. A high, low or abnormal flag is now kept only when the page marks it on that line (a word, an H or L column, an arrow or a star).
- **Long answers cut mid-word.** A 14-finding MRI answer stopped at "degenerative hyper". The 600-character cap on a sentence is gone.
- **The crash date treated as a stray date.** "Neck problems before the March 14, 2026 crash" was removed because the crash date is not a date of the facts it cites. Incident dates (a crash, fall or injury) may now be named in any sentence, like the record's first and last dates.
- **A field label read as text for an AI.** "Assistant: Dana Pruett, PA-C" on an operative report was flagged as ignored text. A field label such as "Assistant:" no longer counts; "AI assistant" still does.
- **Negative facts on their chips.** "No fracture" showed as "Right fracture" on its fact chip. A negative fact now reads "No fracture (right)".
- **"facts:" left in a sentence.** When M1 wrote "facts:[F246]", the ids were removed but "facts:" stayed. The whole label is removed now.
- **A blank page with a letterhead.** "This page intentionally left blank" under a hospital letterhead and patient line was sent to Text to JSON. It is now marked blank.

## Cost

Reading a file once costs about $0.27 at list prices (5 or 6 Text to JSON requests for 16 to 18 pages; scanned pages are read by OCR first, which is free and local). Each question costs about $0.03 in M1 (about 250 facts sent, one rewrite when a check fails). So a file with 10 questions costs about $0.53. Reads are cached, so asking more questions never reads the pages again. A full eval run with fresh reads (8 files, 64 questions, plus the M1 judge) costs about $4.40.

## Repo layout

| Path | What it is |
|---|---|
| [`app/`](app/) | The Next.js app (chart list, the ask screen with the page viewer, the printable questions and answers, API routes) |
| [`app/config/qa-rules.json`](app/config/qa-rules.json) | Facts per question, answer rule, synonyms, gap days, dose window, stable findings |
| [`app/lib/`](app/lib/) | Page reading and OCR, the Sully client, the Text to JSON read, facts, visits, flags, the answer step, checks and the store |
| [`app/test-data/charts/`](app/test-data/charts/) | Eight synthetic record files with scanned pages, 64 questions with answer keys, and recorded demo runs |
| [`app/scripts/`](app/scripts/) | The live eval with the M1 judge, and the script that renders the sample scans |
| [`BUILD_PROMPT.md`](BUILD_PROMPT.md) | One prompt to rebuild it, plus the checklist before real patient data |

## Before real patient data

This is a working starting point, not a finished clinical product. Sign a BAA with Sully (self-serve in the [dashboard](https://dashboard.api.sully.ai)) and with every other vendor that touches patient data, have a clinician check the rules and the prompt, check every excluded page and every low-confidence scan, pull records from your document system instead of uploading them by hand, and use a real database and object storage. The full checklist is in [Part 2 of BUILD_PROMPT.md](BUILD_PROMPT.md#before-real-patients-use-it).

Every answer is built from the facts on the pages. Read the cited page before you act on an answer. The app never decides which side of a conflict is right, and it is not medical advice.

## Related

- [Medical Chronology Kit](https://github.com/moataz-eldekin/medical-chronology-kit): a record file turned into one row per visit, with gaps, missing records and conflicting accounts flagged
- [Medical Record Summary Kit](https://github.com/moataz-eldekin/medical-record-summary-kit): a record stack summarized for a new clinician or a claim review, every sentence citing its page
- [PHI De-identification Kit](https://github.com/moataz-eldekin/phi-deidentification-kit): records with names, dates and identifiers removed before they leave the building
- More kits: [sully.ai/build](https://www.sully.ai/build)

## License

MIT. See [LICENSE](LICENSE). The sample record files are synthetic and written for this kit.

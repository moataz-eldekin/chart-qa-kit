/**
 * The whole pipeline for one chart:
 *   1. pages were read at upload (PDF text layer, or OCR for scans); blank and repeated pages are marked
 *   2. READ, once per chart: Sully Text to JSON reads the pages in chunks: page headers and every fact
 *      with its page and quote (each chunk cached by a hash of its text)
 *   3. plain code checks every quote on its page, drops pages about another patient, merges the
 *      same fact across pages, builds the visits, and flags conflicts, gaps in care, missing records
 *      and undated pages
 *   4. ASK, once per question: plain code picks the facts; Sully M1 answers from them only, citing
 *      fact ids; plain-code checks; one rewrite if a check fails; a sentence that still fails is removed
 *
 * Never reads the same chart twice at once, and never retries a billable request.
 */
import { datesIn, rewritableIssues, runChecks } from "./checks";
import { asSection, callAnswer, closestFacts, flagsFor, markConflicts, questionKey, questionMessage, rewriteMessage, selectFacts, systemPrompt, validateAnswer, answerRequest, type AnswerContext } from "./answer";
import { isDemoMode, PARALLEL_CHUNKS } from "./config";
import { daysBetween } from "./dates";
import { toAppError } from "./errors";
import { buildFacts, factText } from "./facts";
import { chartKey, chunkPages, extractChunk, FACTS_SCHEMA, type Chunk } from "./extract";
import { findFlags } from "./flags";
import { buildEvents, scoresOf } from "./events";
import { demoResults } from "./samples";
import { demoCall, SullyError, TEXT_TO_JSON_PATH, type ChatMessage } from "./sully";
import { getChart, updateChart } from "./store";
import type { Answer, AnswerStatus, ApiCall, Chart, ChartFacts, Fact, Flag } from "./types";

const STALE_MS = 10 * 60_000;

export type RunHooks = {
  /** Called before each billable call. Return false to stop (for example a daily cap). */
  allowCall?: () => Promise<boolean>;
};

/** A friendly error the ask route returns as is. */
/** Words that say the record does not show something. */
const NOT_SHOWN = /\b(?:records?|facts?|chart|notes?)\s+(?:does|do)\s+not\s+(?:document|show|mention|state|record|include|contain|say)|\bno\s+(?:record|documentation|mention)\s+of\b|\bnot\s+(?:documented|recorded|mentioned)\s+in\s+the\s+record/i;

export class AskError extends Error {
  status: number;
  title: string;
  constructor(title: string, message: string, status = 409) {
    super(message);
    this.title = title;
    this.status = status;
  }
}

function allower(demo: boolean, hooks: RunHooks) {
  const state = { limited: false };
  const allow = async () => {
    if (demo) return false;
    if (!hooks.allowCall) return true;
    const ok = await hooks.allowCall();
    if (!ok) state.limited = true;
    return ok;
  };
  return { allow, state };
}

// ---------- Read ----------

/** Marks the read as running. Returns false if a read is already in progress. */
export async function claimRead(id: string): Promise<boolean> {
  let claimed = false;
  await updateChart(id, (c) => {
    const running = c.read.status === "running" && c.read.startedAt && Date.now() - new Date(c.read.startedAt).getTime() < STALE_MS;
    if (running) return;
    c.read = { ...c.read, status: "running", startedAt: new Date().toISOString(), finishedAt: undefined, error: undefined, progress: "Reading the pages" };
    claimed = true;
  });
  return claimed;
}

export async function runRead(id: string, hooks: RunHooks = {}): Promise<Chart | undefined> {
  const start = await getChart(id);
  if (!start) return undefined;
  const demo = isDemoMode();
  const recorded = await demoResults(start.sample);
  const calls: ApiCall[] = [];
  const { allow, state } = allower(demo, hooks);

  try {
    // Read the pages, chunk by chunk. Cached chunks cost nothing.
    const chunks = chunkPages(start.pages);
    const cache: Record<string, unknown> = { ...(start.facts?.chunks ?? {}) };
    const todo = chunks.filter((c) => cache[c.key] === undefined);
    let doneCount = chunks.length - todo.length;
    const progress = async () => updateChart(id, (c) => void (c.read.progress = `Reading the pages: ${doneCount} of ${chunks.length} part${chunks.length === 1 ? "" : "s"} done`));
    if (todo.length) await progress();

    const readOne = async (chunk: Chunk) => {
      const body = { text: chunk.text, schema: FACTS_SCHEMA };
      const rec = recorded?.chunks[chunk.key] ?? recorded?.chunks[chunk.pages.join(",")];
      if (await allow()) {
        try {
          const r = await extractChunk(chunk);
          cache[chunk.key] = r.raw;
          calls.push(r.call);
        } catch (err) {
          if (err instanceof SullyError) calls.push(err.call);
          throw err;
        }
      } else if (rec !== undefined) {
        cache[chunk.key] = rec;
        calls.push(recordedCall(chunk.label, body, rec, TEXT_TO_JSON_PATH, demo));
      } else if (state.limited) {
        throw limitError();
      } else {
        cache[chunk.key] = { pages: [], facts: [] };
        const call = demoCall(chunk.label, body, { data: {} }, TEXT_TO_JSON_PATH);
        call.note = "Demo mode: no recorded run for these pages, so no facts were pulled out. Add your Sully keys to read them.";
        calls.push(call);
      }
      doneCount++;
      await progress();
    };
    // A few chunks at a time. A failed chunk stops the run; the chunks already read stay cached.
    let failure: unknown;
    for (let i = 0; i < todo.length; i += PARALLEL_CHUNKS) {
      const results = await Promise.allSettled(todo.slice(i, i + PARALLEL_CHUNKS).map(readOne));
      failure = results.find((r) => r.status === "rejected")?.reason;
      if (failure) break;
    }
    if (todo.length) {
      await updateChart(id, (c) => {
        c.facts = { ...(c.facts ?? { facts: [], flags: [], key: "", at: "" }), chunks: { ...cache } };
        c.calls.push(...calls.splice(0));
      });
    }
    if (failure) throw failure;

    // Plain code: pages, facts, merges, visits, flags, scores.
    const fresh = (await getChart(id))!;
    const built = buildFacts(fresh, chunks.map((c) => ({ pages: c.pages, raw: cache[c.key] })));
    const events = buildEvents(built.pages, built.facts);
    const flags = findFlags(built.facts, built.pages, built.injectionPages, undefined, events, false);
    const scores = scoresOf(built.facts, events);
    const facts: ChartFacts = { facts: built.facts, flags, events, scores, key: chartKey(chunks), chunks: pruneCache(cache, chunks), at: new Date().toISOString() };
    const changed = fresh.facts?.key !== facts.key;
    return await updateChart(id, (c) => {
      c.pages = built.pages;
      c.facts = facts;
      // Fact ids change when the pages change, so earlier answers would point to the wrong facts.
      if (changed && c.answers.length) c.answers = [];
      c.read = {
        status: "done",
        startedAt: c.read.startedAt,
        finishedAt: new Date().toISOString(),
        result: { facts: built.facts.length, flags: flags.length, usable: built.pages.filter((p) => p.status === "ok").length, excluded: built.pages.filter((p) => p.status !== "ok").length },
      };
      c.calls.push(...calls.splice(0));
    });
  } catch (err) {
    return await updateChart(id, (c) => {
      c.read = { ...c.read, status: "error", finishedAt: new Date().toISOString(), progress: undefined, error: toAppError(err) };
      c.calls.push(...calls.splice(0));
      if (err instanceof SullyError && !c.calls.some((x) => x.id === err.call.id)) c.calls.push(err.call);
    });
  }
}

// ---------- Ask ----------

export const MAX_QUESTION_CHARS = 400;

/** Answers one question from the chart's facts. Throws AskError (shown as is) or SullyError. */
export async function askQuestion(id: string, question: string, askedBy: string, hooks: RunHooks = {}): Promise<{ chart: Chart; answer: Answer }> {
  const t0 = Date.now();
  const chart = await getChart(id);
  if (!chart) throw new AskError("Not found", "This chart does not exist.", 404);
  const q = question.replace(/\s+/g, " ").trim();
  if (q.length < 3) throw new AskError("Ask a question", "Type a question about the record.", 400);
  if (q.length > MAX_QUESTION_CHARS) throw new AskError("Too long", `Keep the question under ${MAX_QUESTION_CHARS} characters.`, 400);
  if (chart.read.status !== "done" || !chart.facts) throw new AskError("Read the pages first", "The chart has not been read yet. Read the pages, then ask.");
  if (!chart.facts.facts.length) throw new AskError("No facts", "Reading the pages found no facts, so there is nothing to answer from. Check the pages.");

  const demo = isDemoMode();
  const recorded = await demoResults(chart.sample);
  const replay = recorded?.answers[questionKey(q)];
  const calls: ApiCall[] = [];
  const { allow, state } = allower(demo, hooks);

  const facts = chart.facts.facts;
  const flags = chart.facts.flags;
  const { sent, scores } = selectFacts(q, facts, flags);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt() },
    { role: "user", content: questionMessage(q, sent, flags, context(chart)) },
  ];
  // The record's first and last dates, and the incident date (the crash, fall or injury), may be named anywhere as reference points.
  const incident = facts.filter((f) => f.type === "incident").flatMap((f) => [f.date, ...datesIn(factText(f))]).filter((d): d is string => typeof d === "string" && d.length === 10);
  const span = [...recordSpan(chart).filter((d): d is string => Boolean(d)), ...new Set(incident)];
  const check = (sentences: Answer["sentences"], dropped: Answer["dropped"]) => runChecks({ sections: asSection(sentences), dropped, ages: ages(chart), span }, facts, flags);

  /** fill = the last attempt: a sentence that still fails a check is removed (and listed), never shown. */
  const evaluate = (raw: unknown, fill = false) => {
    const v = validateAnswer(raw, sent);
    const dropped = [...v.dropped];
    let sentences = v.status === "not_in_record" ? [] : v.sentences;
    if (fill) {
      // Removing one sentence can leave another failing, so repeat a few times. A one-sided conflict is
      // not removed: plain code adds a note with every side (markConflicts), and the conflict card shows them too.
      for (let round = 0; round < 4; round++) {
        const failing = new Map<string, string>();
        for (const i of check(sentences, dropped).issues) if (i.sentenceId && !i.keep && !["quotes", "cited", "conflicts"].includes(i.check) && !failing.has(i.sentenceId)) failing.set(i.sentenceId, i.text);
        if (!failing.size) break;
        sentences = sentences.filter((x) => {
          if (!failing.has(x.id)) return true;
          dropped.push({ text: x.text, why: failing.get(x.id)! });
          return false;
        });
      }
      sentences = markConflicts(sentences, flags, q);
    }
    let status: AnswerStatus = v.status === "not_in_record" ? "not_in_record" : sentences.length ? v.status : "removed";
    // An "answered" reply whose words say the record does not show something is only partly answered.
    if (status === "answered" && sentences.some((s) => NOT_SHOWN.test(s.text))) status = "partly";
    return { status, sentences, dropped, cited: v.cited, ...check(sentences, dropped) };
  };

  let attempt: ReturnType<typeof evaluate>;
  let attempts = 0;
  let source: unknown;
  let replayed = false;
  try {
    if (await allow()) {
      const first = await once(messages, "Answer the question", calls);
      attempts = 1;
      let final = first.raw;
      const firstTry = evaluate(first.raw);
      const problems = rewritableIssues(firstTry.issues);
      if (problems.length && firstTry.status !== "not_in_record" && (await allow())) {
        const retry = [...messages, { role: "assistant" as const, content: first.content }, { role: "user" as const, content: rewriteMessage(problems) }];
        const second = await once(retry, "Rewrite to fix the checks", calls);
        attempts = 2;
        const next = evaluate(second.raw);
        // Keep the rewrite only if it fixed more than it broke and did not drop most of the answer.
        if (rewritableIssues(next.issues).length <= problems.length && next.sentences.length >= Math.ceil(firstTry.sentences.length * 0.5)) final = second.raw;
      }
      attempt = evaluate(final, true);
      source = final;
    } else if (replay !== undefined) {
      attempt = evaluate(replay, true);
      source = replay;
      replayed = true;
      calls.push(recordedCall("Answer the question", answerRequest(messages), replay, undefined, demo));
    } else if (state.limited) {
      throw new AskError("Live limit reached", "Today's live limit for this demo is used up. The sample questions still replay recorded answers. Come back tomorrow to ask your own.", 429);
    } else {
      throw new AskError("Demo mode", "Demo mode replays recorded answers to the sample questions only. Add your Sully keys to .env.local to ask your own.");
    }
  } catch (err) {
    if (calls.length) await updateChart(id, (c) => void c.calls.push(...calls.splice(0)));
    throw err;
  }

  const cited = attempt.sentences.flatMap((s) => s.facts);
  const answer: Omit<Answer, "id"> = {
    question: q,
    askedBy,
    at: new Date().toISOString(),
    status: attempt.status,
    sentences: attempt.sentences,
    dropped: attempt.dropped,
    checks: attempt.checks,
    issues: attempt.issues,
    attempts,
    flagIds: flagsFor(cited, facts, flags, q),
    closest: attempt.status === "not_in_record" || attempt.status === "removed" ? (attempt.cited.length ? attempt.cited.slice(0, 5) : closestFacts(scores)) : [],
    considered: sent.length,
    replayed: replayed || undefined,
    source,
    ms: Date.now() - t0,
  };
  let saved: Answer | undefined;
  const next = await updateChart(id, (c) => {
    const n = c.answers.reduce((m, a) => Math.max(m, Number(a.id.slice(1)) || 0), 0) + 1;
    saved = { id: `a${n}`, ...answer };
    c.answers.push(saved);
    c.calls.push(...calls.splice(0));
  });
  return { chart: next, answer: saved! };
}

async function once(messages: ChatMessage[], label: string, calls: ApiCall[]) {
  try {
    const r = await callAnswer(messages, label);
    calls.push(r.call);
    return r;
  } catch (err) {
    if (err instanceof SullyError) calls.push(err.call);
    throw err;
  }
}

// ---------- Helpers ----------

/** Keeps only the chunks this chart still has, so the stored file does not grow with every edit. */
function pruneCache(cache: Record<string, unknown>, chunks: Chunk[]): Record<string, unknown> {
  return Object.fromEntries(chunks.filter((c) => cache[c.key] !== undefined).map((c) => [c.key, cache[c.key]]));
}

const COVER = /\b(fax|cover|transmittal|records? request|release of information|authorization)\b/i;

/** First and last dates of the visits, else of the usable pages (a fax cover or records request does not count). */
function recordSpan(chart: Chart): [string | null, string | null] {
  const rows = (chart.facts?.events ?? []).map((e) => e.date).filter((d): d is string => Boolean(d)).sort();
  if (rows.length) return [rows[0], rows[rows.length - 1]];
  const dated = chart.pages
    .filter((p) => p.status === "ok" && p.header?.date && !COVER.test(p.header?.docType ?? ""))
    .map((p) => p.header!.date!)
    .sort();
  return [dated[0] ?? null, dated[dated.length - 1] ?? null];
}

function context(chart: Chart): AnswerContext {
  const [first, last] = recordSpan(chart);
  return {
    sex: chart.patient.sex,
    age: chart.patient.dob && last ? Math.floor(daysBetween(chart.patient.dob, last) / 365.25) : null,
    first,
    last,
    pages: chart.pages.length,
    excluded: chart.pages.filter((p) => p.status === "other_patient" || p.status === "duplicate").length,
  };
}

/** Numbers an answer may state that are not in a fact: ages at the records' dates, the page count and the length of each gap. */
function ages(chart: Chart): number[] {
  const extra = [chart.pages.length, ...(chart.facts?.flags ?? []).filter((x) => x.kind === "gap").map((x) => Number(x.text.match(/^(\d+) days/)?.[1])).filter(Boolean)];
  if (!chart.patient.dob) return extra;
  const dated = (chart.facts?.facts ?? []).map((f: Fact) => f.date).filter((d): d is string => Boolean(d)).sort();
  const at = (d: string) => Math.floor(daysBetween(chart.patient.dob!, d) / 365.25);
  return [...new Set([dated[0], dated[dated.length - 1]].filter((d): d is string => Boolean(d)).map(at)), ...extra];
}

function recordedCall(label: string, body: unknown, response: unknown, path: string | undefined, demo: boolean): ApiCall {
  const call = demoCall(`${label}${demo ? "" : " (recorded)"}`, body, response, path);
  call.note = demo ? "Demo mode: this request was not sent. The response is a recorded live run." : "Today's live limit is used up, so this is a recorded live run. The request was not sent.";
  return call;
}

function limitError() {
  return new Error("Today's live limit for this demo is used up. Try a sample chart, which replays a recorded run, or come back tomorrow.");
}

export type { Flag };

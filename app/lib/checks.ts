/**
 * Plain-code checks on an answer's sentences. No model is involved here.
 *
 *   cited      every sentence states at least one fact (others were removed)
 *   numbers    every number in a sentence is in the facts it cites
 *   dates      every date in a sentence is a date of a fact it cites
 *   sides      every "left" or "right" in a sentence is in the facts it cites
 *   negatives  negative facts keep their negative word
 *   medicines  no medicine the cited facts do not name; each medicine with its dose
 *   conflicts  a sentence that states one side of a conflict states every side
 *   added      no cause, link, judgment or outcome the cited facts do not state
 *              ("due to", "related to", "recovered", "stable")
 *   sources    no guideline, study or quotation the facts do not contain
 *   quotes     facts whose words were not found on their page (the reader opens the page)
 */
import { DRUGS } from "./drugs";
import { factText, normalizeDoses, strengthsOf } from "./facts";
import { normalizeForMatch } from "./quote";
import type { CheckId, CheckResult, Fact, Flag, Issue, Section } from "./types";

export const CHECK_LABELS: Record<CheckId, string> = {
  cited: "Every sentence comes from the records",
  numbers: "Numbers and doses match the records",
  dates: "Dates match the records",
  sides: "Left and right match the records",
  negatives: "Negative findings kept",
  medicines: "Medicines match the records",
  conflicts: "Conflicts stated with both sides",
  added: "No cause or judgment the records do not state",
  sources: "No citation the records do not contain",
  quotes: "Every fact found on its page",
};

/** "R", "rt", "L", "lt" in the records read as right and left. */
const expandSides = (t: string) => t.replace(/\b(r|rt)\b/g, "right").replace(/\b(l|lt)\b/g, "left");
export function allSentences(sections: Section[]) {
  return sections.flatMap((s) => s.sentences.map((x) => ({ ...x, section: s.key })));
}

type Input = { sections: Section[]; dropped: Array<{ text: string; why: string }>; ages: number[]; span?: string[] };

export function runChecks(input: Input, facts: Fact[], flags: Flag[]): { checks: CheckResult[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const sentences = allSentences(input.sections);
  const byId = new Map(facts.map((f) => [f.id, f]));
  const cited = (ids: string[]) => ids.map((id) => byId.get(id)).filter((f): f is Fact => Boolean(f));
  const textOf = (ids: string[]) => cited(ids).map(factText).join(" ");
  // The first and last dates of the records may be stated anywhere ("records from May 2024 to October 2026").
  // The span is the first and last page dates (given by the pipeline), and the first and last fact dates.
  const allDates = facts.map((f) => f.date).filter((d): d is string => Boolean(d)).sort();
  const ends = [allDates[0], allDates[allDates.length - 1], ...(input.span ?? [])].filter((d): d is string => Boolean(d));
  const span = new Set(ends.flatMap((d) => [d, d.slice(0, 7), d.slice(0, 4)]));

  const said = new Set(sentences.flatMap((s) => s.facts));

  for (const s of sentences) {
    const source = textOf(s.facts);
    const lower = s.text.toLowerCase();

    // numbers (page numbers are allowed in conflict sentences; ages at the records' dates are allowed)
    const allowed = allowedNumbers(source);
    for (const f of cited(s.facts)) for (const c of f.cites) allowed.add(String(c.page));
    for (const a of input.ages) allowed.add(String(a));
    const textNoDates = s.text.replace(DATE_WORDS, " ");
    for (const n of numbersIn(textNoDates)) {
      if (!allowed.has(n) && !allowed.has(String(Number(n)))) issues.push({ check: "numbers", sentenceId: s.id, text: `"${n}" is not in the facts this sentence cites (${s.facts.join(", ")}): "${s.text}"` });
    }

    // dates
    // A month-only fact (the day is a placeholder) gives only its month.
    const factDates = new Set(cited(s.facts).flatMap((f) => [f.monthOnly ? f.date?.slice(0, 7) : f.date, ...datesIn(factText(f.monthOnly && f.date ? { ...f, date: f.date.slice(0, 7) } : f))]).filter((d): d is string => Boolean(d)));
    for (const d of datesIn(s.text)) {
      const ok = span.has(d) || (d.length < 10 ? [...factDates].some((x) => x.startsWith(d)) : factDates.has(d));
      if (!ok) issues.push({ check: "dates", sentenceId: s.id, text: `The date ${d} is not a date of the facts this sentence cites (${s.facts.join(", ")}): "${s.text}"` });
    }
    // A sentence that writes one date puts every fact it cites under that date. A fact from more than
    // 2 days away whose own date is not written is misdated ("As of October 27" over an October 20 note).
    // With several dates written, a fact far from all of them is misdated too.
    const written = datesIn(s.text).filter((d) => d.length === 10);
    if (written.length) {
      const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
      for (const f of cited(s.facts)) {
        if (!f.date || f.monthOnly || f.date.length !== 10 || written.some((w) => Math.abs(day(f.date!) - day(w)) <= 2)) continue;
        issues.push({ check: "dates", keep: true, sentenceId: s.id, factId: f.id, text: `${f.id} is from ${f.date}, but the sentence puts it under ${written.join(" or ")}. Give each fact its own date: "${s.text}"` });
      }
    }

    // sides
    // A sentence that points to a left/right conflict may name the other side ("left on page 14; see conflict C2").
    const sideConflict = flags.some((c) => c.kind === "conflict" && /Check which side/.test(c.text) && new RegExp(`\\bconflict ${c.id}\\b`, "i").test(s.text));
    const src = expandSides(source.toLowerCase());
    for (const side of sideConflict ? [] : new Set(lower.match(/\b(left|right)\b/g) ?? [])) {
      if (!new RegExp(`\\b${side}\\b|\\b${side === "left" ? "lt" : "rt"}\\b`).test(src)) issues.push({ check: "sides", sentenceId: s.id, text: `"${side}" is not in the facts this sentence cites: "${s.text}"` });
    }

    // medicines named that the cited facts do not name
    for (const drug of DRUGS) {
      // "potassium 4.9" or "magnesium of 1.6" is a lab result, not the medicine.
      const asMedicine = [...lower.matchAll(new RegExp(`\\b${drug}\\b(.{0,16})`, "g"))].some((m) => !/^\s*(was|of|at|is|:)?\s*\d+(\.\d+)?(?!\.?\d|\s*(mg|mcg|meq|g|units?|ml)\b)/.test(m[1]));
      if (asMedicine && !src.includes(drug)) issues.push({ check: "medicines", sentenceId: s.id, text: `"${drug}" is not in the facts this sentence cites: "${s.text}"` });
    }

    // added cause, link, judgment or outcome
    const citesTest = cited(s.facts).some((f) => TEST_TYPES.has(f.type));
    for (const m of [...s.text.matchAll(ADDED), ...(citesTest ? s.text.matchAll(ADDED_TEST) : [])]) {
      // "improving" is fine when the records say "improved": compare the stem.
      const stem = normalizeForMatch(m[0]).replace(/(ed|ing|ion)$/, "");
      if (!normalizeForMatch(source).includes(stem)) issues.push({ check: "added", sentenceId: s.id, text: `"${m[0]}" is not in the records this sentence cites. State the facts only: "${s.text}"` });
    }

    // sources
    const refs = [...s.text.matchAll(REFERENCE)].map((m) => m[0]);
    const quoted = [...s.text.matchAll(/["“]([^"”]{4,})["”]/g)].map((m) => m[1]);
    for (const r of [...refs, ...quoted]) {
      const core = normalizeForMatch(r).replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "");
      if (core && !normalizeForMatch(source).includes(core)) issues.push({ check: "sources", sentenceId: s.id, text: `"${r}" is a reference or quotation the cited facts do not contain: "${s.text}"` });
    }
  }

  // negatives and medicine doses, per fact
  for (const f of facts) {
    const about = sentences.filter((s) => s.facts.includes(f.id));
    if (!about.length) continue;
    const text = about.map((s) => s.text).join(" ");
    // Only a finding that itself says "no", "denies" ... must keep that word ("FRAX below treatment thresholds" has none to keep).
    // A restriction ("No lifting") may be written as "lifting restricted".
    if (f.negative && !["function", "plan"].includes(f.type) && NEGATION.test(factText(f)) && !NEGATION.test(text) && !NOT_YET.test(text)) issues.push({ check: "negatives", factId: f.id, text: `Keep the negative: ${f.label} (${f.id}). The summary states it without "no", "denies" or "negative".` });
    if (f.type === "medication") {
      const name = f.name.toLowerCase().split(/[\s/(]+/)[0];
      const naming = about.find((s) => !normalizeForMatch(s.text).includes(normalizeForMatch(name)));
      if (name && !normalizeForMatch(text).includes(normalizeForMatch(name))) issues.push({ check: "medicines", factId: f.id, sentenceId: naming?.id, text: `The sentence about ${f.name} (${f.id}) does not name it.` });
      const dose = strengthsOf(f.dose).flatMap((x) => numbersIn(x)); // the strength only: not the quantity, days supply or a date
      // A medicine the answer states comes with its dose, unless it was stopped.
      if (f.medStatus !== "stopped" && dose.length && !dose.every((n) => numbersIn(normalizeDoses(text)).some((m) => m === n || m.split("/").includes(n) || m.split("-").includes(n)))) issues.push({ check: "medicines", factId: f.id, sentenceId: (about.find((s) => normalizeForMatch(s.text).includes(normalizeForMatch(name))) ?? about[0]).id, text: `The dose of ${f.name} (${f.dose}, ${f.id}) is missing or different.` });
    }
  }

  // conflicts: one side stated means every side stated, in the same sentence
  for (const c of flags.filter((x) => x.kind === "conflict" && x.factIds.length > 1)) {
    const triggers = c.firstSideOnly && c.sides ? c.sides[0] : c.factIds;
    for (const s of sentences.filter((x) => x.facts.some((id) => triggers.includes(id)))) {
      const missing = c.sides
        ? c.sides.filter((side) => !side.some((id) => s.facts.includes(id))).map((side) => side.join(" or "))
        : c.factIds.filter((id) => !s.facts.includes(id));
      if (missing.length) issues.push({ check: "conflicts", sentenceId: s.id, text: `This sentence states one side of conflict ${c.id} (${c.text}) without ${missing.join(", ")}. State every side in the same sentence, never pick one: "${s.text}"` });
    }
  }

  // quotes not found on their page
  for (const f of facts) {
    if (!said.has(f.id)) continue;
    const lost = f.cites.filter((c) => !c.found);
    if (lost.length === f.cites.length) issues.push({ check: "quotes", noRewrite: true, factId: f.id, text: `${f.label} (${f.id}): its words were not found on page ${f.cites[0].page}. Open the page and check it.` });
  }

  const checks: CheckResult[] = (Object.keys(CHECK_LABELS) as CheckId[]).map((id) => {
    const mine = issues.filter((i) => i.check === id);
    let detail: string;
    if (id === "cited") detail = input.dropped.length ? `${input.dropped.length} sentence${input.dropped.length === 1 ? "" : "s"} removed: no fact from the records` : `${sentences.length} sentences, each tied to a fact`;
    else if (id === "quotes") detail = mine.length ? `${mine.length} to check on the page` : "Passed";
    else detail = mine.length ? `${mine.length} to fix` : "Passed";
    return { id, label: CHECK_LABELS[id], pass: id === "cited" ? true : mine.length === 0, detail };
  });
  return { checks, issues };
}

export { rewritableIssues } from "./issues";

// ---------- Numbers and dates ----------

export function numbersIn(text: string): string[] {
  // A digit stuck to letters is part of a name (CHEK2, HER2, C5-C6, D3, GLP-1), not a number.
  return (text.match(/(?<![A-Za-z\d])(?<![A-Za-z]-)\d+(?:[.,]\d+)*(?:\/\d+)?(?![A-Za-z]*\d)/g) ?? []).map((n) => (/^\d{1,3}(,\d{3})+$/.test(n) ? n.replace(/,/g, "") : n.replace(",", ".")));
}

const WORD_NUMBERS: Record<string, string> = {
  once: "1", one: "1", daily: "1", qd: "1", nightly: "1", qhs: "1",
  twice: "2", two: "2", bid: "2", three: "3", tid: "3", four: "4", qid: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", twelve: "12",
};
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export function allowedNumbers(text: string): Set<string> {
  const set = new Set<string>(numbersIn(text));
  for (const n of [...set]) {
    set.add(String(Number(n.split("/")[0])));
    for (const part of n.split("/")) set.add(String(Number(part)));
  }
  for (const m of text.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) [m[1], String(+m[2]), String(+m[3])].forEach((x) => set.add(x));
  for (const m of text.matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g)) {
    set.add(String(+m[1]));
    set.add(String(+m[2]));
    if (m[3]) set.add(m[3].length === 2 ? `20${m[3]}` : m[3]);
  }
  const lower = text.toLowerCase();
  for (const [w, n] of Object.entries(WORD_NUMBERS)) if (new RegExp(`\\b${w}\\b`).test(lower)) set.add(n);
  return set;
}

const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
/** Dates written in a sentence, so their numbers are checked as dates, not as values. */
/** A day written without its year ("August 3"), so its number is not read as a value. */
export const DAY_WORDS = new RegExp(`\\b${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, "gi");
export const DATE_WORDS = new RegExp(`\\b${MONTH_RE}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b|\\b${MONTH_RE}\\s+\\d{4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}/\\d{1,2}/\\d{2,4}\\b|\\b(?:19|20)\\d{2}\\b`, "gi");

/** Dates in a text as YYYY-MM-DD, YYYY-MM (month and year) or YYYY (year only). */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  const mi = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.toLowerCase().replace(".", "").slice(0, 3))) + 1;
  const pad = (n: number) => String(n).padStart(2, "0");
  let rest = text.replace(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"), (_x, m, d, y) => (out.push(`${y}-${pad(mi(m))}-${pad(+d)}`), " "));
  rest = rest.replace(new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`, "gi"), (_x, m, y) => (out.push(`${y}-${pad(mi(m))}`), " "));
  rest = rest.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (x) => (out.push(x), " "));
  rest = rest.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g, (_x, m, d, y) => (out.push(`${y.length === 2 ? `20${y}` : y}-${pad(+m)}-${pad(+d)}`), " "));
  rest = rest.replace(/\b(\d{1,2})\/((?:19|20)\d{2})\b/g, (_x, m, y) => (out.push(`${y}-${pad(+m)}`), " "));
  for (const m of rest.matchAll(/\b((?:19|20)\d{2})\b/g)) out.push(m[1]);
  return out;
}

// ---------- Word lists ----------

/** "Not yet given" may be written as due, pending or outstanding. */
const NOT_YET = /\b(due|overdue|pending|outstanding|declined|refused|awaiting)\b/i;
const NEGATION = /\b(no|not|denies|denied|negative|normal|without|absent|none|unremarkable|nor|never|free of|ruled out|nkda|nka|nkfa|intact|patent|resolved)\b/i;

/** Causes, links, judgments and outcomes an answer must not add. */
const ADDED =
  /\b(due to|caused by|because of|as a result of|resulting from|resulting in|leading to|led to|secondary to|related to|attributable to|consistent with|indicat(?:es|ing|ive of)|suggest(?:s|ing|ive of)|likely|probably|presumably|fully recovered|recovered|resolved|improv(?:ed|ing)|worsen(?:ed|ing)|stable|unremarkable course|reached maximum medical improvement|permanent|pre-?existing|aggravat(?:ed|ion))\b/gi;

/** Words that claim a test was done again. Checked only when the sentence cites a test (a lab, imaging, procedure or exam fact):
 * a plan "confirmed" in a later note is fine, an echo "repeated, confirming" the EF is a claim of a second test. */
const ADDED_TEST = /\b(confirm(?:s|ed|ing)?|repeated|re-?tested)\b/gi;
const TEST_TYPES = new Set(["lab", "imaging", "procedure", "exam"]);

const REFERENCE = /\bet al\b\.?|\b(?:doi|pmid)\b[:\s]*\S+|\[\d+\]|\b(?:guideline|guidelines|study|studies|according to)\b|\b(?:NCCN|ACC|AHA|ADA Standards|USPSTF|UpToDate|Cochrane|AMA Guides)\b/gi;

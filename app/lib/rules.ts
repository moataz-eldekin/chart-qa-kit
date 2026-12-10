/** Loads config/qa-rules.json: gap days, stable findings, how many facts each question sends, and the answer rule. */
import { readFileSync } from "node:fs";
import { RULES_FILE } from "./config";

export type Rules = {
  gapDays: number;
  doseWindowDays: number;
  stableFindings: Array<{ name: string; match: string; inValue?: boolean }>;
  maxFacts: number;
  maxSentences: number;
  answerRule: string;
  synonyms: Record<string, string[]>;
};

let cached: { at: number; rules: Rules } | undefined;

export function getRules(): Rules {
  // Re-read at most every 5 seconds, so edits to the file apply without a restart.
  if (cached && Date.now() - cached.at < 5000) return cached.rules;
  const raw = JSON.parse(readFileSync(RULES_FILE, "utf8"));
  const rules: Rules = {
    gapDays: raw.gapDays ?? 60,
    doseWindowDays: raw.doseWindowDays ?? 120,
    stableFindings: raw.stableFindings ?? [],
    maxFacts: raw.maxFacts ?? 250,
    maxSentences: raw.maxSentences ?? 6,
    answerRule: raw.answerRule ?? "",
    synonyms: raw.synonyms ?? {},
  };
  cached = { at: Date.now(), rules };
  return rules;
}

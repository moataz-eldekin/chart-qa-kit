/**
 * Sample charts in test-data/charts/<slug>/:
 *   chart.json         title, description, patient, and which pages are scans
 *   pages.md           every page's text, each after a "===== PAGE n =====" line
 *   scans/page-<n>.png the scanned pages as images: loading the sample reads them with OCR,
 *                      so the OCR path runs on every sample
 *   questions.json     8 questions with what a right answer must and must not say, and the pages
 *                      it must cite (what the eval checks); "suggested" ones are shown in the app
 *   expected.json      the facts, conflicts and excluded pages each record file was built to test
 *   demo-results.json  a recorded live run (the read and every sample question's answer), replayed
 *                      in demo mode and when the live cap is used up
 *
 * All synthetic. No real patient data.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { TEST_DATA_DIR } from "./config";
import { markPages, ocr, splitText } from "./pages";
import type { Page } from "./types";

export type SampleChart = {
  slug: string;
  title: string;
  description: string;
  patient: { name: string; dob?: string; sex?: string };
  scanned?: number[];
  pageCount: number;
};

export type SampleQuestion = { id: string; question: string; kind: string; suggested?: boolean };

export type DemoResults = {
  /** Raw Text to JSON output per chunk, keyed by the chunk's hash, or by its page numbers ("1,2,3"). */
  chunks: Record<string, unknown>;
  /** A live run's M1 answer JSON per question, keyed by questionKey(question). */
  answers: Record<string, unknown>;
};

const DIR = path.join(TEST_DATA_DIR, "charts");
const SAFE = /^[a-z0-9-]+$/;

export async function listSamples(): Promise<SampleChart[]> {
  let slugs: string[] = [];
  try {
    slugs = await fs.readdir(DIR);
  } catch {
    return [];
  }
  const out: SampleChart[] = [];
  for (const slug of slugs.filter((s) => SAFE.test(s)).sort()) {
    try {
      const c = JSON.parse(await fs.readFile(path.join(DIR, slug, "chart.json"), "utf8"));
      const pages = splitText(await fs.readFile(path.join(DIR, slug, "pages.md"), "utf8"));
      out.push({ ...c, slug, pageCount: pages.length });
    } catch {
      // not a sample folder
    }
  }
  return out;
}

/** The sample's pages. Scanned pages are read from their image by OCR, as an upload would be. */
export async function loadSample(slug: string): Promise<{ chart: SampleChart; pages: Page[]; images: Map<number, Buffer> } | undefined> {
  if (!SAFE.test(slug)) return undefined;
  try {
    const dir = path.join(DIR, slug);
    const texts = splitText(await fs.readFile(path.join(dir, "pages.md"), "utf8"));
    const chart = { ...JSON.parse(await fs.readFile(path.join(dir, "chart.json"), "utf8")), slug, pageCount: texts.length } as SampleChart;
    const images = new Map<number, Buffer>();
    const pages: Page[] = [];
    for (const [i, text] of texts.entries()) {
      const n = i + 1;
      const png = chart.scanned?.includes(n) ? await fs.readFile(path.join(dir, "scans", `page-${n}.png`)).catch(() => undefined) : undefined;
      if (png) {
        const r = await ocr(png);
        images.set(n, png);
        pages.push({ n, text: r.text, source: "ocr", confidence: r.confidence, image: true, status: "ok" });
      } else {
        pages.push({ n, text, source: "text", status: "ok" });
      }
    }
    return { chart, pages: markPages(pages), images };
  } catch {
    return undefined;
  }
}

export async function demoResults(slug: string | undefined): Promise<DemoResults | undefined> {
  if (!slug || !SAFE.test(slug)) return undefined;
  try {
    const r = JSON.parse(await fs.readFile(path.join(DIR, slug, "demo-results.json"), "utf8")) as Partial<DemoResults>;
    return { chunks: r.chunks ?? {}, answers: r.answers ?? {} };
  } catch {
    return undefined;
  }
}

/** The sample's questions (test-data/charts/<slug>/questions.json), suggested ones first. */
export async function sampleQuestions(slug: string | undefined): Promise<SampleQuestion[]> {
  if (!slug || !SAFE.test(slug)) return [];
  try {
    const r = JSON.parse(await fs.readFile(path.join(DIR, slug, "questions.json"), "utf8")) as { questions?: SampleQuestion[] };
    const qs = (r.questions ?? []).map(({ id, question, kind, suggested }) => ({ id, question, kind, suggested: Boolean(suggested) }));
    return [...qs.filter((q) => q.suggested), ...qs.filter((q) => !q.suggested)];
  } catch {
    return [];
  }
}

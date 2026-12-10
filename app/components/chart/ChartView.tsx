"use client";

import { ArrowUp, Check, ChevronLeft, ChevronRight, ExternalLink, Image as ImageIcon, LoaderCircle, Play, RotateCcw, Trash2, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge, DemoBadge } from "@/components/ui/Badge";
import { Button, buttonClass } from "@/components/ui/Button";
import { ErrorNotice } from "@/components/ui/ErrorNotice";
import { Select } from "@/components/ui/Field";
import { api, asAppError, ClientError, postJson } from "@/lib/client";
import { ANSWER_LABELS, chartStatus, formatDate, formatDay, STATUS_LABELS } from "@/lib/format";
import { findQuote } from "@/lib/quote";
import type { Answer, AppError, Chart, ChronoEvent, EventKind, Fact, Flag, Page } from "@/lib/types";
import { ApiCallsPanel } from "./ApiCallsPanel";

type ChartResponse = { chart: Chart };
type SampleQ = { question: string; suggested: boolean };
const TEXT_TO_JSON_PRICE = 0.05;

/** Questions to try on a chart of your own. */
const GENERAL = ["What medicines is the patient taking now, with doses?", "Is the patient allergic to anything?", "What were the most recent lab results?", "What imaging was done, and what did it show?"];

const TYPE_LABELS: Record<Fact["type"], string> = {
  encounter: "Visit",
  diagnosis: "Diagnosis",
  symptom: "Symptom",
  exam: "Exam",
  lab: "Lab",
  imaging: "Imaging",
  procedure: "Procedure",
  medication: "Medicine",
  allergy: "Allergy",
  vital: "Vital",
  function: "Function",
  plan: "Plan",
  incident: "Incident",
  billed: "Billed",
  record_ref: "Record cited",
  other: "Other",
};
const KIND_LABELS: Record<EventKind, string> = {
  office_visit: "Office visit",
  emergency: "Emergency visit",
  urgent_care: "Urgent care",
  hospital_admission: "Hospital admission",
  inpatient_note: "Hospital note",
  discharge: "Hospital discharge",
  imaging: "Imaging",
  lab: "Lab",
  pathology: "Pathology",
  surgery: "Surgery",
  procedure: "Procedure",
  therapy: "Therapy",
  behavioral_health: "Behavioral health",
  phone_call: "Phone call",
  pharmacy: "Pharmacy fill",
  evaluation: "Evaluation",
  medical_form: "Medical form",
  death: "Death",
  not_medical: "Other record",
};

const FLAG_LABELS: Record<Flag["kind"], string> = {
  other_patient: "Another patient",
  duplicate: "Duplicate page",
  conflict: "Conflict",
  gap: "Gap in care",
  missing: "Missing record",
  undated: "No date",
  injection: "Ignored text",
  low_ocr: "Low OCR confidence",
  quote: "Quote not found",
};


/** One chart: read the pages once, then ask questions. `readOnly` (the admin, or a former provider's chart) shows answers without changing anything. */
export function ChartView({ initialChart, readOnly, formerProvider, chunkCount, samples, demo }: { initialChart: Chart; readOnly: boolean; formerProvider: boolean; chunkCount: number; samples: SampleQ[]; demo: boolean }) {
  const router = useRouter();
  const [chart, setChart] = useState(initialChart);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [moreSamples, setMoreSamples] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<"questions" | "visits" | "facts">("questions");

  const running = chart.read.status === "running";
  const read = chart.read.status === "done" && Boolean(chart.facts);
  const status = chartStatus(chart);
  const facts = useMemo(() => chart.facts?.facts ?? [], [chart.facts]);
  const flags = useMemo(() => chart.facts?.flags ?? [], [chart.facts]);
  const factById = useMemo(() => new Map(facts.map((f) => [f.id, f])), [facts]);
  const flagById = useMemo(() => new Map(flags.map((f) => [f.id, f])), [flags]);
  const events = chart.facts?.events ?? [];
  const cached = Boolean(chart.facts?.key) && (chart.facts?.facts.length ?? 0) > 0;
  const answers = [...chart.answers].reverse();

  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      try {
        setChart((await api<ChartResponse>(`/api/charts/${chart.id}`)).chart);
      } catch {
        // keep the last known state
      }
    }, 2000);
    return () => clearInterval(t);
  }, [running, chart.id]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(asAppError(err));
    } finally {
      setBusy(false);
    }
  }

  const pick = (id: string, at?: number) => {
    setSelected(id);
    const f = factById.get(id);
    if (f) setPage(at ?? f.cites[0].page);
  };
  const openPage = (n: number) => {
    setSelected(null);
    setPage(n);
  };
  const runRead = () => act(async () => setChart((await postJson<ChartResponse>(`/api/charts/${chart.id}/read`, {})).chart));
  const remove = () =>
    act(async () => {
      if (!window.confirm("Delete this record file and its questions? This cannot be undone.")) return;
      await api(`/api/charts/${chart.id}`, { method: "DELETE" });
      router.push("/");
      router.refresh();
    });
  const removeAnswer = (id: string) => act(async () => setChart((await api<ChartResponse>(`/api/charts/${chart.id}/answers/${id}`, { method: "DELETE" })).chart));

  async function ask(q: string, e?: FormEvent) {
    e?.preventDefault();
    const text = q.trim();
    if (!text || asking) return;
    setAsking(text);
    setError(null);
    setTab("questions");
    try {
      const r = await postJson<{ chart: Chart; answer: Answer }>(`/api/charts/${chart.id}/ask`, { question: text });
      setChart(r.chart);
      setQuestion("");
      const first = r.answer.sentences[0]?.facts[0] ?? r.answer.closest[0];
      if (first) pick(first);
    } catch (err) {
      setError(asAppError(err));
      if (err instanceof ClientError && err.body.chart) setChart(err.body.chart as Chart);
    } finally {
      setAsking(null);
    }
  }

  const firstName = chart.patient.name.split(" ")[0];
  const calls = chart.calls.filter((c) => !c.demo);
  const okCalls = calls.filter((c) => c.ok);
  const tokens = calls.reduce((n, c) => n + (c.usage ? c.usage.promptTokens + c.usage.completionTokens : 0), 0);
  const spent =
    okCalls.filter((c) => c.path.includes("text-to-json")).length * TEXT_TO_JSON_PRICE +
    okCalls.reduce((n, c) => n + (c.usage ? (c.usage.promptTokens * 1.5 + c.usage.completionTokens * 4.6) / 1_000_000 : 0), 0);
  const excluded = chart.pages.filter((p) => p.status !== "ok").length;
  const suggested = samples.length ? samples : demo ? [] : GENERAL.map((question) => ({ question, suggested: true }));
  const shownSamples = moreSamples ? suggested : suggested.filter((s) => s.suggested);

  return (
    <div className="flex flex-col">
      <section className="mx-auto flex w-full max-w-[1320px] flex-col gap-5 px-6 pt-10 pb-10">
        <p className="text-[14px] text-graphite">
          {chart.title} · {chart.sourceName}
        </p>
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <h1 className="font-serif text-[40px] leading-[1.1] tracking-[-0.03em] md:text-[48px]">
            Ask {firstName}&apos;s <span className="text-sky">chart</span>
          </h1>
          <div className="flex flex-wrap gap-2">
            {chart.answers.length ? (
              <Link href={`/transcript/${chart.id}`} target="_blank" className={buttonClass("secondary", "sm")}>
                <ExternalLink aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                Questions and PDF
              </Link>
            ) : null}
            {readOnly ? null : (
              <Button variant="secondary" size="sm" onClick={remove} disabled={busy || running}>
                <Trash2 aria-hidden className="h-4 w-4" strokeWidth={1.5} />
                Delete
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="outline">{STATUS_LABELS[status]}</Badge>
          <Badge tone="outline">{chart.pages.length} pages</Badge>
          {chart.pages.some((p) => p.source === "ocr") ? <Badge tone="outline">{chart.pages.filter((p) => p.source === "ocr").length} read by OCR</Badge> : null}
          {read ? <Badge tone="outline">{facts.length} facts</Badge> : null}
          {chart.patient.dob ? <Badge tone="outline">Born {formatDay(chart.patient.dob)}</Badge> : null}
          <Badge tone="outline">Provider: {chart.provider.name}</Badge>
          {formerProvider ? <Badge>Former provider</Badge> : null}
          {readOnly ? <Badge tone="outline">Read only</Badge> : null}
          {chart.demo ? <DemoBadge /> : null}
        </div>
      </section>

      <section className="bg-cream">
        <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-6 px-6 py-10">
          {!readOnly && !read && !running ? (
            <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:flex-row md:items-center md:justify-between">
              <div className="flex flex-col gap-1">
                <h2 className="text-[20px] font-medium">Read the pages once, then ask anything</h2>
                <p className="text-[14px] text-graphite">Text to JSON pulls every fact with its page and quote. Plain code checks each quote on its page, drops pages about another patient and flags conflicts. Questions after that only pay for M1.</p>
              </div>
              <div className="flex flex-col gap-1 md:items-end">
                <Button onClick={runRead} disabled={busy}>
                  {chart.read.status === "error" ? <RotateCcw aria-hidden className="h-4 w-4" strokeWidth={1.5} /> : <Play aria-hidden className="h-4 w-4" strokeWidth={1.5} />}
                  {chart.read.status === "error" ? "Try reading again" : "Read the pages"}
                </Button>
                <span className="text-[12px] text-graphite">
                  {chart.demo ? "Demo mode: nothing is sent." : cached ? "Pages already read: free." : `About $${(chunkCount * TEXT_TO_JSON_PRICE).toFixed(2)}: ${chunkCount} Text to JSON request${chunkCount === 1 ? "" : "s"} for ${chart.pages.length - excluded} pages.`}
                </span>
              </div>
            </div>
          ) : null}

          {running ? (
            <div role="status" className="flex items-center gap-3 rounded-[16px] border border-fog bg-paper p-6">
              <LoaderCircle aria-hidden className="h-5 w-5 animate-spin" strokeWidth={1.5} />
              <div className="flex flex-col">
                <span className="font-medium">{chart.read.progress ?? "Working"}...</span>
                <span className="text-[14px] text-graphite">Text to JSON reads the pages in parts; plain code checks every quote on its page, merges the same fact across pages and flags conflicts and gaps. Usually 20 to 60 seconds.</span>
              </div>
            </div>
          ) : null}
          {chart.read.status === "error" && chart.read.error ? <ErrorNotice error={chart.read.error} /> : null}
          {error ? <ErrorNotice error={error} /> : null}

          {flags.length ? <FlagsCard flags={flags} factById={factById} onPage={openPage} onPick={pick} selected={selected} /> : null}

          <div className="grid items-start gap-6 lg:grid-cols-[1.1fr_1fr]">
            <div className="flex flex-col gap-6">
              {read && !readOnly ? (
                <form onSubmit={(e) => ask(question, e)} className="flex flex-col gap-3 rounded-[16px] border border-ink bg-paper p-6">
                  <label htmlFor="question" className="text-[18px] font-medium">
                    Ask a question about {firstName}&apos;s record
                  </label>
                  <div className="flex items-end gap-2">
                    <textarea
                      id="question"
                      rows={2}
                      maxLength={400}
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) ask(question, e);
                      }}
                      placeholder={demo ? "Demo mode: pick a sample question below" : "e.g. What was the last A1c, and when?"}
                      disabled={Boolean(asking) || demo}
                      className="min-h-[52px] w-full rounded-[4px] border border-fog p-3 text-[15px] focus:border-ink focus:outline-none"
                    />
                    <Button type="submit" disabled={Boolean(asking) || !question.trim()} aria-label="Ask">
                      {asking ? <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" strokeWidth={1.5} /> : <ArrowUp aria-hidden className="h-4 w-4" strokeWidth={1.5} />}
                      Ask
                    </Button>
                  </div>
                  {shownSamples.length ? (
                    <div className="flex flex-col gap-2">
                      <span className="text-[12px] text-graphite">{samples.length ? (demo ? "Sample questions (demo mode replays a recorded live answer):" : "Sample questions:") : "Try:"}</span>
                      <div className="flex flex-wrap gap-2">
                        {shownSamples.map((s) => (
                          <button key={s.question} type="button" onClick={() => ask(s.question)} disabled={Boolean(asking)} className="rounded-[30px] border border-fog bg-cream px-3 py-1.5 text-left text-[13px] hover:border-ink disabled:opacity-60">
                            {s.question}
                          </button>
                        ))}
                        {suggested.length > shownSamples.length || moreSamples ? (
                          <button type="button" onClick={() => setMoreSamples(!moreSamples)} className="px-2 py-1.5 text-[13px] underline">
                            {moreSamples ? "Fewer" : `${suggested.length - shownSamples.length} more`}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  <p className="text-[12px] text-graphite">
                    M1 answers from the {facts.length} facts only, never the pages. Plain code checks every sentence against the facts it cites; a sentence that fails twice is removed. {chart.demo ? "" : "About $0.03 a question."}
                  </p>
                </form>
              ) : null}

              <div className="flex flex-col gap-5 rounded-[16px] border border-fog bg-paper p-6 md:p-8">
                <div role="tablist" aria-label="View" className="flex w-fit gap-1 rounded-[24px] border border-fog p-1">
                  {(["questions", "visits", "facts"] as const).map((t) => (
                    <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-full px-4 py-1.5 text-[14px] ${tab === t ? "bg-ink font-medium text-paper" : "hover:bg-cream"}`}>
                      {t === "questions" ? `Questions · ${chart.answers.length}` : t === "visits" ? `Visits · ${events.length}` : `Facts · ${facts.length}`}
                    </button>
                  ))}
                </div>
                {tab === "facts" ? (
                  <Timeline facts={facts} selected={selected} onPick={pick} />
                ) : tab === "visits" ? (
                  <Visits events={events} page={page} selected={selected} onPage={openPage} />
                ) : (
                  <div className="flex flex-col gap-6">
                    {asking ? (
                      <div role="status" className="flex flex-col gap-2 border-b border-fog pb-5">
                        <span className="text-[16px] font-medium">{asking}</span>
                        <span className="flex items-center gap-2 text-[14px] text-graphite">
                          <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                          {chart.demo ? "Replaying the recorded answer" : "Sully M1 is answering from the facts; plain code checks every sentence"}...
                        </span>
                      </div>
                    ) : null}
                    {!answers.length && !asking ? <p className="text-graphite">{read ? "No questions yet. Ask one above, or pick a sample question." : running ? "Reading." : "Read the pages first."}</p> : null}
                    {answers.map((a) => (
                      <AnswerCard key={a.id} answer={a} factById={factById} flagById={flagById} selected={selected} onPick={pick} onRemove={readOnly ? undefined : () => removeAnswer(a.id)} busy={busy} />
                    ))}
                  </div>
                )}
              </div>
            </div>

            <PagePane chart={chart} page={page} setPage={openPage} fact={selected ? factById.get(selected) : undefined} onPick={pick} onClear={() => setSelected(null)} />
          </div>

          <ApiCallsPanel calls={chart.calls} />
          {calls.length ? (
            <p className="text-[14px] text-graphite">
              {calls.filter((c) => c.path.includes("text-to-json")).length} Text to JSON requests · {calls.filter((c) => c.path.includes("chat")).length} M1 calls
              {tokens ? ` · ${tokens.toLocaleString()} M1 tokens` : ""} · about ${spent.toFixed(3)} at list prices
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

// ---------- Answers ----------

function AnswerCard({ answer: a, factById, flagById, selected, onPick, onRemove, busy }: { answer: Answer; factById: Map<string, Fact>; flagById: Map<string, Flag>; selected: string | null; onPick: (id: string) => void; onRemove?: () => void; busy: boolean }) {
  const failing = a.checks.filter((c) => !c.pass);
  const shownIssues = a.issues.filter((i) => i.check !== "cited");
  const flags = a.flagIds.map((id) => flagById.get(id)).filter((f): f is Flag => Boolean(f));
  const answered = a.status === "answered" || a.status === "partly";
  return (
    <article className="flex flex-col gap-3 border-b border-fog pb-6 last:border-0 last:pb-0" aria-label={a.question}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-[17px] font-medium">{a.question}</h3>
        {onRemove ? (
          <button type="button" onClick={onRemove} disabled={busy} aria-label="Remove this question" className="rounded-full p-1.5 hover:bg-cream">
            <X aria-hidden className="h-4 w-4" strokeWidth={1.5} />
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={a.status === "answered" ? "fog" : "sky"}>{ANSWER_LABELS[a.status]}</Badge>
        {flags.some((f) => f.kind === "conflict") ? <Badge tone="sky">Records disagree</Badge> : null}
        {a.replayed ? <Badge tone="outline">Recorded live answer</Badge> : null}
        <span className="text-[12px] text-graphite">
          {a.askedBy} · <time dateTime={a.at} suppressHydrationWarning>{formatDate(a.at)}</time> · {a.considered} facts sent
          {a.attempts === 2 ? " · rewritten once to pass the checks" : ""}
          {a.replayed ? "" : ` · ${(a.ms / 1000).toFixed(1)} s`}
        </span>
      </div>

      {answered ? (
        <ul className="flex flex-col gap-2.5">
          {a.sentences.map((s) => (
            <li key={s.id} className="flex flex-col gap-1 text-[15px] leading-relaxed">
              <span>
                {s.text}
                {s.note ? <span className="text-graphite"> {s.note}</span> : null}
                {shownIssues.some((i) => i.sentenceId === s.id) ? <TriangleAlert aria-label={shownIssues.filter((i) => i.sentenceId === s.id).map((i) => i.text).join(" ")} className="ml-1 inline h-4 w-4 align-[-2px]" strokeWidth={1.5} /> : null}
              </span>
              <span className="flex flex-wrap gap-1">
                {s.facts.map((id) => (
                  <FactChip key={id} fact={factById.get(id)} id={id} active={selected === id} onClick={() => onPick(id)} />
                ))}
              </span>
            </li>
          ))}
          {a.status === "partly" ? <li className="text-[14px] text-graphite">The record answers only part of this question.</li> : null}
        </ul>
      ) : (
        <div className="flex flex-col gap-2 rounded-[16px] bg-cream p-4 text-[15px]">
          <p className="font-medium">{a.status === "not_in_record" ? "The record does not answer this." : "Every sentence of the answer failed a plain-code check, so none is shown. Read the closest facts on their pages."}</p>
          {a.closest.length ? (
            <>
              <span className="text-[13px] text-graphite">Closest facts in the record:</span>
              <span className="flex flex-wrap gap-1">
                {a.closest.map((id) => (
                  <FactChip key={id} fact={factById.get(id)} id={id} active={selected === id} onClick={() => onPick(id)} />
                ))}
              </span>
            </>
          ) : null}
        </div>
      )}

      {flags.length ? (
        <ul className="flex flex-col gap-2 rounded-[16px] border border-ink p-4">
          {flags.map((f) => (
            <li key={f.id} className="flex flex-col gap-1.5 text-[14px]">
              <span>
                <Badge tone="sky" className="mr-2">{`${f.id} · ${FLAG_LABELS[f.kind]}`}</Badge>
                {f.text}
              </span>
              {f.factIds.length ? (
                <span className="flex flex-wrap gap-1">
                  {shownFacts(f).map((id) => (
                    <FactChip key={id} fact={factById.get(id)} id={id} active={selected === id} onClick={() => onPick(id)} />
                  ))}
                  <MoreFacts flag={f} />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {answered ? (
        <details className="text-[13px] text-graphite">
          <summary className="cursor-pointer">
            {failing.length ? (
              <span className="inline-flex items-center gap-1 text-ink">
                <TriangleAlert aria-hidden className="h-3.5 w-3.5" strokeWidth={1.5} />
                {failing.map((c) => c.label).join(", ")}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={1.5} />
                All {a.checks.length} plain-code checks passed
              </span>
            )}
            {a.dropped.length ? ` · ${a.dropped.length} sentence${a.dropped.length === 1 ? "" : "s"} removed` : ""}
          </summary>
          <ul className="mt-2 grid gap-1 md:grid-cols-2">
            {a.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-1.5">
                {c.pass ? <Check aria-label="Passed" className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} /> : <TriangleAlert aria-label="Needs a look" className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />}
                <span>
                  {c.label} · {c.detail}
                </span>
              </li>
            ))}
          </ul>
          {shownIssues.length ? (
            <ul className="mt-2 flex flex-col gap-1 text-ink">
              {shownIssues.map((i, n) => (
                <li key={n}>• {i.text}</li>
              ))}
            </ul>
          ) : null}
          {a.dropped.length ? (
            <ul className="mt-2 flex flex-col gap-1">
              {a.dropped.map((d, n) => (
                <li key={n}>
                  Removed: &ldquo;{d.text}&rdquo; ({d.why})
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
    </article>
  );
}

function Visits({ events, page, selected, onPage }: { events: ChronoEvent[]; page: number; selected: string | null; onPage: (n: number) => void }) {
  if (!events.length) return <p className="text-graphite">No visits yet. Read the pages first.</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[14px] text-graphite">Built in plain code from the page headers, in date order: one row per visit, study, procedure, call or fill.</p>
      <ol className="flex flex-col">
        {events.map((e) => (
          <li key={e.id} className="grid gap-x-4 gap-y-1 border-t border-fog py-3 md:grid-cols-[120px_1fr]">
            <span className="flex flex-col text-[14px]">
              <span className="font-semibold">{e.date ? formatDay(e.date) : "No date"}</span>
              <span className="text-[12px] text-graphite">{e.id}</span>
            </span>
            <span className="flex flex-col gap-1">
              <span className="flex flex-wrap items-baseline justify-between gap-2 text-[15px] font-medium">
                <span>
                  {KIND_LABELS[e.kind] ?? e.kind}
                  {e.facility ? <span className="font-normal text-graphite"> · {e.facility}</span> : null}
                </span>
                <span className="flex flex-wrap gap-1">
                  {e.pages.map((n) => (
                    <button key={n} type="button" onClick={() => onPage(n)} className={`rounded-full border px-2 py-0.5 text-[12px] font-normal ${page === n && !selected ? "border-ink bg-ink text-paper" : "border-fog hover:border-ink"}`}>
                      p. {n}
                    </button>
                  ))}
                </span>
              </span>
              <span className="text-[13px] text-graphite">
                {e.title}
                {e.provider ? ` · ${e.provider}` : ""}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------- Pages ----------

function PagePane({ chart, page, setPage, fact, onPick, onClear }: { chart: Chart; page: number; setPage: (n: number) => void; fact?: Fact; onPick: (id: string, at?: number) => void; onClear: () => void }) {
  const p: Page | undefined = chart.pages.find((x) => x.n === page) ?? chart.pages[0];
  const [showImage, setShowImage] = useState(false);
  const markRef = useRef<HTMLElement>(null);
  const cite = fact?.cites.find((c) => c.page === p?.n);
  const at = p && cite ? findQuote(p.text, cite.quote) : null;
  useEffect(() => {
    markRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [fact?.id, page]);
  if (!p) return null;
  const total = chart.pages.length;
  return (
    <div className="flex flex-col gap-3 rounded-[16px] border border-fog bg-paper p-6 lg:sticky lg:top-6 lg:max-h-[calc(100vh-48px)] lg:overflow-hidden md:p-8">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full min-w-0 items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => setPage(Math.max(1, p.n - 1))} disabled={p.n <= 1} aria-label="Previous page">
          <ChevronLeft aria-hidden className="h-4 w-4" strokeWidth={1.5} />
        </Button>
        <Select aria-label="Page" value={p.n} onChange={(e) => setPage(Number(e.target.value))} className="min-w-0 flex-1 py-1.5 text-[14px]">
          {chart.pages.map((x) => (
            <option key={x.n} value={x.n}>
              Page {x.n} of {total}
              {x.header?.docType ? ` · ${x.header.docType}` : ""}
              {x.status !== "ok" ? ` (${x.status === "other_patient" ? "excluded" : x.status})` : ""}
            </option>
          ))}
        </Select>
        <Button size="sm" variant="secondary" onClick={() => setPage(Math.min(total, p.n + 1))} disabled={p.n >= total} aria-label="Next page">
          <ChevronRight aria-hidden className="h-4 w-4" strokeWidth={1.5} />
        </Button>
        </div>
        {p.image ? (
          <Button size="sm" variant="secondary" onClick={() => setShowImage(!showImage)}>
            <ImageIcon aria-hidden className="h-4 w-4" strokeWidth={1.5} />
            {showImage ? "Show text" : "Show scan"}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {p.header?.date ? <Badge tone="outline">{formatDay(p.header.date)}</Badge> : null}
        {p.header?.author ? <Badge tone="outline">{p.header.author}</Badge> : null}
        <Badge tone="outline">{p.source === "ocr" ? `Read by OCR · ${p.confidence ?? "?"}% confidence` : "Text"}</Badge>
        {p.status !== "ok" ? <Badge tone="sky">{p.status === "other_patient" ? "Excluded: another patient" : p.status === "duplicate" ? `Repeat of page ${p.duplicateOf}` : "Blank"}</Badge> : null}
      </div>
      {p.note ? <p className="rounded-[16px] border border-ink p-3 text-[14px]">{p.note}</p> : null}
      {fact ? (
        <div className="flex items-start gap-2 rounded-[16px] bg-cream p-3 text-[14px]">
          <span className="flex flex-1 flex-col gap-1">
            <span>
              <span className="font-mono font-semibold">{fact.id}</span> {fact.label}
              {fact.date ? ` · ${formatDay(fact.date)}${fact.dateFrom === "page" ? " (date of the page)" : ""}` : " · no date"}.{" "}
              {cite ? (at ? "Highlighted below." : cite.quote ? `Not found word for word on this page: "${cite.quote}"` : "No quote.") : "Not on this page."}
            </span>
            {fact.cites.length > 1 ? (
              <span className="flex flex-wrap items-center gap-1">
                Also on:
                {fact.cites.map((c) => (
                  <button key={c.page} type="button" onClick={() => onPick(fact.id, c.page)} className={`rounded-[30px] border px-2 py-0.5 font-mono text-[11px] ${c.page === p.n ? "border-ink bg-sky/40" : "border-fog bg-paper hover:border-ink"}`}>
                    p. {c.page}
                  </button>
                ))}
              </span>
            ) : null}
          </span>
          <button type="button" onClick={onClear} aria-label="Clear highlight" className="rounded-full p-1 hover:bg-paper">
            <X aria-hidden className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      ) : (
        <p className="text-[14px] text-graphite">Click a fact chip or a page number to see the words it came from.</p>
      )}
      {showImage && p.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/charts/${chart.id}/pages/${p.n}`} alt={`Scan of page ${p.n}`} className="min-h-0 w-full overflow-y-auto rounded-[4px] border border-fog object-contain" />
      ) : (
        <pre className={`min-h-0 overflow-y-auto font-sans text-[15px] leading-relaxed whitespace-pre-wrap ${p.status === "other_patient" ? "opacity-50" : ""}`}>
          {at ? (
            <>
              {p.text.slice(0, at.start)}
              <mark ref={markRef} className="rounded-[4px] bg-sky/60 px-0.5 text-ink">
                {p.text.slice(at.start, at.end)}
              </mark>
              {p.text.slice(at.end)}
            </>
          ) : (
            p.text || "(no text)"
          )}
        </pre>
      )}
    </div>
  );
}

// ---------- Timeline ----------

function Timeline({ facts, selected, onPick }: { facts: Fact[]; selected: string | null; onPick: (id: string, at?: number) => void }) {
  const [type, setType] = useState<"all" | Fact["type"]>("all");
  const types = [...new Set(facts.map((f) => f.type))];
  const shown = facts.filter((f) => type === "all" || f.type === type);
  if (!facts.length) return <p className="text-graphite">No facts yet. Read the pages first.</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-[14px]">
        <label htmlFor="type-filter">Show</label>
        <Select id="type-filter" value={type} onChange={(e) => setType(e.target.value as typeof type)} className="w-auto py-1.5 text-[14px]">
          <option value="all">All facts ({facts.length})</option>
          {types.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]} ({facts.filter((f) => f.type === t).length})
            </option>
          ))}
        </Select>
        <span className="text-graphite">Built in plain code from the facts, in date order. Copies on several pages are one row.</span>
      </div>
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-ink text-left">
            <th className="py-2 pr-3 font-semibold">Date</th>
            <th className="py-2 pr-3 font-semibold">Type</th>
            <th className="py-2 pr-3 font-semibold">Fact</th>
            <th className="py-2 font-semibold">Pages</th>
          </tr>
        </thead>
        <tbody>
          {shown.flatMap((f, i) => {
            const rows: ReactNode[] = [];
            const newDate = i === 0 || f.date !== shown[i - 1].date;
            rows.push(
              <tr key={f.id} className={`border-b border-fog align-top ${selected === f.id ? "bg-sky/20" : ""}`}>
                <td className="py-1.5 pr-3 whitespace-nowrap text-graphite">{newDate ? (f.date ? `${formatDay(f.date)}${f.dateFrom === "page" ? "*" : ""}` : "No date") : ""}</td>
                <td className="py-1.5 pr-3 whitespace-nowrap">{TYPE_LABELS[f.type]}</td>
                <td className="py-1.5 pr-3">
                  <button type="button" className="text-left hover:underline" onClick={() => onPick(f.id)}>
                    <span className="font-mono text-[11px] text-graphite">{f.id}</span> {f.label}
                    {f.cites.every((c) => !c.found) ? <TriangleAlert aria-label="Words not found on the page" className="ml-1 inline h-3.5 w-3.5 align-[-2px]" strokeWidth={1.5} /> : null}
                  </button>
                </td>
                <td className="py-1.5">
                  <span className="flex flex-wrap gap-1">
                    {f.cites.map((c) => (
                      <button key={c.page} type="button" onClick={() => onPick(f.id, c.page)} className="rounded-[30px] border border-fog bg-cream px-2 py-0.5 font-mono text-[11px] hover:border-ink">
                        {c.page}
                      </button>
                    ))}
                  </span>
                </td>
              </tr>,
            );
            return rows;
          })}
        </tbody>
      </table>
      <p className="text-[12px] text-graphite">* No date of its own: the date of service of the page it is on.</p>
    </div>
  );
}

// ---------- Cards ----------

function FlagsCard({ flags, factById, onPage, onPick, selected }: { flags: Flag[]; factById: Map<string, Fact>; onPage: (n: number) => void; onPick: (id: string) => void; selected: string | null }) {
  const order: Flag["kind"][] = ["other_patient", "conflict", "missing", "gap", "injection", "low_ocr", "duplicate", "undated", "quote"];
  const sorted = [...flags].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return (
    <div className="flex flex-col gap-4 rounded-[16px] border border-ink bg-paper p-6 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[24px] font-medium tracking-[-0.02em]">Found in the records: {flags.length} to know</h2>
        <span className="text-[14px] text-graphite">Plain code, no model. Answers that touch one of these show it. The app never picks a side.</span>
      </div>
      <ul className="flex flex-col gap-3">
        {sorted.map((f) => (
          <li key={f.id} className="flex flex-col gap-1.5 border-t border-fog pt-3 first:border-0 first:pt-0 md:flex-row md:items-start md:gap-4">
            <span className="w-[150px] shrink-0">
              <Badge tone={f.kind === "conflict" || f.kind === "other_patient" || f.kind === "injection" ? "sky" : "outline"}>{`${f.id} · ${FLAG_LABELS[f.kind]}`}</Badge>
            </span>
            <span className="flex flex-1 flex-col gap-1.5 text-[15px]">
              <span>{f.text}</span>
              <span className="flex flex-wrap gap-1">
                {f.factIds.length && f.kind === "conflict"
                  ? [...shownFacts(f).map((id) => <FactChip key={id} fact={factById.get(id)} id={id} active={selected === id} onClick={() => onPick(id)} />), <MoreFacts key="more" flag={f} />]
                  : f.pages.map((n) => (
                      <button key={n} type="button" onClick={() => onPage(n)} className="rounded-[30px] border border-fog bg-cream px-2 py-0.5 font-mono text-[11px] hover:border-ink">
                        Page {n}
                      </button>
                    ))}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FactChip({ fact, id, active, onClick }: { fact?: Fact; id: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={fact ? `${fact.label}${fact.cites[0]?.quote ? `: "${fact.cites[0].quote}"` : ""}` : id}
      aria-label={`Show ${id} on page ${fact?.cites[0]?.page ?? "?"}${fact ? `: ${fact.label}` : ""}`}
      className={`inline-flex max-w-[280px] items-center gap-1 truncate rounded-[30px] border px-2 py-0.5 font-mono text-[11px] whitespace-nowrap hover:border-ink ${active ? "border-ink bg-sky/40" : "border-fog bg-cream"}`}
    >
      <span className="font-semibold">{id}</span>
      {fact ? <span className="truncate">· {fact.label}</span> : null}
    </button>
  );
}

/** A flag can cite many facts (a side conflict cites every page that names the side). Show the first
 * 3 of each side (6 when there are no sides); the flag's text already names every page. */
function shownFacts(f: Flag): string[] {
  return f.sides?.length ? f.sides.flatMap((side) => side.slice(0, 3)) : f.factIds.slice(0, 6);
}

function MoreFacts({ flag }: { flag: Flag }) {
  const more = flag.factIds.length - shownFacts(flag).length;
  return more > 0 ? <span className="self-center font-mono text-[11px] text-graphite">{`+${more} more`}</span> : null;
}

import { notFound } from "next/navigation";
import { connection } from "next/server";
import { PrintBar } from "@/components/chart/PrintBar";
import { LocalDay } from "@/components/LocalDay";
import { canView, requirePageUser } from "@/lib/auth";
import { getClinic } from "@/lib/clinic";
import { FLAG_LABELS } from "@/lib/flags";
import { ANSWER_LABELS, longDay } from "@/lib/format";
import { getChart } from "@/lib/store";
import type { Answer, Chart, Fact, Flag } from "@/lib/types";

/**
 * The questions and answers, print-ready (Print, or Save as PDF in the print dialog): each question,
 * its answer with the pages each sentence cites, the conflicts it touches, and the record's flags.
 */
export default async function TranscriptPage({ params }: PageProps<"/transcript/[id]">) {
  await connection();
  const user = await requirePageUser();
  const { id } = await params;
  const chart = await getChart(id);
  if (!chart || !canView(user, chart) || !chart.answers.length) notFound();
  const clinic = getClinic();
  const facts = chart.facts?.facts ?? [];
  const flags = chart.facts?.flags ?? [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const flagById = new Map(flags.map((f) => [f.id, f]));
  const usable = chart.pages.filter((p) => p.status === "ok").length;

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-6 px-6 py-10 font-serif print:max-w-none print:px-0 print:py-0">
      <PrintBar text={plainText(chart, byId, flagById)} backHref={`/charts/${chart.id}`} />

      <section className="flex flex-col gap-3 font-sans">
        <div className="flex flex-col text-[13px] text-graphite">
          <span className="font-medium text-ink">{clinic.name}</span>
          {[clinic.address, clinic.phone ? `Phone ${clinic.phone}` : null].filter(Boolean).join(" · ")}
        </div>
        <h1 className="text-[28px] font-medium tracking-[-0.02em]">Questions about the record</h1>
        <dl className="grid grid-cols-[160px_1fr] gap-y-1 text-[14px]">
          <dt className="text-graphite">Patient</dt>
          <dd>
            {chart.patient.name}
            {chart.patient.dob ? `, born ${longDay(chart.patient.dob)}` : ""}
            {chart.patient.sex ? `, ${chart.patient.sex}` : ""}
          </dd>
          <dt className="text-graphite">Records</dt>
          <dd>
            {chart.title}, {chart.pages.length} pages ({usable} used{chart.pages.length - usable ? `, ${chart.pages.length - usable} excluded or repeated` : ""})
          </dd>
          <dt className="text-graphite">Asked by</dt>
          <dd>
            {chart.provider.name}, <LocalDay iso={chart.answers[chart.answers.length - 1].at} />
          </dd>
        </dl>
      </section>

      <ol className="flex flex-col gap-6">
        {chart.answers.map((a, i) => (
          <li key={a.id} className="flex flex-col gap-2 break-inside-avoid border-t border-fog pt-4">
            <h2 className="font-sans text-[16px] font-semibold">
              {i + 1}. {a.question}
            </h2>
            <p className="font-sans text-[12px] text-graphite">{ANSWER_LABELS[a.status]}</p>
            <AnswerBody a={a} byId={byId} />
            {a.flagIds.map((fid) => flagById.get(fid)).filter((f): f is Flag => Boolean(f)).map((f) => (
              <p key={f.id} className="font-sans text-[13px]">
                <span className="font-semibold">
                  {f.id} {FLAG_LABELS[f.kind]}:
                </span>{" "}
                {f.text}
              </p>
            ))}
          </li>
        ))}
      </ol>

      {flags.length ? (
        <section className="flex flex-col gap-2 border-t border-ink pt-4 font-sans text-[13px]">
          <h2 className="text-[14px] font-semibold tracking-[0.02em] uppercase">Found in the records</h2>
          <ul className="flex flex-col gap-1">
            {flags.map((f) => (
              <li key={f.id}>
                <span className="font-semibold">
                  {f.id} {FLAG_LABELS[f.kind]}:
                </span>{" "}
                {f.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <footer className="border-t border-fog pt-3 font-sans text-[12px] text-graphite">
        Answered with Sully from the facts on the pages; every sentence cites its pages. Plain code checked each sentence against the facts it cites. Read the cited pages before you act on an answer. Not medical or legal advice.
      </footer>
    </div>
  );
}

const cite = (ids: string[], byId: Map<string, Fact>) => {
  const pages = [...new Set(ids.flatMap((i) => byId.get(i)?.cites.map((c) => c.page) ?? []))].sort((a, b) => a - b);
  return pages.length ? `(${pages.length === 1 ? "p." : "pp."} ${pages.join(", ")})` : "";
};

function AnswerBody({ a, byId }: { a: Answer; byId: Map<string, Fact> }) {
  if (a.status === "not_in_record" || a.status === "removed") {
    return (
      <p className="text-[15px] leading-relaxed">
        {a.status === "not_in_record" ? "The record does not answer this." : "No answer passed the checks."}
        {a.closest.length ? ` Closest facts: ${a.closest.map((id) => `${byId.get(id)?.label ?? id} ${cite([id], byId)}`).join("; ")}.` : ""}
      </p>
    );
  }
  return (
    <p className="text-[15px] leading-relaxed">
      {a.sentences.map((s) => `${s.text}${s.note ? ` ${s.note}` : ""} ${cite(s.facts, byId)}`).join(" ")}
      {a.status === "partly" ? " The record answers only part of this question." : ""}
    </p>
  );
}

function plainText(chart: Chart, byId: Map<string, Fact>, flagById: Map<string, Flag>): string {
  const out = [`Questions about the record: ${chart.patient.name}`, `${chart.title}, ${chart.pages.length} pages`, ""];
  chart.answers.forEach((a, i) => {
    out.push(`${i + 1}. ${a.question}`);
    if (a.status === "not_in_record" || a.status === "removed") out.push(a.status === "not_in_record" ? "The record does not answer this." : "No answer passed the checks.");
    else out.push(a.sentences.map((s) => `${s.text}${s.note ? ` ${s.note}` : ""} ${cite(s.facts, byId)}`).join(" ") + (a.status === "partly" ? " The record answers only part of this question." : ""));
    for (const fid of a.flagIds) {
      const f = flagById.get(fid);
      if (f) out.push(`${f.id} ${FLAG_LABELS[f.kind]}: ${f.text}`);
    }
    out.push("");
  });
  return out.join("\n").trim();
}

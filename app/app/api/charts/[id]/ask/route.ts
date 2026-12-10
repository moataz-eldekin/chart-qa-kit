import { NextResponse } from "next/server";
import { requireChartAccess } from "@/lib/auth";
import { toAppError } from "@/lib/errors";
import { errorResponse, readJsonBody } from "@/lib/http";
import { askQuestion, AskError } from "@/lib/pipeline";
import { getChart } from "@/lib/store";
import { SullyError } from "@/lib/sully";

export const maxDuration = 120;

/**
 * POST /api/charts/[id]/ask {question}: answer one question from the chart's facts (Sully M1, plus
 * one rewrite if a plain-code check fails). Waits for the answer, usually 3 to 15 seconds.
 * Owner only. Returns {chart, answer}.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/charts/[id]/ask">) {
  const access = await requireChartAccess((await ctx.params).id, true);
  if (access instanceof NextResponse) return access;
  const body = (await readJsonBody(request)) ?? {};
  const question = typeof body.question === "string" ? body.question : "";
  try {
    const r = await askQuestion(access.chart.id, question, access.user.name);
    return NextResponse.json(r);
  } catch (err) {
    if (err instanceof AskError) return errorResponse({ title: err.title, message: err.message }, err.status);
    const chart = await getChart(access.chart.id);
    const appError = err instanceof SullyError ? err.appError : toAppError(err);
    return NextResponse.json({ error: appError, chart }, { status: 502 });
  }
}

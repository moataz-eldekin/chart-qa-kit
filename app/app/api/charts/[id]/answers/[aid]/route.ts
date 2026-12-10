import { NextResponse } from "next/server";
import { requireChartAccess } from "@/lib/auth";
import { errorResponse } from "@/lib/http";
import { updateChart } from "@/lib/store";

/** DELETE /api/charts/[id]/answers/[aid]: remove one question and its answer from the chart. Owner only. */
export async function DELETE(_request: Request, ctx: RouteContext<"/api/charts/[id]/answers/[aid]">) {
  const { id, aid } = await ctx.params;
  const access = await requireChartAccess(id, true);
  if (access instanceof NextResponse) return access;
  if (!access.chart.answers.some((a) => a.id === aid)) return errorResponse({ title: "Not found", message: "That answer does not exist." }, 404);
  const chart = await updateChart(id, (c) => void (c.answers = c.answers.filter((a) => a.id !== aid)));
  return NextResponse.json({ chart });
}

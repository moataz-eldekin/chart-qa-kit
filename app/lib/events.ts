/**
 * Read, the visits: plain code turns the pages and their facts into one visit per encounter, study, procedure, call or fill. No model here.
 *
 *   documents   pages next to each other with the same date, kind and facility are one document
 *   visits      one per encounter, study, procedure, call or form; documents of the same encounter
 *               (an ED note and its discharge instructions, an op note and its anesthesia record)
 *               share a visit; a pharmacy fill history gives one per fill date; letters, fax
 *               covers, bills and applications are not visits
 *   facts       a visit holds the facts on its pages dated that day (a history mentioned in a note,
 *               "neck strain in 2019", stays out of the visit)
 *   missing     a billed date of service with no record, or a record the file refers to that it
 *               does not contain
 *   scores      pain 0-10 and index scores (NDI, ODI, QuickDASH, Braden ...) over time
 */
import { datesIn } from "./checks";
import { daysBetween } from "./dates";
import type { ChronoEvent, EventKind, Fact, Flag, Page, ScoreRow } from "./types";

export const KIND_LABEL: Record<EventKind, string> = {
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
  not_medical: "Not a medical record",
};

/** When the extractor gives no kind, the document type's words decide. */
const KIND_WORDS: Array<[RegExp, EventKind]> = [
  [/fax|cover|transmittal|request|authori[sz]ation|ledger|billing|statement of account|invoice|itemi[sz]ed|application|first report|employer|complaint|letter|certification/i, "not_medical"],
  [/death certificate|certificate of death/i, "death"],
  [/emergency|\bED\b|\bER\b/i, "emergency"],
  [/urgent care|walk-?in/i, "urgent_care"],
  [/discharge summary/i, "discharge"],
  [/history and physical|\bH&P\b|admission/i, "hospital_admission"],
  [/progress note|nursing note|inpatient|daily note \(hospital\)/i, "inpatient_note"],
  [/operative|op note|anesthesia|surgery|surgical/i, "surgery"],
  [/injection|procedure|epidural|block|ablation/i, "procedure"],
  [/radiology|imaging|x-?ray|\bXR\b|\bCT\b|\bMRI\b|ultrasound|scan/i, "imaging"],
  [/patholog|biopsy|surgical specimen/i, "pathology"],
  [/lab|laboratory|chemistry|cbc|panel/i, "lab"],
  [/physical therapy|occupational therapy|\bPT\b|\bOT\b|therapy|rehab/i, "therapy"],
  [/behavioral|psych|counsel|mental health/i, "behavioral_health"],
  [/phone|telephone|nurse line|advice line|call/i, "phone_call"],
  [/pharmacy|fill history|dispens|prescription history/i, "pharmacy"],
  [/independent medical|\bIME\b|functional capacity|\bFCE\b|disability exam|impairment rating/i, "evaluation"],
  [/physician statement|\bAPS\b|work status|return to work|duty status/i, "medical_form"],
];

/** Papers about the claim, not care: whatever kind the extractor gave, they are never a visit. */
const NOT_CARE = /\b(first report of (injury|illness)|employer'?s? (first )?report|incident report|claim form|records? request|authorization|fax cover|cover sheet|ledger|statement of account|itemized (bill|statement)|insurance application|application for [a-z ]{0,25}insurance|medical questionnaire|complaint letter)\b/i;

export function kindOf(p: Page): EventKind {
  const t = p.header?.docType ?? "";
  if (NOT_CARE.test(t)) return "not_medical";
  if (p.header?.kind) return p.header.kind;
  return KIND_WORDS.find(([re]) => re.test(t))?.[1] ?? "office_visit";
}

/** Kinds whose documents on one date at one facility are one encounter. Imaging, labs and pathology never join: each report is its own visit. */
const ENCOUNTER: Partial<Record<EventKind, string>> = {
  office_visit: "visit",
  emergency: "ed",
  urgent_care: "uc",
  hospital_admission: "admit",
  inpatient_note: "inpatient",
  discharge: "discharge",
  surgery: "surgery",
  therapy: "therapy",
  behavioral_health: "bh",
  phone_call: "phone",
  evaluation: "eval",
  medical_form: "form",
  death: "death",
};

const FACILITY_STOP = new Set(["the", "of", "and", "at", "inc", "llc", "pc", "pllc", "md", "dept", "department", "center", "centre", "clinic", "hospital", "medical", "health", "associates", "group"]);
/** "Riverside Regional Medical Center - Emergency Department" -> "riverside regional". */
export function facilityKey(name: string | null | undefined): string {
  const words = (name ?? "").toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w && !FACILITY_STOP.has(w));
  return words.slice(0, 2).join(" ");
}
const sameFacility = (a: string | null | undefined, b: string | null | undefined) => {
  const ka = facilityKey(a);
  const kb = facilityKey(b);
  if (!ka || !kb) return true;
  return ka === kb || ka.split(" ")[0] === kb.split(" ")[0];
};

const minutes = (t: string | null | undefined) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
const PAGE_N_OF = /\bpage\s*([2-9]|\d{2})\s*(of|\/)\s*\d+\b|\bcontinued\b|\(cont(inued|'d)?\.?\)/i;

type Doc = { pages: Page[]; date: string | null; time: string | null; kind: EventKind; facility: string | null; provider: string | null; title: string };

/** Pages next to each other that are one document: page 2 says it continues, or repeats the same header. */
function documents(pages: Page[]): Doc[] {
  const docs: Doc[] = [];
  let prev: Doc | undefined;
  for (const p of pages) {
    if (p.status !== "ok") {
      prev = undefined;
      continue;
    }
    const h = p.header;
    const kind = kindOf(p);
    const last = prev?.pages[prev.pages.length - 1];
    const continues =
      prev &&
      last &&
      last.n === p.n - 1 &&
      kind === prev.kind &&
      kind !== "pharmacy" &&
      (h?.date ?? prev.date) === prev.date &&
      sameFacility(h?.facility, prev.facility) &&
      (PAGE_N_OF.test(p.text.slice(0, 600)) || (h?.date !== null && h?.date === prev.date && (h?.docType ?? "").toLowerCase() === prev.title.toLowerCase()));
    if (continues && prev) {
      prev.pages.push(p);
      prev.time ??= h?.time ?? null;
      prev.provider ??= h?.author ?? null;
      continue;
    }
    prev = { pages: [p], date: h?.date ?? null, time: h?.time ?? null, kind, facility: h?.facility ?? null, provider: h?.author ?? null, title: h?.docType ?? KIND_LABEL[kind] };
    docs.push(prev);
  }
  return docs;
}

/** Facts that belong in a visit: on its pages, dated that day (or by the page). Bills and references feed the flags instead. */
function rowFacts(facts: Fact[], pages: number[], date: string | null): Fact[] {
  const on = new Set(pages);
  return facts.filter((f) => {
    if (f.type === "billed" || f.type === "record_ref") return false;
    if (!f.cites.some((c) => on.has(c.page))) return false;
    if (f.type === "incident") return true;
    if (!f.date || f.dateFrom === "page" || !date) return true;
    if (f.date === date) return true;
    // A month-only date ("05/2024") in a note is history, not this visit.
    return false;
  });
}

const DATED_KINDS = new Set(["encounter", "procedure", "imaging", "lab"]);

/** A page that is a log of dated entries rather than one visit. */
const LOG = /\b(log|flow ?sheet|weekly|tracking|turning|repositioning|skin (check|assessment)s?|intake and output|MAR)\b/i;
const ENTRY_TYPES = new Set<Fact["type"]>(["exam", "vital", "function", "symptom", "procedure", "plan", "other"]);

export function buildEvents(pages: Page[], facts: Fact[], keyDate?: string): ChronoEvent[] {
  const docs = documents(pages);
  type Draft = Omit<ChronoEvent, "id" | "pre" | "day"> & { docs: Doc[] };
  const rows: Draft[] = [];

  for (const d of docs) {
    if (d.kind === "not_medical") continue;
    const nums = d.pages.map((p) => p.n);
    if (d.kind === "pharmacy") {
      // One row per fill date.
      const fills = facts.filter((f) => f.type === "medication" && f.date && f.cites.some((c) => nums.includes(c.page)));
      const byDate = new Map<string, Fact[]>();
      for (const f of fills) byDate.set(f.date!, [...(byDate.get(f.date!) ?? []), f]);
      for (const [date, fs] of byDate) rows.push({ date, time: null, kind: "pharmacy", title: d.title, facility: d.facility, provider: null, pages: [...new Set(fs.flatMap((f) => f.cites.map((c) => c.page)).filter((n) => nums.includes(n)))], factIds: fs.map((f) => f.id), docs: [d] });
      continue;
    }
    // A log or flowsheet (weekly skin checks, a turning log, a vitals sheet) gives one row per dated entry.
    if (LOG.test(d.title ?? "")) {
      const entries = facts.filter((f) => ENTRY_TYPES.has(f.type) && f.dateFrom === "fact" && f.date && f.cites.some((c) => nums.includes(c.page)));
      const byDate = new Map<string, Fact[]>();
      for (const f of entries) byDate.set(f.date!, [...(byDate.get(f.date!) ?? []), f]);
      if (byDate.size >= 2) {
        for (const [date, fs] of byDate) rows.push({ date, time: null, kind: d.kind, title: d.title, facility: d.facility, provider: d.provider, pages: [...new Set(fs.flatMap((f) => f.cites.map((c) => c.page)).filter((n) => nums.includes(n)))], factIds: fs.map((f) => f.id), docs: [d] });
        continue;
      }
    }
    // A document with no date of its own takes the date its own encounter, procedure or study fact states.
    let date = d.date;
    if (!date) {
      const dated = facts.filter((f) => DATED_KINDS.has(f.type) && f.dateFrom === "fact" && f.date && f.cites.some((c) => nums.includes(c.page)));
      const counts = new Map<string, number>();
      for (const f of dated) counts.set(f.date!, (counts.get(f.date!) ?? 0) + 1);
      date = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    }
    const mine = rowFacts(facts, nums, date);
    // Join an earlier row of the same encounter: same date, same facility, same kind of encounter, within six hours.
    const group = ENCOUNTER[d.kind];
    const join =
      group && date
        ? rows.find((r) => {
            // Discharge instructions or an after-visit summary belong to that day's visit at that place.
            const handout = /\b(instructions|after.?visit summary|avs)\b/i.test(d.title ?? "");
            if (r.date !== date || (ENCOUNTER[r.kind] !== group && !(handout && ENCOUNTER[r.kind])) || !sameFacility(r.facility, d.facility)) return false;
            const a = minutes(r.time);
            const b = minutes(d.time);
            return a === null || b === null || Math.abs(a - b) <= 360;
          })
        : undefined;
    if (join) {
      join.docs.push(d);
      join.pages = [...join.pages, ...nums];
      join.factIds = [...new Set([...join.factIds, ...mine.map((f) => f.id)])];
      if (!join.title.toLowerCase().includes((d.title ?? "").toLowerCase())) join.title = `${join.title} + ${d.title}`;
      join.time ??= d.time;
      join.provider ??= d.provider;
      continue;
    }
    rows.push({ date, time: d.time, kind: d.kind, title: d.title, facility: d.facility, provider: d.provider, pages: nums, factIds: mine.map((f) => f.id), docs: [d] });
  }

  rows.sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || (a.time ?? "99").localeCompare(b.time ?? "99") || a.pages[0] - b.pages[0]);
  return rows.map(({ docs: _d, ...r }, i) => {
    void _d;
    return {
      ...r,
      id: `E${i + 1}`,
      pages: [...new Set(r.pages)].sort((a, b) => a - b),
      pre: keyDate && r.date ? r.date < keyDate : null,
      day: keyDate && r.date ? daysBetween(keyDate, r.date) : null,
    };
  });
}

// ---------- Missing records ----------

const STOP = new Set(["the", "and", "for", "from", "with", "per", "report", "reports", "record", "records", "note", "notes", "result", "results", "study", "visit", "visits", "test", "dated", "date", "all", "any", "copy", "copies", "documentation", "office", "patient", "your", "our", "his", "her", "was", "were", "showed", "shows", "normal", "abnormal", "2024", "2025", "2026"]);
const words = (t: string) => (t.toLowerCase().match(/[a-z][a-z0-9/-]{2,}/g) ?? []).filter((w) => !STOP.has(w));
/** Words a row of each kind answers to, so "PT notes" finds a therapy row and "EMG" a procedure. */
const KIND_ALIASES: Partial<Record<EventKind, string[]>> = {
  therapy: ["physical", "therapy", "pt", "rehab", "occupational", "ot"],
  evaluation: ["fce", "functional", "capacity", "evaluation", "ime", "independent", "exam", "examination"],
  imaging: ["mri", "ct", "x-ray", "xray", "radiograph", "ultrasound", "imaging", "radiology", "scan"],
  surgery: ["surgery", "operative", "op", "arthroscopy", "repair", "surgical"],
  office_visit: ["consult", "consultation", "follow-up", "followup", "post-op", "postop", "post-operative", "postoperative", "clinic", "orthopedic", "ortho", "office", "spine", "neurology"],
  lab: ["lab", "labs", "blood", "cbc", "panel"],
  procedure: ["injection", "emg", "ncs", "emg/ncs", "nerve", "conduction", "epidural", "esi", "block"],
  emergency: ["emergency", "ed", "er"],
  pathology: ["pathology", "biopsy"],
  behavioral_health: ["counseling", "therapy", "psych", "behavioral"],
};
function rowWords(e: ChronoEvent, facts: Map<string, Fact>): Set<string> {
  const ws = new Set(words(`${e.title} ${e.facility ?? ""} ${e.provider ?? ""} ${e.factIds.map((id) => facts.get(id)?.name ?? "").join(" ")}`));
  for (const w of KIND_ALIASES[e.kind] ?? []) ws.add(w);
  return ws;
}
const NEAR_DAYS = 3;
/** Words that make a reference on a request page a record rather than a person. */
const RECORD_WORDS = /\b(records?|notes?|reports?|results?|summary|summaries|statement|questionnaire|application|log|films?|images?|chart|bills?|billing|ledger|mri|ct|x-?rays?|emg|ncs|ekg|ecg|labs?|pathology|imaging|therapy|visits?|police|telephone|calls?|orders?|consult\w*|evaluation|exam\w*|audit trail|flowsheets?|mar)\b/i;
/** Words that do not say which record is meant. */
const GENERIC = new Set(["records", "record", "notes", "note", "visit", "visits", "office", "most", "recent", "prior", "previous", "last", "first", "treated", "seen", "here", "the", "all", "any", "copy", "copies", "medical", "report", "reports", "reviewed", "follow-up", "patient", "condition", "this", "for", "from", "with", "and", "date", "dates"]);

/**
 * Records the file proves exist but does not contain. A bill for a date of service with no row
 * that day at that provider; a test, visit or report the records refer to, with no row of it
 * near its date (or anywhere, when undated, only for a records request).
 */
export function missingRecords(events: ChronoEvent[], facts: Fact[], pages: Page[]): Array<Omit<Flag, "id">> {
  const out: Array<Omit<Flag, "id">> = [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const page = new Map(pages.map((p) => [p.n, p]));
  const dated = events.filter((e) => e.date);
  const span = dated.length ? [dated[0].date!, dated[dated.length - 1].date!] : null;

  const seenBill = new Set<string>();
  // A payment, adjustment or balance line is not a service.
  const NOT_SERVICE = /\b(payment|paid|adjustment|write-?off|balance|refund|copay received|deposit|transfer)\b/i;
  for (const b of facts.filter((f) => f.type === "billed" && f.date && !NOT_SERVICE.test(f.name))) {
    const pg = page.get(b.cites[0].page);
    // The letterhead (the page's first line) when the extractor gave no facility for a ledger.
    const head = pg?.text.split("\n").map((l) => l.trim()).find((l) => /[a-z]{3}/i.test(l) && l.length < 80 && !/\b(fax|page|from|to)\b\s*:?\s*\d/i.test(l)) ?? null;
    // A facility name the extractor gives must be on the page (it can misspell one); else the letterhead.
    const given = pg?.header?.facility && pg.text.toLowerCase().includes(pg.header.facility.toLowerCase().split(/[\s,]+/)[0]) ? pg.header.facility : null;
    const provider = given ?? (head ? head.replace(/\b([A-Z])([A-Z]+)\b/g, (_m, a: string, r: string) => a + r.toLowerCase()) : null);
    const has = events.some((e) => e.date === b.date && (sameFacility(e.facility, provider) || !provider));
    const key = `${b.date}|${facilityKey(provider)}`;
    if (has || seenBill.has(key)) continue;
    seenBill.add(key);
    out.push({ kind: "missing", text: `Billed ${b.name}${provider ? ` at ${provider}` : ""} on ${b.date} (page ${b.cites[0].page}), but the file has no record of that visit.`, pages: [b.cites[0].page], factIds: [b.id] });
  }

  // "Did not need x-rays today" names a study that was never done.
  const NOT_DONE = /\b(did not need|didn'?t need|no need for|not needed|not (ordered|done|obtained|indicated|performed)|declined|deferred|refused|was not)\b/i;
  // A test result told on another day's page ("EMG/NCS on 07/15/2026 was normal") is a reference to that test's report.
  const pageDate = new Map(pages.map((p) => [p.n, p.header?.date ?? null]));
  const told = (f: Fact) => ["imaging", "procedure"].includes(f.type) && f.dateFrom === "fact" && !f.monthOnly && Boolean(f.date) && f.cites.every((c) => pageDate.get(c.page) && pageDate.get(c.page) !== f.date);
  for (const r of facts.filter((f) => (f.type === "record_ref" || told(f)) && !f.negative && !NOT_DONE.test(`${f.name} ${f.value ?? ""} ${f.cites[0]?.quote ?? ""}`))) {
    const pg = page.get(r.cites[0].page);
    const request = kindOf(pg ?? ({ header: null } as unknown as Page)) === "not_medical";
    const want = words(`${r.name} ${r.value ?? ""}`);
    if (!want.length) continue;
    // A request page also names people ("Personal physician: Lena Abernathy, DO"): only a named record counts.
    if (request && !RECORD_WORDS.test(`${r.name} ${r.value ?? ""}`)) continue;
    // A request that names a provider ("Kestrel Spine Center records: office notes") wants that provider.
    const lead = r.name.split(/[:,(]/)[0].trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const byName = request && /^[A-Z][a-z]+$/.test(r.name.split(/\s+/)[0] ?? "") && !GENERIC.has(lead) && /\b(records?|notes|center|clinic|hospital|medicine|imaging|therapy|orthopa?edics|associates|group|practice)\b/i.test(r.name);
    const specific = want.filter((w) => !GENERIC.has(w));
    const matches = (e: ChronoEvent) => {
      if (byName) return `${e.facility ?? ""} ${e.title} ${e.provider ?? ""}`.toLowerCase().includes(lead);
      // "Most recent visit", "prior office visit": any row that day.
      if (!specific.length) return true;
      const ws = rowWords(e, byId);
      return specific.some((w) => ws.has(w));
    };
    let found: boolean;
    // "Post-operative visit notes: 06/24/2026 and 08/07/2026" names two records: check each date.
    const named = [...new Set(datesIn(`${r.name} ${r.value ?? ""} ${r.cites[0]?.quote ?? ""}`).filter((x) => x.length === 10))];
    if (named.length > 1) {
      for (const when of named) {
        if (!request && span && when < span[0]) continue;
        if (dated.some((e) => Math.abs(daysBetween(e.date!, when)) <= NEAR_DAYS && matches(e))) continue;
        out.push({ kind: "missing", text: request ? `Page ${r.cites[0].page} requests ${r.name.replace(/:.*$/, "")} on ${when}, and the file does not contain it.` : `Page ${r.cites[0].page} refers to ${r.name.replace(/:.*$/, "")} on ${when}, but that record is not in the file.`, pages: [r.cites[0].page], factIds: [r.id] });
      }
      continue;
    }
    if (r.date && r.dateFrom === "fact") {
      // A record dated before the file's first row is history ("an MRI in 2019"), not a missing part of this file.
      if (!request && span && r.date < span[0]) continue;
      if (r.monthOnly) found = dated.some((e) => e.date!.slice(0, 7) === r.date!.slice(0, 7) && matches(e));
      else found = dated.some((e) => Math.abs(daysBetween(e.date!, r.date!)) <= NEAR_DAYS && matches(e));
    } else {
      if (!request) continue;
      found = events.some(matches);
    }
    // A requested record the file holds as a form or letter, not as a row ("Application Part B, Medical Questionnaire").
    if (!found && request && specific.length) {
      found = pages.some((p) => {
        if (p.n === r.cites[0].page || p.status !== "ok") return false;
        const dt = new Set(words(p.header?.docType ?? ""));
        return specific.filter((w) => dt.has(w)).length >= Math.min(2, specific.length);
      });
    }
    if (found) continue;
    const when = r.date && r.dateFrom === "fact" ? (r.monthOnly ? ` from ${r.date.slice(0, 7)}` : ` on ${r.date}`) : "";
    out.push({
      kind: "missing",
      text: request ? `Page ${r.cites[0].page} requests ${r.name}${when}, and the file does not contain it.` : `Page ${r.cites[0].page} refers to ${r.name}${when}${r.value ? ` (${r.value})` : ""}, but that record is not in the file.`,
      pages: [r.cites[0].page],
      factIds: [r.id],
    });
  }
  // A test a note describes with its date ("EMG/NCS on 07/15/2026 was normal") that no row near that date is.
  const TOLD = /\b(EMG(?:\/NCS)?|NCS|nerve conduction(?: stud(?:y|ies))?|MRI|CT scan|x-?rays?|ultrasound|echocardiogram|FCE|functional capacity evaluation)\b[^.;\n]{0,25}?\b(?:on|dated|from)\s+(\d{1,2}\/\d{1,2}\/\d{2,4}|[A-Z][a-z]{2,8}\.? \d{1,2},? \d{4})/g;
  const toldSeen = new Set<string>();
  for (const p of pages) {
    if (p.status !== "ok") continue;
    for (const m of p.text.matchAll(TOLD)) {
      const date = datesIn(m[2])[0];
      if (!date || date.length !== 10 || date === p.header?.date || (span && date < span[0])) continue;
      const test = m[1];
      const want = test.toLowerCase().split(/[\s/]+/).filter((w) => w.length > 1 && !GENERIC.has(w));
      const key = `${date}|${want.join(" ")}`;
      if (toldSeen.has(key)) continue;
      toldSeen.add(key);
      const near = events.some((e) => e.date && Math.abs(daysBetween(e.date, date)) <= NEAR_DAYS && want.some((w) => rowWords(e, byId).has(w)));
      if (near || out.some((x) => x.kind === "missing" && x.pages.includes(p.n) && x.text.includes(date))) continue;
      out.push({ kind: "missing", text: `Page ${p.n} refers to ${test} on ${date}, but that record is not in the file.`, pages: [p.n], factIds: [] });
    }
  }
  // A log the notes cite ("turned every 2 hours per the turning log") that no page of the file is.
  const logs = new Set<string>();
  for (const p of pages) {
    if (p.status !== "ok") continue;
    for (const m of p.text.matchAll(/\b(?:per|see|documented (?:in|on)|according to|recorded (?:in|on))\s+(?:the\s+)?([a-z][a-z/&-]*(?:\s[a-z][a-z/&-]*){0,2})\s+(log|flowsheet|flow sheet)\b/gi)) {
      const what = m[1].toLowerCase();
      const name = `${what} ${m[2].toLowerCase()}`;
      if (logs.has(name)) continue;
      logs.add(name);
      const first = what.split(/\s+/)[0];
      if (pages.some((q) => q.status === "ok" && new RegExp(`\\b${first}`, "i").test(q.header?.docType ?? "") && /log|flow ?sheet/i.test(q.header?.docType ?? ""))) continue;
      out.push({ kind: "missing", text: `Page ${p.n} cites the ${name}, and the file does not contain it.`, pages: [p.n], factIds: [] });
    }
  }
  return out;
}

// ---------- Scores over time ----------

const INDEX = /\b(NDI|neck disability index|ODI|oswestry|quick ?-?dash|\bDASH\b|LEFS|lower extremity functional scale|braden|PHQ-?9|GAD-?7|SCARED|CPSS(?:-?5)?|PCL-?5|CRAFFT|MMSE|MoCA|PSC-?17|pediatric symptom checklist|vancouver scar scale|VSS|PAINAD|CAT(?!\s*scan)|COPD assessment test|mMRC)\b/i;
const PAIN = /\bpain\b|\bVAS\b|\bNPRS\b|\bNRS\b/i;

function measureOf(f: Fact): { measure: string; value: string } | null {
  const t = `${f.name} ${f.value ?? ""}`;
  const idx = t.match(INDEX);
  if (idx) {
    // "improved from 46% to 32%" restates two scores; each has its own fact.
    if (/\bfrom\b[^.;]*\d[^.;]*\bto\b/i.test(`${f.value ?? ""} ${f.cites[0]?.quote ?? ""}`)) return null;
    // "23/50 = 46%": the percent is the score the record reports. "Sensory 3, ... Total 16": the total.
    const src = `${f.value ?? ""} ${f.value ? "" : f.name}`;
    const total = `${f.name} ${f.value ?? ""}`.match(/\b(?:total|score)\b[^0-9]{0,12}(\d+(?:\.\d+)?(?:\s*\/\s*\d+)?)/i);
    const v = src.match(/\d+(?:\.\d+)?\s*%/) ?? (total ? [total[1]] : null) ?? src.match(/\d+(?:\.\d+)?\s*\/\s*\d+|\b\d+(?:\.\d+)?\b/) ?? `${f.name}`.match(/\b\d+(?:\.\d+)?\b/);
    if (!v) return null;
    const raw = idx[1].toLowerCase().replace(/\s+/g, " ");
    const NAMES: Array<[RegExp, string]> = [[/^(ndi|neck disability index)$/, "NDI"], [/^(odi|oswestry)$/, "ODI"], [/^quick ?-?dash$/, "QuickDASH"], [/^dash$/, "DASH"], [/^(lefs|lower extremity functional scale)$/, "LEFS"], [/^braden$/, "Braden"], [/^(psc-?17|pediatric symptom checklist)$/, "PSC-17"], [/^(vss|vancouver scar scale)$/, "Vancouver Scar Scale"], [/^(cat|copd assessment test)$/, "CAT"], [/^mmrc$/, "mMRC"], [/^painad$/, "PAINAD"], [/^moca$/, "MoCA"], [/^cpss/, "CPSS-5"]];
    const name = NAMES.find(([re]) => re.test(raw))?.[1] ?? idx[1].toUpperCase();
    return { measure: name, value: v[0].replace(/\s+/g, "") };
  }
  const pain = t.match(/\b(\d{1,2}(?:\.\d)?)\s*\/\s*10\b/);
  if (pain && (PAIN.test(t) || f.type === "symptom") && Number(pain[1]) <= 10) return { measure: "Pain (0-10)", value: `${pain[1]}/10` };
  return null;
}

export function scoresOf(facts: Fact[], events: ChronoEvent[]): ScoreRow[] {
  const rowOf = new Map<string, string>();
  for (const e of events) for (const id of e.factIds) if (!rowOf.has(id)) rowOf.set(id, e.id);
  const seen = new Set<string>();
  const out: ScoreRow[] = [];
  for (const f of facts) {
    if (!["symptom", "function", "exam", "other", "vital", "diagnosis"].includes(f.type)) continue;
    const m = measureOf(f);
    if (!m) continue;
    const key = `${f.date}|${m.measure}|${m.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ date: f.date, measure: m.measure, value: m.value, factId: f.id, page: f.cites[0].page, eventId: rowOf.get(f.id) });
  }
  return out.sort((a, b) => a.measure.localeCompare(b.measure) || (a.date ?? "9999").localeCompare(b.date ?? "9999"));
}

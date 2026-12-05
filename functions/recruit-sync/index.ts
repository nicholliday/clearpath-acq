// recruit-sync (Dec 5, Nic: "i also want the metrics tracked on what the metrics are to hire a rock star")
// Mirrors the GHL RECRUITING pipeline into public.recruit_candidates for the owner app's Hiring tab.
//  - Read-only on GHL (GET only). Stores name, stage and stage timestamps. No phone or email.
//  - "Reached" a funnel step = reached that stage or any later one (GHL stageTime history).
//    A stage held < 1 minute (a mis-drag) is ignored unless the candidate is still in it.
//  - Rows for opportunities no longer in the pipeline are removed.
// Runs every 15 min (pg_cron job recruit-sync-15m). {"dry":true} returns the rows without writing.
import { createClient } from "npm:@supabase/supabase-js@2";
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const GHL = Deno.env.get("GHL_TOKEN")!;
const LOC = "X3V3CEzeEFuuMMN2MsM7", PIPE = "Lo84waMR5sXPmw3TtaUd";
const STAGES: Record<string, string> = {
  "22a7beed-2ce7-4039-8905-95e1769a1fa4": "New Applicant", "38b3155f-f15c-4ac8-9287-efe85a3d0284": "Contacted",
  "082016b1-977c-487c-a581-a1a294a21b92": "Replied", "30753a6d-087d-4bc7-9114-e71f5da841a3": "Potential Hire",
  "65c425f7-67b0-4bc8-9441-25d903c65a20": "Interview Booked", "939f08d2-291a-4c4e-b49e-5f598554ade5": "Offer Made",
  "39ad92d8-e49c-4c6a-aa80-b4dddfa58bc9": "Needs a base", "5315877a-9576-4fb4-b570-1fbd0793cebf": "Maybe one day",
  "7c1b41b4-5f4b-424c-ac43-1f33d048c7da": "1/100 Candidate", "b1ffda76-ffad-4ea5-be8f-4eef751a94ff": "Hired",
  "27178358-f6b8-46c8-8d62-b4b624552ec4": "Hired and didnt work out", "b369c4b7-f958-456e-8c54-c9f0cd4abdaa": "i dont want",
  "8aca6a0f-40be-41ba-9b73-bb1a04f4d3f9": "STOP",
};
// funnel rank: 0 applied, 1 contacted, 2 replied, 3 shortlisted, 4 interview, 5 offer, 6 hired
const RANK: Record<string, number> = { "New Applicant": 0, "Contacted": 1, "Replied": 2, "Potential Hire": 3, "1/100 Candidate": 3,
  "Interview Booked": 4, "Offer Made": 5, "Hired": 6, "Hired and didnt work out": 6 };
const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

Deno.serve(async (req) => {
  let b: any = {}; try { b = await req.json(); } catch { /* */ }
  const dry = !!b.dry;
  const opps: any[] = [];
  for (let page = 1; page <= 30; page++) {
    const url = `https://services.leadconnectorhq.com/opportunities/search?location_id=${LOC}&pipeline_id=${PIPE}&status=all&limit=100&page=${page}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${GHL}`, Version: "2021-07-28" } });
    if (!r.ok) return Response.json({ ok: false, status: r.status, body: await r.text() }, { status: 500 });
    const j = await r.json();
    const batch = j.opportunities ?? [];
    opps.push(...batch);
    if (batch.length < 100 || opps.length >= (j.meta?.total ?? 0)) break;
  }
  const now = new Date().toISOString();
  const rows = opps.map((o) => {
    const cur = STAGES[o.pipelineStageId] ?? "Other";
    const reached: Record<number, number> = {};
    for (const h of o.stageTime?.stages ?? []) {
      const nm = STAGES[h.stageId];
      if (!nm || !(nm in RANK)) continue;
      if (nm !== cur && (h.totalTimeSpentMs ?? 0) < 60000) continue;
      const r = RANK[nm], t = h.lastEventStartTime;
      if (t && (reached[r] == null || t < reached[r])) reached[r] = t;
    }
    if (cur in RANK && reached[RANK[cur]] == null) reached[RANK[cur]] = Date.parse(o.lastStageChangeAt ?? o.createdAt);
    const firstAt = (r: number) => { let best: number | null = null; for (const k in reached) if (+k >= r && (best == null || reached[k] < best)) best = reached[k]; return best; };
    return {
      opp_id: o.id, name: String(o.contact?.name ?? o.name ?? "").replace(/ - Indeed applicant$/i, "").trim(), stage: cur,
      applied_at: o.createdAt, stage_since: o.lastStageChangeAt ?? o.createdAt,
      video: (o.contact?.tags ?? []).includes("video-received"),
      contacted_at: iso(firstAt(1)), replied_at: iso(firstAt(2)), shortlisted_at: iso(firstAt(3)),
      interview_at: iso(firstAt(4)), offer_at: iso(firstAt(5)), hired_at: iso(firstAt(6)), synced_at: now,
    };
  });
  if (dry) return Response.json({ ok: true, dry, count: rows.length, rows });
  if (!rows.length) return Response.json({ ok: false, error: "GHL returned no recruiting opportunities; nothing changed" }, { status: 500 });
  const { error } = await db.from("recruit_candidates").upsert(rows, { onConflict: "opp_id" });
  if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
  const { error: delErr } = await db.from("recruit_candidates").delete().lt("synced_at", now);
  return Response.json({ ok: true, synced: rows.length, prune_error: delErr?.message ?? null });
});

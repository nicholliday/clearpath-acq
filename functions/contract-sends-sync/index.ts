// ============================================================
// CONTRACT SENDS SYNC (Dec 20 2026, Nic: "contracts sent -> signed ... life and death for it all to be accurate")
// Reads every envelope Nic's REAL DocuSign account has sent and saves the seller purchase contracts in
// public.contract_sends (ds_env = 'prod', template = 'docusign_sync'). The Owner app funnel counts them as
// "contracts sent" (one per seller, voided left out). No tagging - it runs on its own every 30 min.
//
// Seller contract = subject looks like a PSA / purchase contract / purchase agreement / novation / sub-to contract,
//   and NOT an assignment, amendment, extension, lease, addendum, memorandum, termination, release or hitch statement
//   (those are dispo / after-contract paperwork).
// Seller = first signer whose email is not Nic's.
// POST {} = last 14 days (cron) · {"days":150} = backfill · {"dry":true} = report only
// ============================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const DS = { oauth: "account.docusign.com", base: Deno.env.get("DOCUSIGN_BASE") || "https://na3.docusign.net", account: Deno.env.get("DOCUSIGN_ACCOUNT_ID") || "e470aba8-c9b4-4d69-a2dd-a39b70ff071d", user: Deno.env.get("DOCUSIGN_USER_ID") || "91a696c6-7af3-4014-bcd4-8e1e7363629b" };
const IK = Deno.env.get("DOCUSIGN_INTEGRATION_KEY") || "9c4186e0-5ebe-4e87-b010-fcd4a97a6d9f";
const NIC_EMAIL = "nicholliday@nhinvesting.net";

const SKIP = /assign|amend|extension|lease|addend|memorand|terminat|release|hitch|cancel|disclosure|w-?9|invoice|1099|nda|independent contractor|offer letter/i;
const SELLER = /\bpsa\b|purchase (contract|agreement)|purchase and sale|novation|sub-?to|real estate contract|sales contract/i;

const b64url = (b: Uint8Array | string) => {
  const s = typeof b === "string" ? btoa(unescape(encodeURIComponent(b))) : btoa(String.fromCharCode(...b));
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
function derLen(n: number): number[] { if (n < 128) return [n]; const out: number[] = []; while (n > 0) { out.unshift(n & 255); n >>= 8; } return [0x80 | out.length, ...out]; }
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const algo = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const oct = [0x04, ...derLen(pkcs1.length)];
  const body = [0x02, 0x01, 0x00, ...algo, ...oct];
  const seq = [0x30, ...derLen(body.length + pkcs1.length)];
  const out = new Uint8Array(seq.length + body.length + pkcs1.length);
  out.set(seq, 0); out.set(body, seq.length); out.set(pkcs1, seq.length + body.length);
  return out;
}
async function dsToken(): Promise<string> {
  const pem = (Deno.env.get("DOCUSIGN_PRIVATE_KEY") || "").replace(/\\n/g, "\n");
  if (!pem.includes("PRIVATE KEY")) throw new Error("DOCUSIGN_PRIVATE_KEY secret is missing");
  const isPkcs1 = /BEGIN RSA PRIVATE KEY/.test(pem);
  const raw = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", isPkcs1 ? pkcs1ToPkcs8(raw) : raw, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: IK, sub: DS.user, aud: DS.oauth, iat: now, exp: now + 3600, scope: "signature impersonation" }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + claims)));
  const r = await fetch(`https://${DS.oauth}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${b64url(sig)}` }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("DocuSign login failed: " + (j.error_description || j.error || r.status));
  return j.access_token;
}

function addressFrom(subject: string): string {
  return subject
    .replace(/^(complete with docusign:|please sign:|here is your signed document:)\s*/i, "")
    .replace(/\.pdf$/i, "")
    .replace(/\b(psa( tx| tn)?|purchase (contract|agreement)( for your review)?|updated|novation agreement|& novation|sub-?to course contract)\b/gi, " ")
    .replace(/\(.*?\)/g, " ").replace(/^\d{4}-\d{2}-\d{2}\s*-?\s*/, "").replace(/\s*-\s*/g, " ").replace(/\s+/g, " ").trim();
}

Deno.serve(async (req) => {
  try {
    const b = await req.json().catch(() => ({})) as any;
    const days = Math.min(Math.max(Number(b.days) || 14, 1), 400);
    const from = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    const token = await dsToken();
    const rows: any[] = []; let seen = 0, skipped = 0;
    for (let start = 0; start < 5000; start += 100) {
      const url = `${DS.base}/restapi/v2.1/accounts/${DS.account}/envelopes?from_date=${from}&folder_types=sentitems&include=recipients&count=100&start_position=${start}`;
      const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error("DocuSign list failed: " + (j.message || j.errorCode || r.status));
      const envs = j.envelopes || [];
      for (const e of envs) {
        seen++;
        const subj = String(e.emailSubject || "");
        if (SKIP.test(subj) || !SELLER.test(subj)) { skipped++; continue; }
        const signers = (e.recipients?.signers || []) as any[];
        const seller = signers.find((s) => String(s.email || "").toLowerCase() !== NIC_EMAIL) || null;
        rows.push({
          envelope_id: e.envelopeId,
          created_at: e.initialSentDateTime || e.sentDateTime || e.createdDateTime,
          template: "docusign_sync", ds_env: "prod",
          sent_by: e.sender?.userName || null,
          seller_name: seller?.name || null,
          seller_email: seller?.email ? String(seller.email).toLowerCase() : null,
          address: addressFrom(subj) || subj,
          status: e.status || null,
        });
      }
      if (envs.length < 100) break;
    }
    if (!b.dry && rows.length) {
      const { error } = await sb.from("contract_sends").upsert(rows, { onConflict: "envelope_id" });
      if (error) throw error;
    }
    return Response.json({ ok: true, dry: !!b.dry, from, seen, skipped, seller_contracts: rows.length, sample: b.dry ? rows.slice(0, 60).map((r) => ({ at: r.created_at, s: r.address, who: r.seller_email, st: r.status })) : undefined });
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error).message || e).slice(0, 300) }, { status: 200 });
  }
});

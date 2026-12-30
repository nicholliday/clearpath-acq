// Decides which DocuSign envelopes are a contract sent to a SELLER, and shapes them for public.contract_sends.
// Shared by the edge function (index.ts) and the connector sync, so both always count the same way.
const PREFIX = /^\s*(complete with docusign:|please sign:|here is your signed document:|please docusign:)\s*/i;
// after-contract / dispo / office paperwork (whole words: "Please sign" must never match "lease")
const SKIP = /\bassign(ment|ing|or|ee)?s?\b|\bamend|\bextension\b|\bleases?\b|\baddend|\bmemorand|\btermination\b|\brelease\b|\bhitch\b|\bcancel|disclosure|\bw-?9\b|\binvoice\b|\b1099\b|\bnda\b|\bindependent contractor\b|\boffer letter\b|\bhud-?1\b|\bsewer\b|\bmud notice\b|\bintercompany\b|\bservices agreement\b|\blead.based\b|\bsurvey\b|\bsettlement\b|\bclosing (statement|disclosure|docs?|documents?)\b|\baffidavit\b|\bescrow\b|\btitle (company|commitment|docs?|documents?|order)\b|\bwire\b|\bdeed\b|\bpayoff\b/i;
// Envelopes titled with the wrong property (Hope Jones owns 7747 Los Gatos; hers went out titled as the Debth deal the same hour).
const ADDRESS_FIX = { "0f94c7f7-9868-8782-83d1-192e8f28107a": "7747 Los Gatos Drive Dallas Texas 75232" };
const OURS = /@nhinvesting\.net$/i;

export const cleanTitle = (s) => String(s || "").replace(PREFIX, "").replace(PREFIX, "").trim();

export function addressFrom(title) {
  const t = cleanTitle(title).replace(/\.pdf\b/gi, " ").replace(/_/g, " ").replace(/^\d{4}-\d{2}-\d{2}\s*-?\s*/, "");
  const m = t.match(/\b\d{1,6}\s+[A-Za-z0-9].*/); // from the street number on
  if (!m) return "";
  return m[0].split(/\s+-\s+/)[0].replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").replace(/[ ,.]+$/, "").trim();
}

// null = not a contract to a seller. Otherwise the row to save.
export function toRow(e) {
  const title = cleanTitle(e.emailSubject);
  if (SKIP.test(title.replace(/_/g, " "))) return null;
  const sent = e.initialSentDateTime || e.sentDateTime;
  if (!sent) return null;
  const outside = ((e.recipients && e.recipients.signers) || []).filter((s) => !OURS.test(String(s.email || "").trim()));
  if (!outside.length) return null; // our own signed copies
  const s = outside[0];
  // DocuSign voids an unsigned contract by itself after 120 days. It was still sent, so it keeps counting.
  const expired = e.status === "voided" && /expired/i.test(String(e.voidedReason || ""));
  return {
    envelope_id: e.envelopeId, created_at: sent, template: "docusign_sync", ds_env: "prod",
    sent_by: (e.sender && e.sender.userName) || null,
    seller_name: String(s.name || "").trim() || null,
    seller_email: String(s.email || "").trim().toLowerCase() || null,
    address: ADDRESS_FIX[e.envelopeId] || addressFrom(e.emailSubject) || title, status: expired ? "expired" : e.status || null,
  };
}

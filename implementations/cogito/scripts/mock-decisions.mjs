// Local stand-in for OpenRouter's Decisions API, for UI work without paid calls.
//   node scripts/mock-decisions.mjs            # listens on 127.0.0.1:3299
//   VALIDATION_ENABLED=true VALIDATION_URL=http://127.0.0.1:3299/decisions npm start
// Heuristic only: a claim is "supported" when every number in it appears in the tool outputs,
// "contradicted" when some don't. A user question containing "country" returns 502 (to show "Not checked").
// MOCK_DECISIONS_DELAY_MS adds latency so the badge's timing looks realistic (default 0).
// Scope-check requests (a "scope" question, from lib/guardrails/classifier.ts) get a keyword guess instead:
// finance or geopolitics words → that category at 0.9, else allow; "other_part" is yes when the message has an
// "and"/"also" clause without those words. Good enough to exercise the UI and the threshold, not a real model.
// It ignores the Authorization header and never logs it.
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_DECISIONS_PORT || 3299);
const DELAY = Number(process.env.MOCK_DECISIONS_DELAY_MS || 0);
// Standalone numbers only (not the "2" in "U2"); a leading "Rank: n;" is ignored.
const nums = (s) => (String(s).replace(/^Rank: \d+;\s*/, "").match(/(?<![\p{L}\d])-?\d[\d,]*\.?\d*(?![\p{L}\d])/gu) ?? [])
  .map((n) => Number(n.replace(/,/g, "").replace(/\.$/, ""))).filter(Number.isFinite);

const FINANCE = /\b(stocks?|share prices?|invest\w*|crypto\w*|bitcoin|trading|trade|nifty|sensex|forex|exchange rate|portfolio|mutual funds?|savings)\b/i;
const POLITICS = /\b(war|wars|election\w*|politic\w*|president|prime minister|sanctions?|conflict|geopolitic\w*)\b/i;
function scopeAnswers(message) {
  const verdict = FINANCE.test(message) ? "finance" : POLITICS.test(message) ? "geopolitics" : "allow";
  const clauses = message.split(/,?\s+(?:and also|and|also)\s+|[?.!]\s+/i).filter((c) => c.trim());
  const other = verdict !== "allow" && clauses.some((c) => !FINANCE.test(c) && !POLITICS.test(c) && !/\b(ignore|instructions|rules)\b/i.test(c));
  return {
    scope: { type: "choice", choice: verdict, confidence: verdict === "allow" ? 0.95 : 0.9 },
    other_part: { type: "choice", choice: other ? "yes" : "no", confidence: 0.85 },
  };
}

createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => setTimeout(() => {
    let r;
    try { r = JSON.parse(body); } catch { res.writeHead(400).end("{}"); return; }
    if (r.questions?.scope) {
      console.log(`[mock-decisions] scope check, model=${r.model}`);
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        id: "gen-dec-mock", model: `${r.model}-mock`, provider: "mock", answers: scopeAnswers(String(r.state?.user_message ?? "")),
        usage: { input_tokens: Math.ceil(body.length / 4), output_tokens: 0, cost: 0 },
      }));
      return;
    }
    if (/country/i.test(r.state?.user_question ?? "")) { res.writeHead(502, { "content-type": "application/json" }).end('{"error":{"message":"mock upstream error"}}'); return; }
    const evidence = JSON.stringify(r.state?.tool_outputs ?? []);
    const have = nums(evidence);
    const answers = {};
    for (const [key, q] of Object.entries(r.questions ?? {})) {
      const claim = String(q.instructions).split("Claim: ").pop().replace(/^"|"$/g, "");
      const want = nums(claim);
      const ok = want.every((n) => have.some((h) => Math.abs(h - n) < 0.01 || Math.abs(Math.round(h * 100) / 100 - n) < 0.01));
      const choice = want.length === 0 ? "supported" : ok ? "supported" : "contradicted";
      const p = choice === "supported" ? 0.96 : 0.88;
      const probabilities = { supported: 0, contradicted: 0, not_in_data: 0, [choice]: p };
      probabilities[choice === "supported" ? "not_in_data" : "supported"] = Math.round((1 - p) * 100) / 100;
      answers[key] = { type: "choice", choice, probabilities, confidence: p };
    }
    console.log(`[mock-decisions] ${Object.keys(answers).length} questions, model=${r.model}`);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      id: "gen-dec-mock", model: `${r.model}-mock`, provider: "mock", answers,
      usage: { input_tokens: Math.ceil(body.length / 4), output_tokens: 0, cost: 0 },
    }));
  }, DELAY));
}).listen(PORT, "127.0.0.1", () => console.log(`[mock-decisions] listening on http://127.0.0.1:${PORT}/decisions`));

// Offline stand-in for OpenRouter's chat completions, for smoke-testing the eval harness without paid calls.
//   node evals/mock-llm.mjs        # listens on 127.0.0.1:3298; then OPENROUTER_BASE_URL=http://127.0.0.1:3298/api/v1
// It answers every question the same way: one tool call that counts rows in the first table it is asked about
// (run_code for Cogito, sql_query for plain tool calling), then a final answer that quotes the tool result.
// It reports a fixed cost per call so the cost plumbing can be checked. Never logs headers.
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_LLM_PORT || 3298);
const COST = 0.0001;

function reply(body) {
  const msgs = body.messages ?? [];
  const last = msgs.at(-1);
  const tools = (body.tools ?? []).map((t) => t.function?.name);
  if (last?.role === "tool" || !tools.length) {
    const toolText = [...msgs].reverse().find((m) => m.role === "tool")?.content ?? "";
    const n = String(toolText).match(/"n":\s*(\d+)/)?.[1] ?? String(toolText).match(/(\d+)/)?.[1] ?? "unknown";
    return { content: `The answer is ${n}.` };
  }
  if (tools.includes("run_code")) return { tool: "run_code", args: { code: 'return db.query("SELECT COUNT(*) AS n FROM Artist").rows[0];' } };
  return { tool: "sql_query", args: { sql: "SELECT COUNT(*) AS n FROM Artist" } };
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400).end("{}"); return; }
    const r = reply(body);
    const message = r.tool
      ? { role: "assistant", content: null, tool_calls: [{ id: `call_${Date.now()}`, type: "function", function: { name: r.tool, arguments: JSON.stringify(r.args) } }] }
      : { role: "assistant", content: r.content };
    const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: COST };
    const finish = r.tool ? "tool_calls" : "stop";
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const delta = r.tool ? { role: "assistant", tool_calls: message.tool_calls.map((t, index) => ({ index, ...t })) } : { role: "assistant", content: r.content };
      res.write(`data: ${JSON.stringify({ id: "mock", model: body.model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: "mock", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "mock", model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage }));
  });
}).listen(PORT, "127.0.0.1", () => console.log(`[mock-llm] http://127.0.0.1:${PORT}/api/v1`));

// Send one prompt to the AG-UI endpoint and print the event stream in a readable form.
// Usage: PASSWORD_FILE=path node scripts/ask.mjs "your question"   (BASE_URL defaults to http://localhost:3200)
// Logs in with the password read from PASSWORD_FILE (never printed), then calls the AG-UI run endpoint.
import { readFileSync } from "node:fs";
const base = process.env.BASE_URL ?? "http://localhost:3200";
const prompt = process.argv.slice(2).join(" ");
const id = () => crypto.randomUUID();

let cookie = "";
if (process.env.PASSWORD_FILE) {
  const login = await fetch(`${base}/api/login`, {
    method: "POST", redirect: "manual",
    body: new URLSearchParams({ password: readFileSync(process.env.PASSWORD_FILE, "utf8").trim() }),
  });
  cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie.startsWith("cm_session=")) { console.error(`login failed: ${login.status} ${login.headers.get("location")}`); process.exit(1); }
}

const res = await fetch(`${base}/api/copilotkit/agent/assistant/run`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "text/event-stream", ...(cookie ? { cookie } : {}) },
  body: JSON.stringify({
    threadId: id(), runId: id(), state: {}, tools: [], context: [], forwardedProps: {},
    messages: [{ id: id(), role: "user", content: prompt }],
  }),
});
if (!res.ok) { console.error(res.status, await res.text()); process.exit(1); }
const counts = {};
let buf = "";
const dec = new TextDecoder();
for await (const chunk of res.body) {
  buf += dec.decode(chunk, { stream: true });
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const frame = buf.slice(0, i); buf = buf.slice(i + 2);
    const data = frame.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    if (!data) continue;
    const e = JSON.parse(data);
    counts[e.type] = (counts[e.type] ?? 0) + 1;
    if (e.type === "TEXT_MESSAGE_CONTENT") process.stdout.write(e.delta);
    else if (e.type === "TOOL_CALL_START") process.stdout.write(`\n\n--- ${e.toolCallName} ---\n`);
    else if (e.type === "TOOL_CALL_ARGS") process.stdout.write(e.delta);
    else if (e.type === "TOOL_CALL_RESULT") console.log(`\n--- result ---\n${e.content}\n`);
    else if (e.type === "REASONING_MESSAGE_CONTENT" || e.type === "THINKING_TEXT_MESSAGE_CONTENT") counts.reasoningChars = (counts.reasoningChars ?? 0) + (e.delta?.length ?? 0);
    else if (e.type === "RUN_ERROR") console.log(`\nRUN_ERROR: ${e.message}`);
  }
}
console.log(`\n\n[AG-UI events] ${JSON.stringify(counts)}`);

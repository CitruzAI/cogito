"use client";

import { useEffect, useRef, useState } from "react";
import { APP_NAME, APP_TAGLINE_PARTS } from "@/lib/app-info";
import { CloseIcon } from "./Icons";

/** "Know more" link plus a native <dialog> (focus trap, Esc to close) with an animated walkthrough of how a question is handled. */
export function KnowMore() {
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      <button type="button" className="know-more" aria-haspopup="dialog" onClick={() => setOpen(true)}>Know more</button>
      <dialog
        ref={ref}
        className="about"
        aria-labelledby="about-title"
        onClose={() => setOpen(false)}
        onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}
      >
        <div className="about-inner">
          <header className="about-head">
            <h2 id="about-title">How {APP_NAME} works</h2>
            <button type="button" className="ghost icon" aria-label="Close" onClick={() => setOpen(false)}><CloseIcon size={18} /></button>
          </header>
          <p className="about-lede">
            Most chatbots answer from memory. {APP_NAME} works it out: it writes a small program, runs it safely, and answers from what the program returned.
          </p>
          <HowItWorks />
          <h3 className="about-sub">Why code instead of guesses</h3>
          <div className="compare" role="table" aria-label={`A typical chatbot compared with ${APP_NAME}`}>
            <div className="compare-row compare-head" role="row">
              <span role="columnheader">Typical chatbot</span>
              <span role="columnheader">{APP_NAME}</span>
            </div>
            {WHY.map(([plain, ours]) => (
              <div key={ours} className="compare-row" role="row">
                <span role="cell">{plain}</span>
                <span role="cell">{ours}</span>
              </div>
            ))}
          </div>
          <p className="about-foot">
            Two models, three jobs: a small decision model decides whether a question is in scope and, optionally, checks the finished answer,
            while the main LLM thinks and writes the code. The numbers themselves come from the sandbox, never from a model&apos;s memory.
          </p>
        </div>
      </dialog>
    </>
  );
}

const WHY: [string, string][] = [
  ["Recalls numbers from training, and can get them wrong", "Computes numbers from the real data, every time"],
  ["You can't see how it got there", "Every answer comes with the code you can open"],
  ["Facts can be months out of date", "Looks up live data and shows its sources"],
  ["Hard to check", "Run results are signed, and claims can be checked against them"],
];

/*
 * One 12-second loop, CSS only (see "How it works animation" in globals.css). A message travels down the spine
 * through the real components; each card lights up as it arrives. Class names carry their timing: cg-in-N appears
 * at N% of the loop, cg-on-A-B lights a card from A% to B%. With reduced motion everything shows at once, still.
 * Model names are the defaults in lib/model.ts, lib/guardrails/classifier.ts and lib/validation/validator.ts.
 */
type Stage = { id: string; y: number; h: number; title: string; tag: string; role: string; on: string; optional?: boolean; section?: string };
const CX = 40, CW = 340;
const STAGES: Stage[] = [
  { id: "you", y: 8, h: 58, title: "You", tag: "Chat UI · CopilotKit, streamed over AG-UI", role: "Ask in plain words; every step streams back live", on: "cg-on-0-12" },
  { id: "fast", y: 86, h: 58, title: "Fast scope check", tag: "Rules + Microsoft-Decision-1.1 (fast, cheap)", role: "Is it in scope? Off-topic asks get a polite no", on: "cg-on-14-24", section: APP_TAGLINE_PARTS[0] },
  { id: "llm", y: 164, h: 58, title: "Main LLM", tag: "Mastra agent · Inkling 2 Mini via OpenRouter", role: "Data questions get code, never a guess from memory", on: "cg-on-26-38", section: APP_TAGLINE_PARTS[1] },
  { id: "box", y: 242, h: 96, title: "QuickJS sandbox", tag: "esbuild → QuickJS (WASM) · 64 MB · 5 s CPU", role: "Runs the code sealed: no files, no open network", on: "cg-on-40-60" },
  { id: "answer", y: 358, h: 58, title: "Answer", tag: "Built from the signed results", role: "Comes with its code, charts, PDFs and sources", on: "cg-on-64-76" },
  { id: "check", y: 436, h: 58, title: "Answer check", tag: "Microsoft-Decision-1.1 · optional", role: "Checks each claim against the signed results", on: "cg-on-78-92", optional: true, section: APP_TAGLINE_PARTS[2] },
];
const CHIPS = [
  { name: "db", sub: "SQLite store", t: "cg-in-44" },
  { name: "api", sub: "weather, geo", t: "cg-in-48" },
  { name: "web", sub: "web search", t: "cg-in-52" },
  { name: "ui", sub: "charts, PDF", t: "cg-in-56" },
  { name: "files", sub: "your uploads", t: "cg-in-58" },
];
const CHIP_W = 56, CHIP_STEP = 58;

function StageIcon({ id, x, y }: { id: string; x: number; y: number }) {
  // x, y: centre of a 30 px icon tile
  switch (id) {
    case "you":
      return (
        <g className="cg-person">
          <circle cx={x} cy={y - 4} r={4.5} />
          <path d={`M${x - 8} ${y + 9}a8 7 0 0 1 16 0z`} />
        </g>
      );
    case "fast":
      return <path d={`M${x + 2} ${y - 10}l-8 11h6l-2 9 8-11h-6z`} className="cg-bolt" />;
    case "llm":
      return (
        <g className="cg-bot">
          <line x1={x} y1={y - 12} x2={x} y2={y - 8} className="cg-antenna" />
          <circle cx={x} cy={y - 13} r={2} className="cg-antenna-tip" />
          <rect x={x - 11} y={y - 8} width={22} height={18} rx={6} fill="url(#cg-brand)" />
          <g className="cg-eyes"><circle cx={x - 4.5} cy={y} r={2} /><circle cx={x + 4.5} cy={y} r={2} /></g>
          <path d={`M${x - 3} ${y + 5}q3 2 6 0`} className="cg-smile" />
        </g>
      );
    case "box":
      return <path d={`M${x} ${y - 10}l9 5v10l-9 5-9-5v-10zM${x - 9} ${y - 5}l9 5 9-5M${x} ${y}v10`} className="cg-cube" />;
    case "answer":
      return <path d={`M${x - 9} ${y - 7}h18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-10l-5 4v-4h-3a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z`} className="cg-speech" />;
    default:
      return (
        <g>
          <circle cx={x} cy={y} r={9} className="cg-tick-bg" />
          <path d={`M${x - 4} ${y}l3 3 5-6`} className="cg-tick cg-draw-82" />
        </g>
      );
  }
}

export function HowItWorks() {
  const box = STAGES[3];
  const llm = STAGES[2];
  return (
    <svg className="cg" viewBox="0 0 412 502" role="img" aria-labelledby="cg-title cg-desc">
      <title id="cg-title">{`How ${APP_NAME} answers a question`}</title>
      <desc id="cg-desc">
        {STAGES.map((st, i) => `${i + 1}. ${st.title} (${st.tag}): ${st.role}.`).join(" ")}
        {" The sandbox reaches data only through five bindings: db (the SQLite music store), api (weather and geocoding), web (Parallel search), ui (charts and PDFs) and files (the CSV, Excel, JSON, text and PDF files you attach). Its signed results, or errors, go back to the main LLM, which retries when needed. Images you attach skip the sandbox: the main LLM looks at them directly."}
      </desc>
      <defs>
        <linearGradient id="cg-brand" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0A84FF" />
          <stop offset="1" stopColor="#5E5CE6" />
        </linearGradient>
      </defs>

      {/* The spine the message travels down. */}
      <path d={`M20 ${STAGES[0].y + 29}V${STAGES[5].y + 29}`} className="cg-link" />
      {/* Results or errors go back to the main LLM: the retry loop. */}
      <path d={`M${CX + CW} ${box.y + 40}h12V${llm.y + 29}h-9`} className="cg-loop" markerEnd="url(#cg-arrow)" />
      <defs>
        <marker id="cg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M1 1 9 5 1 9" className="cg-loop-head" />
        </marker>
      </defs>
      <text x={398} y={(box.y + 40 + llm.y + 29) / 2} className="cg-caption" transform={`rotate(90 398 ${(box.y + 40 + llm.y + 29) / 2})`} textAnchor="middle">results · errors → retry</text>

      {STAGES.map((st, i) => (
        <g key={st.id}>
          {st.section ? <text x={CX + 2} y={st.y - 6} className="cg-section">{st.section.replace(/\.$/, "").toUpperCase()}</text> : null}
          <circle cx={20} cy={st.y + 29} r={5} className="cg-node" />
          <rect x={CX} y={st.y} width={CW} height={st.h} rx={14} className={`cg-card${st.optional ? " is-optional" : ""}`} />
          <rect x={CX} y={st.y} width={CW} height={st.h} rx={14} className={`cg-ring ${st.on}`} />
          <rect x={CX + 10} y={st.y + 14} width={30} height={30} rx={9} className="cg-icon-tile" />
          <StageIcon id={st.id} x={CX + 25} y={st.y + 29} />
          <text x={CX + 50} y={st.y + 20} className="cg-step"><tspan className="cg-step-n">{i + 1}</tspan><tspan dx={6}>{st.title}</tspan></text>
          <text x={CX + 50} y={st.y + 35} className="cg-tag">{st.tag}</text>
          <text x={CX + 50} y={st.y + 49} className="cg-caption">{st.role}</text>
        </g>
      ))}

      {CHIPS.map((c, i) => {
        const x = CX + 46 + i * CHIP_STEP;
        const y = box.y + 60;
        return (
          <g key={c.name}>
            <rect x={x} y={y} width={CHIP_W} height={28} rx={7} className="cg-chip" />
            <rect x={x} y={y} width={CHIP_W} height={28} rx={7} className={`cg-chip-on ${c.t}`} />
            <text x={x + CHIP_W / 2} y={y + 12} textAnchor="middle" className="cg-chip-text">{c.name}</text>
            <text x={x + CHIP_W / 2} y={y + 23} textAnchor="middle" className="cg-chip-sub">{c.sub}</text>
          </g>
        );
      })}

      {/* The message, travelling down the spine. */}
      <g className="cg-packet cg-travel"><circle r={6} className="cg-packet-q" /><circle r={2.2} className="cg-packet-core" /></g>
    </svg>
  );
}

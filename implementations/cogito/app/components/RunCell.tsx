"use client";

import { useEffect, useId, useState } from "react";
import type { ChartSpec, PdfRef } from "@/lib/bindings";
import { Chart } from "./Chart";
import { PdfCard } from "./PdfCard";

type WebSource = { title: string; url: string; published?: string };

export type RunResult = { ok: boolean; result?: unknown; error?: string; logs: string[]; durationMs: number; charts?: ChartSpec[]; pdfs?: PdfRef[]; sources?: WebSource[] };

const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);

/**
 * While the call is in flight CopilotKit can't tell us when the arguments finished streaming
 * (server-side tools stay "inProgress" until the result arrives), so: code still growing means
 * the model is writing it; once it has been still for a moment, the sandbox is running it.
 */
function useStillWriting(code: string, active: boolean) {
  const [writing, setWriting] = useState(active);
  useEffect(() => {
    if (!active) return setWriting(false);
    setWriting(true);
    const t = setTimeout(() => setWriting(false), 700);
    return () => clearTimeout(t);
  }, [code, active]);
  return writing;
}

export function RunCell({ running, code, result }: { running: boolean; code: string; result?: RunResult }) {
  const writing = useStillWriting(code, running);
  const phase = !running ? "done" : writing ? "writing" : "running";
  const state = running ? "running" : result?.ok ? "ok" : "failed";
  const lines = code ? code.trimEnd().split("\n").length : 0;
  const label = phase === "writing" ? "Writing code" : phase === "running" ? "Running code" : result?.ok ? "Ran code" : "Code failed";

  return (
    <>
      <details className="cell" data-state={state}>
        <summary>
          <span className="cell-dot" aria-hidden="true" />
          <span className="cell-label">{label}</span>
          <span className="cell-meta">
            {lines > 0 && <span>{lines} {lines === 1 ? "line" : "lines"}</span>}
            {result && <span>{ms(result.durationMs)}</span>}
            {result?.charts?.length ? <span>{result.charts.length} chart{result.charts.length > 1 ? "s" : ""}</span> : null}
            {result?.pdfs?.length ? <span>{result.pdfs.length} PDF{result.pdfs.length > 1 ? "s" : ""}</span> : null}
            {result?.sources?.length ? <span>{result.sources.length} source{result.sources.length > 1 ? "s" : ""}</span> : null}
          </span>
          <svg className="cell-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </summary>
        <div className="cell-body">
          <section>
            <h4>TypeScript</h4>
            <pre><code>{code}</code></pre>
          </section>
          {result && (result.logs?.length ?? 0) > 0 && (
            <section>
              <h4>Console</h4>
              <pre><code>{result.logs.join("\n")}</code></pre>
            </section>
          )}
          {result && (
            <section className={result.ok ? "" : "is-error"}>
              <h4>{result.ok ? "Returned" : "Error"}</h4>
              <pre><code>{result.ok ? JSON.stringify(result.result, null, 2) : result.error}</code></pre>
            </section>
          )}
        </div>
      </details>
      {result?.charts?.map((c, i) => <Chart key={i} spec={c} />)}
      {result?.pdfs?.map((p) => <PdfCard key={p.id} pdf={p} />)}
      {result?.sources && result.sources.length > 0 ? <SourcesList sources={result.sources} /> : null}
    </>
  );
}

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

/** Site icon via DuckDuckGo's favicon service (allowed in the CSP img-src); falls back to the domain's first letter. */
function Favicon({ domain }: { domain: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !/^[a-z0-9.-]+$/i.test(domain)) {
    return <span className="favicon favicon-letter">{domain.charAt(0).toUpperCase() || "?"}</span>;
  }
  return (
    <img
      className="favicon"
      src={`https://icons.duckduckgo.com/ip3/${domain}.ico`}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

const STACK_MAX = 4;

/** One compact "N sources" row with a few site icons; tap to show the list. */
export function SourcesList({ sources }: { sources: WebSource[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const domains = [...new Set(sources.map((s) => host(s.url)))].slice(0, STACK_MAX);
  const count = `${sources.length} source${sources.length === 1 ? "" : "s"}`;

  return (
    <aside className="sources-card" data-open={open || undefined}>
      <button type="button" className="sources-head" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}>
        <span className="favicon-stack" aria-hidden="true">
          {domains.map((d) => <Favicon key={d} domain={d} />)}
        </span>
        <span className="sources-label">{count}</span>
        <svg className="sources-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <ol id={listId} className="sources-list" hidden={!open}>
        {sources.map((s) => {
          const d = host(s.url);
          return (
            <li key={s.url}>
              <a href={s.url} target="_blank" rel="noopener noreferrer" title={s.title}>
                <Favicon domain={d} />
                <span className="source-title">{s.title}</span>
                <span className="source-meta">
                  <span className="source-host">{d}</span>
                  {s.published ? <time dateTime={s.published}>{s.published}</time> : null}
                </span>
              </a>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

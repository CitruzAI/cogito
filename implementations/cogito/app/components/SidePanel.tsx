"use client";

import { useEffect, useState } from "react";
import { useSendPrompt } from "./useSendPrompt";
import { SAMPLE_GROUPS, type Source } from "@/lib/samples";
import type { ChatSummary } from "./useChats";
import { ChevronRight, CloseIcon, HandIcon } from "./Icons";
import { CogitoMark } from "./CogitoMark";
import { KnowMore } from "./AboutModal";
import { APP_NAME, APP_TAGLINE_PARTS, COMPANY_NAME, COMPANY_URL } from "@/lib/app-info";

const TABS = ["Try these", "Chats", "Data"] as const;
type Tab = (typeof TABS)[number];

const SOURCES: { name: Source | "Files"; title: string; detail: string; binding: string }[] = [
  { name: "DB", title: "Chinook music store", binding: "db.query · db.schema", detail: "Read-only SQLite: artists, albums, tracks, genres, customers, employees, invoices and playlists. Invoices run from 2009 to 2013." },
  { name: "Weather", title: "Open-Meteo", binding: "api.geocode · api.weather", detail: "Geocoding, current conditions and a daily forecast for any place." },
  { name: "Countries", title: "World Bank", binding: "api.country", detail: "Capital, coordinates, region, income level and population." },
  { name: "Chart", title: "Charts", binding: "ui.chart", detail: "Sandboxed code describes a bar, line, area or pie chart and the chat draws it." },
  { name: "PDF", title: "PDF reports", binding: "ui.pdf", detail: "Sandboxed code describes a report (text, tables, charts) and the host builds a downloadable PDF." },
  { name: "Web", title: "Web search", binding: "web.search", detail: "Look up current or external facts on the public web. Source links appear in the chat." },
  { name: "Files", title: "Your files", binding: "files.list · files.query · files.rows · files.text", detail: "Attach CSV, Excel, JSON, text, Markdown or PDF (up to 10 MB) with the paperclip or by dropping them on the chat. Tables can be queried with SQL; PDFs are read as text. Only you can see them." },
];


type ChatProps = { chats: ChatSummary[]; activeChat?: string; onOpenChat: (id: string) => void; onNewChat: () => void };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function SidePanel({ open, onClose, chats, activeChat, onOpenChat, onNewChat }: { open: boolean; onClose: () => void } & ChatProps) {
  const [tab, setTab] = useState<Tab>("Try these");
  const { send: sendPrompt, running } = useSendPrompt();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  function send(prompt: string) {
    if (running) return;
    onClose();
    void sendPrompt(prompt);
  }

  return (
    <>
      <div className="scrim" data-open={open} onClick={onClose} aria-hidden="true" />
      <aside className="side" data-open={open}>
        <div className="masthead">
          <CogitoMark size={40} className="app-mark" />
          <div>
            <h1>{APP_NAME}</h1>
            <a className="byline" href={COMPANY_URL} target="_blank" rel="noopener noreferrer">by {COMPANY_NAME}</a>
            <p className="lede tagline-stack">{APP_TAGLINE_PARTS.map((t) => <span key={t}>{t}</span>)}</p>
            <KnowMore />
          </div>
          <button type="button" className="ghost icon close" aria-label="Close" onClick={onClose}>
            <CloseIcon size={18} />
          </button>
        </div>
        <nav className="segmented" role="tablist" aria-label="Panel">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>
          ))}
        </nav>
        <div className="side-scroll">
          {tab === "Chats" ? (
            <section className="group chats">
              <button type="button" className="prompt new" onClick={onNewChat}><span className="prompt-title">New chat</span></button>
              {chats.length === 0 ? <p className="group-note">Your chats on this browser show up here.</p> : (
                <ul>
                  {chats.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="prompt" aria-current={c.id === activeChat || undefined} title={c.title} onClick={() => onOpenChat(c.id)}>
                        <span className="prompt-title">{c.title}</span>
                        <span className="prompt-desc">{when(c.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : tab === "Try these" ? (
            SAMPLE_GROUPS.map((g) => (
              <section key={g.group} className="group" data-declined={g.declined || undefined}>
                <h2>{g.group}</h2>
                {g.declined && <p className="group-note">The assistant politely declines these. Try one to see how.</p>}
                <ul>
                  {g.samples.map((s) => (
                    <li key={s.title}>
                      <button className="prompt" disabled={running} title={s.prompt} onClick={() => send(s.prompt)}>
                        <span className="prompt-title">{s.title}</span>
                        <span className="prompt-desc">{s.description}</span>
                        <span className="tags">
                          {g.declined
                            ? <span className="tag declined"><HandIcon size={11} strokeWidth={2.2} />Declined</span>
                            : s.sources.map((src) => <span key={src} className="tag" data-src={src.toLowerCase()}>{src}</span>)}
                        </span>
                        <ChevronRight className="prompt-go" size={14} strokeWidth={2.2} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <div className="sources">
              {SOURCES.map((s) => (
                <section key={s.name} className="source">
                  <span className="tag" data-src={s.name.toLowerCase()}>{s.name}</span>
                  <h3>{s.title}</h3>
                  <p>{s.detail}</p>
                  <code>{s.binding}</code>
                </section>
              ))}
              <p className="footnote">The model never calls these directly. It reaches them only through typed bindings inside a QuickJS sandbox with no filesystem, network or timers.</p>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

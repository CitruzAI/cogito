"use client";

import type { PdfRef } from "@/lib/bindings";
import { DownloadIcon } from "./Icons";

const size = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

export function PdfCard({ pdf }: { pdf: PdfRef }) {
  return (
    <aside className="pdf-card">
      <div className="pdf-icon" aria-hidden="true">
        <svg width="34" height="42" viewBox="0 0 34 42" fill="none">
          <path d="M6 1h15.5L33 12.5V36a5 5 0 0 1-5 5H6a5 5 0 0 1-5-5V6a5 5 0 0 1 5-5Z" fill="var(--surface)" stroke="var(--sep-strong)" />
          <path d="M21.5 1v8.5a3 3 0 0 0 3 3H33" stroke="var(--sep-strong)" />
          <path d="M8 19h14M8 23.5h18M8 28h11" stroke="var(--label-3)" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <span className="pdf-badge">PDF</span>
      </div>
      <div className="pdf-body">
        <span className="pdf-kind">PDF report</span>
        <h3 className="pdf-title">{pdf.title}</h3>
        <p className="pdf-meta">{pdf.pages} {pdf.pages === 1 ? "page" : "pages"} · {size(pdf.bytes)}</p>
      </div>
      <a className="tinted pdf-download" href={pdf.url} download={pdf.filename}><DownloadIcon size={15} strokeWidth={2.1} />Download</a>
    </aside>
  );
}

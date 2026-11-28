// Deterministic claim extraction from an assistant answer (markdown). No LLM involved, so it is
// free, fast and testable. A "claim" is a sentence, list item or table row that states something
// checkable: it contains a number, or names something that also appears in the tool outputs.

export const MAX_CLAIMS = 20;
const MIN_LEN = 8;
const MAX_LEN = 300;

export type Claims = { claims: string[]; dropped: number };

/** Strip inline markdown so the decision model sees plain text. */
function plain(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([^*_~]+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => plain(c));
const isTableRow = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const isSeparator = (l: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);

/** Split prose into sentences without breaking decimals ("$138.60") or abbreviations mid-number. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=["'(\[]?[A-Z0-9$€£₹])/).map((s) => s.trim()).filter(Boolean);
}

/** Capitalised words that aren't sentence-initial, e.g. "Iron", "Maiden", "USA". */
function namedTokens(sentence: string): string[] {
  return sentence.split(/\s+/).slice(1).map((w) => w.replace(/[^\p{L}\p{N}&'-]/gu, "")).filter((w) => w.length >= 2 && /^\p{Lu}/u.test(w));
}

function checkable(sentence: string, evidence: string): boolean {
  // Questions and lead-ins ("Top 5 artists by total sales:") aren't claims.
  if (sentence.length < MIN_LEN || /[?:]$/.test(sentence)) return false;
  if (/\d/.test(sentence)) return true;
  const ev = evidence.toLowerCase();
  return namedTokens(sentence).some((t) => ev.includes(t.toLowerCase()));
}

/**
 * @param answer   the assistant's final answer (markdown)
 * @param evidence the tool outputs as text; used only to decide which non-numeric sentences are worth checking
 */
export function extractClaims(answer: string, evidence = ""): Claims {
  const out: string[] = [];
  const lines = answer.replace(/```[\s\S]*?```/g, "\n").split("\n");
  let header: string[] | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isTableRow(line)) {
      if (isSeparator(line)) continue;
      if (header === null && i + 1 < lines.length && isSeparator(lines[i + 1])) { header = cells(line); continue; }
      const row = cells(line);
      const parts = row.map((v, j) => (header?.[j] ? `${header[j]}: ${v}` : v)).filter((p) => p.replace(/^[^:]*:\s*/, "").length > 0);
      const claim = parts.join("; ");
      if (claim.length >= MIN_LEN) out.push(claim.slice(0, MAX_LEN));
      continue;
    }
    header = null;
    if (isSeparator(line)) continue;
    const text = plain(line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, ""));
    for (const s of sentences(text)) if (checkable(s, evidence)) out.push(s.slice(0, MAX_LEN));
  }

  const unique = [...new Set(out)];
  return { claims: unique.slice(0, MAX_CLAIMS), dropped: Math.max(0, unique.length - MAX_CLAIMS) };
}

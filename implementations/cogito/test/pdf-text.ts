// Test helper: extract the visible text of a PDFKit-generated PDF, including text set in embedded
// (Identity-H) fonts, by mapping glyph codes back through each font's ToUnicode CMap.
import { inflateSync } from "node:zlib";

function inflate(body: string): string | null {
  const m = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(body);
  if (!m) return null;
  try { return inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { return m[1]; }
}

function parseCMap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexToStr = (h: string) => String.fromCodePoint(...(h.match(/.{4}/g) ?? []).map((x) => parseInt(x, 16)));
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
  }
  for (const block of block_ranges(cmap)) {
    const [lo, hi, dst] = block;
    if (Array.isArray(dst)) dst.forEach((d, i) => map.set(lo + i, hexToStr(d)));
    else for (let c = lo, u = parseInt(dst, 16); c <= hi; c++, u++) map.set(c, String.fromCodePoint(u));
  }
  return map;
}

function block_ranges(cmap: string): [number, number, string | string[]][] {
  const out: [number, number, string | string[]][] = [];
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g)) {
      const dst = m[3].startsWith("[") ? [...m[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]) : m[3].slice(1, -1);
      out.push([parseInt(m[1], 16), parseInt(m[2], 16), dst]);
    }
  }
  return out;
}

export function pdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const objs = new Map<string, string>();
  for (const m of raw.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) objs.set(m[1], m[2]);

  // Font resource name (F1, F2…) → glyph map, or null for a standard font (latin1 text).
  const fonts = new Map<string, Map<number, string> | null>();
  for (const body of objs.values()) {
    const dict = /\/Font\s*<<([\s\S]*?)>>/.exec(body);
    if (!dict) continue;
    for (const m of dict[1].matchAll(/\/(\w+)\s+(\d+) 0 R/g)) {
      const font = objs.get(m[2]) ?? "";
      const tu = /\/ToUnicode (\d+) 0 R/.exec(font);
      const cmap = tu ? inflate(objs.get(tu[1]) ?? "") : null;
      fonts.set(m[1], cmap ? parseCMap(cmap) : null);
    }
  }

  const out: string[] = [];
  for (const body of objs.values()) {
    if (/\/Type \/(Font|FontDescriptor)|ToUnicode|Length1/.test(body)) continue;
    const content = inflate(body);
    if (!content || !/Tf/.test(content)) continue;
    let current: Map<number, string> | null = null;
    for (const t of content.matchAll(/\/(\w+)\s+[\d.]+\s+Tf|<([0-9a-fA-F]*)>|\(((?:\\.|[^\\)])*)\)/g)) {
      if (t[1]) current = fonts.get(t[1]) ?? null;
      else if (t[2] !== undefined) {
        if (current) {
          for (const code of t[2].match(/.{4}/g) ?? []) out.push(current.get(parseInt(code, 16)) ?? "");
        } else out.push(Buffer.from(t[2], "hex").toString("latin1"));
      } else if (t[3] !== undefined) out.push(t[3]);
    }
  }
  return out.join("");
}

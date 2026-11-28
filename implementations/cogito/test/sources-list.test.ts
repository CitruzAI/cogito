import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SourcesList } from "../app/components/RunCell";

const sources = Array.from({ length: 10 }, (_, i) => ({
  title: `Result ${i}`,
  url: `https://www.site${i % 6}.example/page-${i}`,
  published: i % 3 === 0 ? "2025-01-0" + ((i % 9) + 1) : undefined,
}));

test("sources: collapsed by default into one 'N sources' button", () => {
  const html = renderToStaticMarkup(createElement(SourcesList, { sources }));
  assert.match(html, /<button[^>]*class="sources-head"[^>]*aria-expanded="false"/);
  assert.match(html, />10 sources</);
  // The list exists for aria-controls but stays hidden until the button is pressed.
  assert.match(html, /<ol[^>]*class="sources-list"[^>]*hidden=""/);
  const controls = /aria-controls="([^"]+)"/.exec(html)?.[1];
  assert.ok(controls && html.includes(`id="${controls}"`), "button controls the list");
});

test("sources: the icon stack shows at most 4 distinct sites", () => {
  const html = renderToStaticMarkup(createElement(SourcesList, { sources }));
  const stack = /<span class="favicon-stack"[^>]*>(.*?)<\/span><span class="sources-label">/.exec(html)?.[1] ?? "";
  assert.equal((stack.match(/class="favicon"/g) ?? []).length, 4);
});

test("sources: singular label and a letter fallback for hosts that aren't plain domains", () => {
  const html = renderToStaticMarkup(createElement(SourcesList, { sources: [{ title: "Odd", url: "not a url" }] }));
  assert.match(html, />1 source</);
  assert.match(html, /favicon-letter/);
  assert.doesNotMatch(html, /icons\.duckduckgo\.com\/ip3\/not a url/);
});

test("CSP allows only DuckDuckGo's icon service for remote images", async () => {
  const { CSP } = await import("../next.config");
  const img = CSP.split("; ").find((d) => d.startsWith("img-src"));
  assert.equal(img, "img-src 'self' data: blob: https://icons.duckduckgo.com");
});

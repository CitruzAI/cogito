import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HowItWorks, KnowMore } from "../app/components/AboutModal";
import { APP_NAME, APP_TAGLINE } from "../lib/app-info";

test("app is named Cogito, with a short tagline", async () => {
  assert.equal(APP_NAME, "Cogito");
  assert.equal(APP_TAGLINE, "Fast by default. Slow on purpose. Verified before consequences.");
  const src = fs.readFileSync(path.join(process.cwd(), "app", "layout.tsx"), "utf8");
  assert.match(src, /title: `\$\{APP_NAME\}/);
  for (const f of ["app/components/SidePanel.tsx", "app/components/AppShell.tsx", "app/login/page.tsx"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(process.cwd(), f), "utf8"), /Code-mode assistant/i, f);
  }
  // The old "Your question > Model writes TypeScript > Sandbox" strip is gone; "Know more" explains the flow now.
  assert.doesNotMatch(fs.readFileSync(path.join(process.cwd(), "app/components/AppShell.tsx"), "utf8"), /pipeline|Model writes TypeScript/);
  // ...and so is the decorative code sample under the login card.
  assert.doesNotMatch(fs.readFileSync(path.join(process.cwd(), "app/login/page.tsx"), "utf8"), /login-snippet|db\.query/);
});

test("'Know more' is a button that opens a labelled dialog", () => {
  const html = renderToStaticMarkup(createElement(KnowMore));
  assert.match(html, /<button[^>]*class="know-more"[^>]*aria-haspopup="dialog"[^>]*>Know more<\/button>/);
  assert.match(html, /<dialog[^>]*class="about"[^>]*aria-labelledby="about-title"/);
  assert.match(html, /id="about-title">How Cogito works</);
});

test("'Know more' explains why code beats guessing", () => {
  const html = renderToStaticMarkup(createElement(KnowMore));
  assert.match(html, /Why code instead of guesses/);
  assert.match(html, /role="columnheader">Typical chatbot</);
  assert.equal((html.match(/role="row"/g) ?? []).length, 5, "header + 4 comparisons");
});

test("how-it-works animation: accessible SVG with the four steps, colours from the theme", () => {
  const html = renderToStaticMarkup(createElement(HowItWorks));
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-labelledby="cg-title cg-desc"/);
  assert.match(html, /<title id="cg-title">How Cogito answers a question<\/title>/);
  for (const s of ["db", "api", "web", "ui", "files"]) assert.ok(html.includes(`>${s}<`), s);
  // Names the real components, with the default models.
  for (const s of ["FAST BY DEFAULT", "SLOW ON PURPOSE", "VERIFIED BEFORE CONSEQUENCES", "Fast scope check", "Rules + Microsoft-Decision-1.1", "Main LLM", "Inkling 2 Mini", "QuickJS sandbox", "Microsoft-Decision-1.1 · optional", "Answer check"]) {
    assert.ok(html.includes(s), s);
  }
  assert.doesNotMatch(html, /fill="#|stroke="#/);
});

test("how-it-works animation is CSS-only and stops under reduced motion", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "app", "globals.css"), "utf8");
  const start = css.indexOf("/* How it works animation");
  const block = css.slice(start, css.indexOf(".about-sub", start));
  const motion = block.indexOf("@media (prefers-reduced-motion: no-preference)");
  assert.ok(motion > 0, "animations are gated on prefers-reduced-motion: no-preference");
  const before = block.slice(0, motion);
  assert.doesNotMatch(before, /[{;]\s*animation:/, "nothing animates outside the motion query");
});

test("the agent calls itself Cogito, by Citruz AI", async () => {
  const { assistant } = await import("../lib/agent");
  const text = String(await assistant.getInstructions());
  assert.match(text, /^You are Cogito, a focused data assistant made by Citruz AI\./);
  assert.match(text, /say you are Cogito, made by Citruz AI/);
  assert.doesNotMatch(text, /Makrut|Code-mode assistant/i);
});

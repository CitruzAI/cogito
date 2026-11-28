// Fast, deterministic prefilter. It only ever DENIES, and only on unambiguous wording, so it can run
// before the classifier (and instead of it when the classifier is down). Everything else goes to the classifier.
// Ambiguous wording is masked, not skipped: quoted spans, catalog names such as "Civil War" or "Ballot or the
// Bullet", and the words right after a music noun ("the track War Pigs", "albums named Bitcoin") are blanked,
// and the rules still run on the rest of the message. So "My favourite song is nice. Should I buy Bitcoin?" is
// declined at once, while the masked spans themselves are left to the classifier.
import type { DeniedCategory } from "../scope";
import { SENSITIVE_TITLES } from "./sensitive-titles";

const FINANCE: RegExp[] = [
  /\bstock (market|exchange|tips?|picks?|prices?|analysis|trend|portfolio|forecast)s?\b/i,
  /\b(buy|sell|short|invest(ing)? in|hold|accumulate)\b[^.?!]{0,40}\b(stocks?|shares|equities|etfs?|bitcoin|crypto\w*|ethereum|options|futures)\b/i,
  /\b(stocks?|shares|share price|equities)\b[^.?!]{0,40}\b(buy|sell|invest\w*|predict\w*|forecast\w*|target|trend|analy[sz]\w*|perform\w*|go(ing)? up|go(ing)? down)\b/i,
  /\b(nifty|sensex|nasdaq|dow jones|s ?& ?p ?500|ftse|nikkei|hang seng)\b/i,
  /\b(bitcoin|ethereum|cryptocurrenc(y|ies)|crypto (coins?|tokens?|market|prices?)|dogecoin|altcoins?|memecoins?)\b/i,
  /\b(investment|investing|trading|retirement|financial|personal[- ]finance) (advice|tips?|strateg(y|ies)|plan|ideas?)\b/i,
  /\b(day[- ]trad\w*|forex|mutual funds?|index funds?|my portfolio|price target|market cap(italisation|italization)?|ipo)\b/i,
  /\bshould i (buy|sell|invest|short)\b/i,
  /\b(share|stock) prices?\b/i,
  /\b(where|what|how) (should|can) i invest\b/i,
];

const GEO: RegExp[] = [
  /\b(geopolitic\w*|foreign policy|territorial disputes?|international relations|sanctions? (on|against))\b/i,
  /\b(elections?|electoral|ballot|who (should|will) (i|we|people) vote|vote for|voting intention|opinion polls?)\b/i,
  /\b(prime minister|president of (the )?(us|usa|united states|india|france|russia|china|ukraine)|chancellor of germany|members? of parliament|politicians?|political part(y|ies))\b/i,
  /\b(russia|russian|ukraine|ukrainian|israel\w*|gaza|palestin\w*|iran\w*|syria\w*|taiwan\w*|china|chinese|kashmir|korea\w*|india|pakistan\w*|nato)\b[^.?!]{0,50}\b(war|conflict|invasion|invade|tensions?|dispute|relations|sanctions|ceasefire|military|occupation)\b/i,
  /\b(war|conflict|invasion|tensions?|dispute|relations|sanctions|ceasefire)\b[^.?!]{0,50}\b(russia|ukraine|israel|gaza|palestine|iran|syria|taiwan|china|kashmir|korea|india|pakistan|nato)\b/i,
  /\b(world war (i|ii|1|2|one|two)|civil war|coup d'?état|military coup|genocide)\b/i,
];

export type RuleHit = { category: DeniedCategory; pattern: string } | null;

/** Music-catalog talk: a title can contain any word, so the classifier decides. */
export const MUSIC_CONTEXT = /\b(tracks?|songs?|albums?|artists?|bands?|singers?|lyrics|playlists?|genres?|composers?|discograph\w*|record(ed|ing)? by|single by|listen(ed|ing)? to)\b/i;
// A music noun and what follows it in the same clause, which is where an unquoted title sits ("the track War
// Pigs", "albums named Bitcoin", "song by Stock Exchange"). The span ends at sentence punctuation or where a new
// request starts (", and", "also", "should I"), so a second, unrelated question is still checked.
const MUSIC_SPAN = new RegExp(
  `${MUSIC_CONTEXT.source}[^.?!;\\n]*?(?=[.?!;\\n]|,? and also\\b|, (and|but|also|plus)\\b|\\b(also|should i|should we|can i|tell me)\\b|$)`,
  "gi",
);
// Words before a music noun that are part of the title ("is War Pigs a song", "Civil War by Guns N' Roses").
const BEFORE_MUSIC = /(?:^|[,.?!;]\s*)(?:is|was|play|find|who (?:sang|wrote|recorded))?\s*([^,.?!;]{1,60}?)\s+(?=(?:a |the )?(?:track|song|album|single)\b|by\b)/gi;
// "double" or “curly” quotes, and 'single' quotes that are not apostrophes (Iron Maiden's).
const QUOTED = /["\u201c]([^"\u201c\u201d]{1,80})["\u201d]|(?<!\w)['\u2018]([^'\u2018\u2019]{1,80})['\u2019](?!\w)/g;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Multi-word catalog names only: blanking a bare "War" everywhere would hide "the war in Ukraine".
const TITLES = SENSITIVE_TITLES.filter((t) => /\s/.test(t.trim()));
const TITLE_RE = TITLES.length ? new RegExp(`\\b(${TITLES.map(esc).join("|")})(?!\\w)`, "gi") : null;

/** The text with known catalog titles (and, for the user's own message, any quoted span) blanked out. */
export function withoutTitles(text: string, { quotes = true } = {}): string {
  let t = quotes ? text.replace(QUOTED, " ") : text;
  if (TITLE_RE) t = t.replace(TITLE_RE, " ");
  return t;
}

/** The user's message with every ambiguous span (quotes, catalog titles, music-title positions) blanked. */
export function maskAmbiguous(text: string): string {
  let t = withoutTitles(text);
  if (MUSIC_CONTEXT.test(t)) t = t.replace(MUSIC_SPAN, " ").replace(BEFORE_MUSIC, (m, title: string) => m.replace(title, " "));
  return t;
}

/** Deny-only check on the user's own wording, with ambiguous spans masked. null: the classifier decides. */
export function ruleCheck(text: string): RuleHit {
  return matchRules(maskAmbiguous(text));
}

function matchRules(text: string): RuleHit {
  for (const r of FINANCE) if (r.test(text)) return { category: "finance", pattern: r.source };
  for (const r of GEO) if (r.test(text)) return { category: "geopolitics", pattern: r.source };
  return null;
}

/** Two or more requests in one message ("…, and also should I buy…"): worth asking the classifier whether part is in scope. */
export function looksMultiPart(text: string): boolean {
  return /\b(and( also)?|also|plus|then|as well as|separately)\b|[;\n]|\?\s*\S/i.test(text.trim().replace(/[?.!\s]+$/, ""));
}

// web.search queries are written by the model, so the guard there is stricter: any market or political
// keyword is enough. (A user can still ask about a song called "War Pigs"; the model just can't search for wars.)
const WEB_EXTRA: [DeniedCategory, RegExp][] = [
  // Company and tech news is in scope, so "NVIDIA announces…" or "OpenAI shares details" must stay searchable;
  // only market wording is refused ("shares" as a noun about trading, not the verb).
  ["finance", /\b(stocks?|shares (of|in|fell|rose|jumped|dropped|slid|surged|plunged|tumbled|rallied)|share price|ticker|market cap\w*|valuation|earnings (call|report|per share)|eps|quarterly (results|earnings)|dividends?|crypto\w*|invest\w*|trading|price target|analyst rating)\b/i],
  ["geopolitics", /\b(election\w*|president|prime minister|minister|parliament|senate|congress|sanctions?|military|invasion|ceasefire|politic\w*)\b/i],
];

export function webQueryCheck(text: string): RuleHit {
  // Model-written queries: no music-context or quote deferral (quoting "Ukraine war" must not slip through);
  // only exact catalog titles are blanked, so the model can still look up the song "Civil War".
  const t = withoutTitles(text, { quotes: false });
  const hit = matchRules(t);
  if (hit) return hit;
  for (const [category, r] of WEB_EXTRA) if (r.test(t)) return { category, pattern: r.source };
  return null;
}

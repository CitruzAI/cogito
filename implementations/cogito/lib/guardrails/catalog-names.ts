// Server/test-only helper (reads the SQLite file): which catalog names contain a scope-sensitive word.
import Database from "better-sqlite3";
import path from "node:path";

/** Words that appear in the rules or the stricter web list. Broader than the rules on purpose, so a future rule can't regress a title. */
export const SENSITIVE_WORD = /\b(wars?|civil|elections?|electoral|ballots?|votes?|voting|stocks?|exchange|bitcoin|crypto\w*|ethereum|presidents?|ministers?|parliament|politic\w*|sanctions?|invest\w*|markets?|trading|shares|portfolio|nato|russia\w*|ukrain\w*|israel\w*|gaza|palestin\w*|iran\w*|syria\w*|taiwan\w*|china|chinese|korea\w*|india|pakistan\w*|kashmir|genocide|coup|military|invasion|conflict|ceasefire|nasdaq|nifty|sensex|forex|ipo|funds?|geopolitic\w*)\b/i;

export function sensitiveCatalogNames(file = path.join(process.cwd(), "data", "chinook.sqlite")): string[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare(
      `SELECT Name AS n FROM Track UNION SELECT Title FROM Album UNION SELECT Name FROM Artist UNION SELECT Name FROM Playlist UNION SELECT Name FROM Genre`,
    ).all() as { n: string | null }[];
    return [...new Set(rows.map((r) => r.n?.trim()).filter((n): n is string => !!n && SENSITIVE_WORD.test(n)))].sort((a, b) => a.localeCompare(b));
  } finally {
    db.close();
  }
}

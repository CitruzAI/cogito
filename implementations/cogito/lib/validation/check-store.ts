// Check state for answers, kept outside React and keyed by the answer's *content* (question, answer text and
// code outputs), not by message id. The chat can hand the same visible answer to the message component under a
// different id or as a fresh copy (when a new run starts and the history is re-applied, or when the chat mounts
// a second copy of the list), and id-keyed state then looked "never requested" for a moment, so the
// "Check this answer" button came back while the check was still running. With a content key every copy of an
// answer reads the same state, and once a check has started nothing can put the button back. The message id is
// kept as a second key, so the same message whose content representation shifts (e.g. re-serialised outputs)
// also keeps its state.
import type { Turn } from "./turn";
import type { Validation } from "./validator";

export type CheckState = Validation | "pending";

/** Stable key for a turn's content (FNV-1a over the parts, with lengths so boundaries can't collide). */
export function turnKey(turn: Turn): string {
  let h = 0x811c9dc5;
  const parts = [turn.question, turn.answer, ...turn.outputs];
  for (const part of [String(parts.length), ...parts.flatMap((p) => [String(p.length), p])]) {
    for (let i = 0; i < part.length; i++) h = Math.imul(h ^ part.charCodeAt(i), 0x01000193);
    h = Math.imul(h ^ 0x1f, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}:${turn.answer.length}:${turn.outputs.length}`;
}

export type Runner = (turn: Turn) => Promise<Validation>;

export function createCheckStore(run: Runner) {
  const states = new Map<string, CheckState>();
  const requested = new Set<string>();
  const byId = new Map<string, string>(); // message id -> content key of the check started for it
  const listeners = new Set<() => void>();
  let version = 0;
  const emit = () => { version++; for (const l of listeners) l(); };
  /** Start a check once per content key; later calls (other copies, re-renders) are no-ops. */
  const start = (turn: Turn, { byUser = false, id }: { byUser?: boolean; id?: string } = {}) => {
    const key = (id && byId.get(id)) || turnKey(turn);
    if (id) byId.set(id, key);
    if (byUser) requested.add(key);
    if (!states.has(key)) {
      states.set(key, "pending");
      run(turn).then(
        (r) => { states.set(key, r); emit(); },
        () => { states.set(key, { status: "not_checked", reason: "error" } as Validation); emit(); },
      );
    }
    emit();
  };
  return {
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
    snapshot: () => version,
    start,
    /** State for this content; undefined only if no check was ever started for it. */
    get: (turn: Turn, id?: string) => states.get(turnKey(turn)) ?? (id ? states.get(byId.get(id) ?? "") : undefined),
    wasRequested: (turn: Turn, id?: string) => requested.has(turnKey(turn)) || (!!id && requested.has(byId.get(id) ?? "")),
  };
}

// Airlock decisions and badges, named exactly as in SPEC.md. Isomorphic: the UI imports these too.

/** Outer Door classification (SPEC 3.1). CLARIFY is reserved: the current scope check never asks back. */
export const OUTER_DOOR_DECISIONS = ["ALLOW", "DENY_SCOPE", "DENY_POLICY", "CLARIFY"] as const;
export type OuterDoorDecision = (typeof OUTER_DOOR_DECISIONS)[number];

/**
 * Capability Bridge provenance (SPEC 3.3). Both tainted kinds are untrusted content and handled the same way;
 * they differ only in the badge, so a user can tell web-sourced answers from answers built on their own files.
 */
export type Provenance = "trusted_internal" | "tainted_web" | "tainted_upload";
export const isTainted = (p: Provenance) => p !== "trusted_internal";

/** Inner Door verdict on one draft (SPEC 3.4). */
export type InnerDoorVerdict = "VERIFIED" | "MISMATCH";

export const BADGES = {
  verifiedInternal: "Verified (Internal)",
  verifiedWeb: "Verified (Web-Assisted)",
  verifiedUpload: "Verified (Upload-Assisted)",
  unverified: "Unverified / Raw Data Only",
  rejectedScope: "Rejected (Scope)",
  rejectedPolicy: "Rejected (Policy)",
} as const;
export type Badge = (typeof BADGES)[keyof typeof BADGES];
export const ALL_BADGES: readonly Badge[] = Object.values(BADGES);

/** The declarative scope policy (lib/scope.ts) that the Outer Door enforces, as named in traces. */
export const POLICY_ID = "cogito-scope-v1";

/**
 * Badge for a verified answer. Any web call makes it Web-Assisted; otherwise any uploaded-file call makes it
 * Upload-Assisted; otherwise it is Internal. Web wins over uploads because it is the least trusted source.
 */
export function verifiedBadge(provenances: Iterable<Provenance>): Badge {
  let upload = false;
  for (const p of provenances) {
    if (p === "tainted_web") return BADGES.verifiedWeb;
    if (p === "tainted_upload") upload = true;
  }
  return upload ? BADGES.verifiedUpload : BADGES.verifiedInternal;
}

/** Badge for an Outer Door rejection. */
export function rejectedBadge(decision: OuterDoorDecision): Badge | null {
  return decision === "DENY_SCOPE" ? BADGES.rejectedScope : decision === "DENY_POLICY" ? BADGES.rejectedPolicy : null;
}

/**
 * The existing scope check's verdicts, in Airlock terms. A declined topic (stocks, politics) is out of scope;
 * a message too long to check fully is refused by policy (fail closed). A mixed message is allowed: the agent
 * answers the in-scope part.
 */
export function outerDoorDecision(verdict: "allow" | "partial" | "deny" | "too_long"): OuterDoorDecision {
  return verdict === "deny" ? "DENY_SCOPE" : verdict === "too_long" ? "DENY_POLICY" : "ALLOW";
}

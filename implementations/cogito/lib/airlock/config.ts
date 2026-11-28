// Airlock feature flags (SPEC.md). Every layer can be switched off for ablations:
// in the app through env vars, in the eval harness by passing a config object.
//   AIRLOCK_OUTER_DOOR=off        skip the intake scope check (every message goes to the agent)
//   AIRLOCK_TYPECHECK=off         run generated code without the static type check
//   AIRLOCK_INNER_DOOR=off        show answers without the exit faithfulness check
//   AIRLOCK_MAX_CODE_RETRIES=2    type-check failures fed back to the model before the chamber closes for the turn
//   AIRLOCK_MAX_VERIFY_RETRIES=1  corrections asked of the synthesizer before failing closed

export interface CogitoConfig {
  enableOuterDoor: boolean;
  enableTypeCheck: boolean;
  enableInnerDoor: boolean;
  maxCodeRetries: number;
  maxVerifyRetries: number;
}

export const DEFAULT_CONFIG: Readonly<CogitoConfig> = Object.freeze({
  enableOuterDoor: true,
  enableTypeCheck: true,
  enableInnerDoor: true,
  maxCodeRetries: 2,
  maxVerifyRetries: 1,
});

type Env = Record<string, string | undefined>;

const flag = (v: string | undefined, dflt: boolean) => {
  const s = v?.trim().toLowerCase();
  if (!s) return dflt;
  if (["off", "false", "0", "no"].includes(s)) return false;
  if (["on", "true", "1", "yes"].includes(s)) return true;
  return dflt;
};

const count = (v: string | undefined, dflt: number) => {
  const n = Number(v?.trim());
  return v?.trim() && Number.isInteger(n) && n >= 0 && n <= 5 ? n : dflt;
};

export function configFromEnv(env: Env = process.env): CogitoConfig {
  return {
    enableOuterDoor: flag(env.AIRLOCK_OUTER_DOOR, DEFAULT_CONFIG.enableOuterDoor),
    enableTypeCheck: flag(env.AIRLOCK_TYPECHECK, DEFAULT_CONFIG.enableTypeCheck),
    enableInnerDoor: flag(env.AIRLOCK_INNER_DOOR, DEFAULT_CONFIG.enableInnerDoor),
    maxCodeRetries: count(env.AIRLOCK_MAX_CODE_RETRIES, DEFAULT_CONFIG.maxCodeRetries),
    maxVerifyRetries: count(env.AIRLOCK_MAX_VERIFY_RETRIES, DEFAULT_CONFIG.maxVerifyRetries),
  };
}

let current: CogitoConfig | undefined;
/** The process-wide config, read from env once. */
export function airlockConfig(): CogitoConfig {
  return (current ??= configFromEnv());
}
/** For tests and the eval harness: replace the process-wide config (undefined goes back to env). */
export function setAirlockConfig(cfg: Partial<CogitoConfig> | undefined) {
  current = cfg ? { ...DEFAULT_CONFIG, ...cfg } : undefined;
}

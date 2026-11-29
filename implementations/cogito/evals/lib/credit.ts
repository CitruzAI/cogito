// An OpenRouter call refused for lack of credit says nothing about the system under test, so a run stops on it
// rather than recording the question as answered wrongly.
export const OUT_OF_CREDIT_EXIT = 3;

export function isCreditError(error?: string): boolean {
  return !!error && /requires more credits|insufficient credits|payment required|\b402\b/i.test(error);
}

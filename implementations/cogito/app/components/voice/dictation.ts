/** Appends dictated text to whatever is already typed. */
export function appendDictation(current: string, text: string) {
  const t = text.trim();
  if (!t) return current;
  if (!current.trim()) return t;
  return /\s$/.test(current) ? current + t : `${current} ${t}`;
}

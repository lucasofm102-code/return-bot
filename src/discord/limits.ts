/** Discord's size limits, and helpers that keep messages inside them. */
export const LIMITS = {
  content: 2000,
  embedDescription: 4096,
  embedTitle: 256,
  embedFieldValue: 1024,
  embedsTotal: 6000,
  selectOptions: 25,
  selectLabel: 100,
  buttonLabel: 80,
  buttonsPerRow: 5,
  rowsPerMessage: 5,
  modalText: 4000,
} as const;

/** Cuts text to `max` characters, ending with an ellipsis when something was removed. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return text.slice(0, max);
  return `${text.slice(0, max - 1)}…`;
}

/**
 * Packs lines into chunks no longer than `max` characters each, never splitting a line
 * (a single over-long line is truncated instead).
 */
export function chunkLines(lines: string[], max: number): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const raw of lines) {
    const line = truncate(raw, max);
    if (current === "") {
      current = line;
    } else if (current.length + 1 + line.length <= max) {
      current += `\n${line}`;
    } else {
      chunks.push(current);
      current = line;
    }
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

/**
 * Keeps as many whole lines as fit in `max`, then adds a final note such as
 * "…and 4 more" that also fits.
 */
export function fitLines(lines: string[], max: number, more: (hidden: number) => string): string {
  const kept: string[] = [];
  let length = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = truncate(lines[i]!, max);
    const extra = (kept.length ? 1 : 0) + line.length;
    const hiddenAfter = lines.length - i - 1;
    const tail = hiddenAfter > 0 ? 1 + more(hiddenAfter).length : 0;
    if (length + extra + tail > max) {
      const hidden = lines.length - i;
      const note = more(hidden);
      return kept.length ? `${kept.join("\n")}\n${note}` : truncate(note, max);
    }
    kept.push(line);
    length += extra;
  }
  return kept.join("\n");
}

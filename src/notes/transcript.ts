/**
 * Reads uploaded call transcripts (.txt, .md, .vtt, .srt, e.g. from NotesBot or DiscMeet).
 * Subtitle formats lose their cue numbers, timestamps and styling; speaker tags become
 * "Name: " prefixes; repeated caption lines are dropped. Plain text is kept as written.
 */

export const TRANSCRIPT_FORMATS = ["txt", "md", "vtt", "srt"] as const;
export type TranscriptFormat = (typeof TRANSCRIPT_FORMATS)[number];

/** Largest upload accepted, before cleaning (subtitle files carry a lot of timing overhead). */
export const MAX_UPLOAD_BYTES = 5_000_000;
/** Largest cleaned transcript stored (D1 allows 2 MB per row). */
export const MAX_TRANSCRIPT_BYTES = 1_500_000;

export function detectFormat(filename: string): TranscriptFormat | null {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = filename.slice(dot + 1).toLowerCase();
  return (TRANSCRIPT_FORMATS as readonly string[]).includes(ext) ? (ext as TranscriptFormat) : null;
}

const TIMING = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}.*$/;

function normalise(text: string): string {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}

/** Removes consecutive duplicate lines (auto-captions often repeat the previous line). */
function dedupe(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) if (line !== out[out.length - 1]) out.push(line);
  return out;
}

/** Joins lines that continue the same speaker's sentence into one line per speaker turn. */
function joinTurns(cues: string[]): string[] {
  const out: string[] = [];
  for (const cue of cues) {
    const speaker = /^([^:]{1,40}):\s/.exec(cue)?.[1];
    const prev = out[out.length - 1];
    const prevSpeaker = prev ? /^([^:]{1,40}):\s/.exec(prev)?.[1] : undefined;
    if (prev !== undefined && speaker && speaker === prevSpeaker) out[out.length - 1] = `${prev} ${cue.slice(speaker.length + 2)}`;
    else out.push(cue);
  }
  return out;
}

function cleanCueText(text: string): string {
  return text
    .replace(/<v(?:\.[^\s>]+)?\s+([^>]+)>/gi, "$1: ") // <v Alex> → "Alex: "
    .replace(/<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, "") // karaoke timestamps
    .replace(/<\/?[a-z][^>]*>/gi, "") // <c>, <i>, <b>, </v> …
    .replace(/\{\\[^}]*\}/g, "") // SRT {\an8}
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseVtt(raw: string): string {
  const blocks = normalise(raw).split(/\n{2,}/);
  const cues: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    if (lines.length === 0) continue;
    const first = lines[0]!.trim();
    if (/^WEBVTT/.test(first) || /^(NOTE|STYLE|REGION)(\s|$)/.test(first)) continue;
    const timingIndex = lines.findIndex((l) => TIMING.test(l));
    if (timingIndex < 0) continue; // not a cue
    const text = cleanCueText(lines.slice(timingIndex + 1).join(" "));
    if (text) cues.push(text);
  }
  return joinTurns(dedupe(cues)).join("\n");
}

export function parseSrt(raw: string): string {
  const blocks = normalise(raw).split(/\n{2,}/);
  const cues: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    const timingIndex = lines.findIndex((l) => TIMING.test(l));
    if (timingIndex < 0) continue;
    const text = cleanCueText(lines.slice(timingIndex + 1).join(" "));
    if (text) cues.push(text);
  }
  return joinTurns(dedupe(cues)).join("\n");
}

export function parsePlain(raw: string): string {
  return normalise(raw)
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseTranscript(raw: string, format: TranscriptFormat): string {
  switch (format) {
    case "vtt":
      return parseVtt(raw);
    case "srt":
      return parseSrt(raw);
    default:
      return parsePlain(raw);
  }
}

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

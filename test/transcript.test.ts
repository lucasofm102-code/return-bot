import { describe, expect, it } from "vitest";
import { byteLength, detectFormat, parsePlain, parseSrt, parseTranscript, parseVtt } from "../src/notes/transcript";

describe("detectFormat", () => {
  it.each([
    ["call.txt", "txt"],
    ["Notes.MD", "md"],
    ["meeting.2026-12-04.vtt", "vtt"],
    ["captions.SRT", "srt"],
    ["call.docx", null],
    ["call.pdf", null],
    ["vtt", null],
    ["no-extension", null],
  ])("%s → %s", (name, format) => {
    expect(detectFormat(name)).toBe(format);
  });
});

describe("parseVtt", () => {
  it("drops the header, notes, styles, cue ids and timings, and keeps speakers", () => {
    const vtt = [
      "WEBVTT - DiscMeet export",
      "Kind: captions",
      "",
      "NOTE This file was made by a bot",
      "and the note runs over two lines",
      "",
      "STYLE",
      "::cue { color: white }",
      "",
      "1",
      "00:00:01.000 --> 00:00:03.500 align:start position:0%",
      "<v Alex>Morning! Let's talk about the logo.</v>",
      "",
      "intro-2",
      "00:00:03.500 --> 00:00:06.000",
      "<v.loud Sam>I think <b>blue</b> works &amp; it's cheaper.</v>",
      "",
      "00:01:06.000 --> 00:01:08.000",
      "<v Sam>Also, the invoice is due Friday.</v>",
      "",
    ].join("\n");
    expect(parseVtt(vtt)).toBe(["Alex: Morning! Let's talk about the logo.", "Sam: I think blue works & it's cheaper. Also, the invoice is due Friday."].join("\n"));
  });

  it("removes karaoke timestamps and the repeated lines of rolling auto-captions", () => {
    const vtt = [
      "WEBVTT",
      "",
      "00:00.000 --> 00:02.000",
      "so the <00:00:00.500><c>plan</c><00:00:01.000><c> is</c>",
      "",
      "00:02.000 --> 00:04.000",
      "so the plan is",
      "",
      "00:04.000 --> 00:06.000",
      "to launch in January",
      "",
    ].join("\r\n");
    expect(parseVtt(vtt)).toBe("so the plan is\nto launch in January");
  });

  it("returns nothing for a file with only a header", () => {
    expect(parseVtt("WEBVTT\n\nNOTE nothing was said\n")).toBe("");
  });
});

describe("parseSrt", () => {
  it("drops indexes, timings and styling", () => {
    const srt = [
      "﻿1",
      "00:00:01,000 --> 00:00:03,000",
      "{\\an8}<i>Alex:</i> We should hire",
      "a freelancer for the site.",
      "",
      "2",
      "00:00:03,000 --> 00:00:05,000",
      "<font color=\"#fff\">Sam: Agreed, budget 500.</font>",
      "",
      "3",
      "00:00:05,000 --> 00:00:07,000",
      "Sam: Agreed, budget 500.",
      "",
      "4",
      "1:02:05,000 --> 1:02:07,250",
      "Alex: Done.",
      "",
    ].join("\n");
    expect(parseSrt(srt)).toBe(["Alex: We should hire a freelancer for the site.", "Sam: Agreed, budget 500.", "Alex: Done."].join("\n"));
  });
});

describe("parsePlain (.txt and .md)", () => {
  it("keeps the text as written, tidying line endings and blank runs", () => {
    const text = "﻿# Call with Acme  \r\n\r\n\r\n\r\nAlex: hi\r\nSam: hello   \r\n\r\n";
    expect(parsePlain(text)).toBe("# Call with Acme\n\nAlex: hi\nSam: hello");
    expect(parseTranscript(text, "md")).toBe(parsePlain(text));
    expect(parseTranscript("10:00 Alex: keep my timestamps", "txt")).toBe("10:00 Alex: keep my timestamps");
  });
});

it("measures size in UTF-8 bytes", () => {
  expect(byteLength("abc")).toBe(3);
  expect(byteLength("é€")).toBe(5);
});

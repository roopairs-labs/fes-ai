import { describe, expect, test } from "bun:test";

import { fileNameLine, plainLine, shownLine, shownText } from "../convex/listingText";

/* Store listings are saved as text an admin can see on the approval page. */

const tag = (text: string) =>
  [...text].map((char) => String.fromCodePoint(0xe0000 + char.codePointAt(0)!)).join("");

const UNSEEN: Record<string, string> = {
  "tag characters": tag("more words"),
  "zero-width characters": "\u200b\u200c\u200d\u2060\ufeff",
  "variation selectors": "\ufe00\u{e0101}\u{e0102}",
  "text direction marks": "\u202e\u2066\u200f",
  "control characters": "\u0000\u0007\u001b\u0085",
  "blank fillers": "\u115f\u3164\u00ad",
  "note marks and object placeholders": "\ufff9\ufffa\ufffb\ufffc",
};

describe("listing text", () => {
  for (const [name, unseen] of Object.entries(UNSEEN)) {
    test(`leaves out ${name}`, () => {
      expect(shownLine(`Finds ${unseen}open jobs.${unseen}`)).toBe("Finds open jobs.");
      expect(shownText(`Finds ${unseen}open jobs.${unseen}`)).toBe("Finds open jobs.");
    });
  }

  test("a name or a description is one line", () => {
    expect(shownLine("  Work orders.\r\n\n\tAnd\u2028quotes. ")).toBe("Work orders. And quotes.");
  });

  test("longer text keeps its lines and indents", () => {
    expect(shownText("  # Steps\n\n1. Look\n\t- twice\n")).toBe("# Steps\n\n1. Look\n\t- twice");
  });

  test("ordinary text is left alone", () => {
    for (const text of ["Café & Söhne: 24/7 HVAC (50%)", "冷蔵庫の修理", "تكييف", "Réfrigération 🧊"]) {
      expect(shownLine(text)).toBe(text);
      expect(shownText(text)).toBe(text);
    }
  });
});

describe("a name", () => {
  test("is one line without the marks that set which way text runs", () => {
    expect(plainLine("  Dana\r\n\u2028 Ortiz \u202E")).toBe("Dana Ortiz");
    for (const mark of "\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069") {
      expect(plainLine(`Acme${mark} HVAC${mark}`)).toBe("Acme HVAC");
    }
  });

  test("keeps the unseen characters it is spelled with", () => {
    for (const name of ["דנה אורטיז", "علی\u200Cرضا", "ශ්\u200Dරී", "Acme \u2744\uFE0F \u{1F469}\u200D\u{1F527}"]) {
      expect(plainLine(name)).toBe(name);
    }
  });
});

describe("a file's name", () => {
  test("is one plain line", () => {
    for (const unseen of ["\u200b\u2060\ufeff", tag("old"), "\u202e\u2066\u200f", "\u0000\u0085", "\u3164\u00ad", "\ufffc"]) {
      expect(fileNameLine(`price${unseen}list.csv`)).toBe("pricelist.csv");
    }
    for (const blank of [" ", "\u00A0", "\u2003", "\u2800", "\u{1D159}"]) {
      expect(fileNameLine(`price${blank.repeat(3)}list.csv`)).toBe("price list.csv");
    }
  });

  test("has no folder and nothing a disk refuses", () => {
    expect(fileNameLine("../../etc/a:b?.txt")).toBe("a-b-.txt");
    expect(fileNameLine("C:\\temp\\list.txt. .\u200B")).toBe("list.txt");
    expect(fileNameLine("..")).toBe("");
  });

  test("is left alone when it's ordinary", () => {
    for (const name of [
      "walk-in cooler (2).csv", ".env", "冷蔵庫.md", "Réfrigération 🧊.txt", "קירור.txt",
      "قیمت\u200Cها.csv", "ශ්\u200Dරී.csv", "\u2744\uFE0F walk-in.csv", "\u{1F469}\u200D\u{1F527} checklist.md",
    ]) {
      expect(fileNameLine(name)).toBe(name);
    }
  });
});

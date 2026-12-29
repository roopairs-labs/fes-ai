import { answer, fact, link, row } from "./facts";
import type { FesDataSection, FesDataSheet } from "./types";
import type { GetManualPageOutput, SearchManualOutput } from "./wire";
import { yesNo } from "./words";

type Body = Omit<FesDataSheet, "tool">;

const covers = (applies: GetManualPageOutput["applies"]) => row("Covers this machine", answer(applies, yesNo));

const opens = (label: string, url: string): Pick<FesDataSection, "link"> => {
  const safe = link(url);
  return safe ? { link: { label, url: safe } } : {};
};

export function searchManual({ results, notes }: SearchManualOutput): Body {
  const sections: FesDataSection[] = results.map((found) => ({
    title: [found.document.title, `page ${found.printedPage ?? found.page}`, found.heading].filter(Boolean).join(", "),
    ref: `document ${found.document.id}, page ${found.page}`,
    rows: [covers(found.applies), { label: "The manual says", answer: fact(found.excerpt, found), quoted: true }],
    ...opens("Open the manual", found.source.url),
  }));
  return { heading: "In the manuals", sections, offers: [], notes };
}

export function getManualPage(output: GetManualPageOutput): Body {
  const more = output.nextTextOffset === null ? "" : `, more text from textOffset ${output.nextTextOffset}`;
  const section: FesDataSection = {
    ref: `document ${output.document.id}, page ${output.page}${more}`,
    rows: [
      covers(output.applies),
      { label: "The page says", answer: answer(output.text, String), quoted: true },
    ],
    ...opens("Open this page", output.pageUrl),
  };
  return {
    heading: `${output.document.title}, page ${output.printedPage ?? output.page}`,
    sections: [section],
    offers: [],
    notes: output.notes,
  };
}

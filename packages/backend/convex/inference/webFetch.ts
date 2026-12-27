import { jsonSchema, tool } from "ai";

import { frameWebData, MAX_PAGES_BYTES, type SearchSource } from "./search";
import { assertSafeFetchUrl, readJsonCapped, readTextCapped } from "./urlSafety";
import { linkMatcher } from "./webLinks";

export type ExaContentResult = {
  id?: string;
  url?: string;
  title?: string;
  author?: string;
  publishedDate?: string;
  text?: string;
};

export type ExaContentsResponse = {
  results?: ExaContentResult[];
  statuses?: Array<{
    id: string;
    status: "success" | "error";
    error?: {
      tag?: string;
      httpStatusCode?: number | null;
    };
  }>;
  costDollars?: {
    total?: number;
  };
};

export type FetchPage = {
  url: string;
  title: string;
  text: string;
  author?: string;
  publishedDate?: string;
  error?: string;
};

const MAX_URLS = 5;
const MAX_TEXT_CHARS = 12_000;

function truncateText(text: string) {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS)}\n\n[Content truncated due to length.]`;
}

function statusErrorMessage(status: NonNullable<ExaContentsResponse["statuses"]>[number]) {
  if (status.error?.tag) return status.error.tag;
  if (status.error?.httpStatusCode) {
    return `HTTP ${status.error.httpStatusCode}`;
  }
  return "Could not fetch page";
}

const NOT_A_KNOWN_LINK =
  "Not opened. This link isn't from the user, a playbook, or a search or directory result. If the user gave you this page, use their link exactly as they wrote it. Ask them to paste it if this page matters.";

/** The known link to open for one asked-for URL, or why it can't be opened. */
function resolveLink(
  asked: string,
  match: (asked: string) => string | null,
): { link: string } | { error: string } {
  const link = match(asked);
  if (!link) return { error: NOT_A_KNOWN_LINK };
  try {
    return { link: assertSafeFetchUrl(link).href };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "That link can't be opened." };
  }
}

async function readContents(apiKey: string, urls: string[]): Promise<ExaContentsResponse> {
  const response = await fetch("https://api.exa.ai/contents", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({ urls, text: true }),
    redirect: "manual",
  });
  if (!response.ok) {
    const errorText = await readTextCapped(response).catch(() => "");
    throw new Error(`Exa Contents request failed (${response.status}): ${errorText}`);
  }
  return (await readJsonCapped(response, MAX_PAGES_BYTES)) as ExaContentsResponse;
}

export function createWebFetchTool({
  apiKey,
  links,
  onFetch,
}: {
  apiKey: string;
  /** The links this chat may open (webLinks.ts), read on each call so a
   *  search earlier in the same reply counts. */
  links: () => Promise<string[]>;
  onFetch: (result: {
    sources: number;
    items: SearchSource[];
    costDollars: number;
    callIdx: number;
  }) => Promise<void>;
}) {
  let callIndex = 0;
  return tool({
    description:
      "Read the text of up to five web pages. Opens only links the user wrote or saved, the manufacturer pages in your playbooks, and links a search or directory result returned. For any other page, ask the user to paste the link.",
    inputSchema: jsonSchema<{ urls: string[] }>({
      type: "object",
      properties: {
        urls: {
          type: "array",
          minItems: 1,
          maxItems: MAX_URLS,
          items: {
            type: "string",
            minLength: 1,
            description: "A full https:// URL.",
          },
          description: "URLs to read.",
        },
      },
      required: ["urls"],
      additionalProperties: false,
    }),
    execute: async ({ urls }) => {
      const callIdx = callIndex++;
      const match = linkMatcher(await links());
      const requested = urls
        .slice(0, MAX_URLS)
        .map((asked) => ({ asked, ...resolveLink(asked, match) }));
      const opening = requested.flatMap((page) => ("link" in page ? [page.link] : []));
      const data = opening.length > 0 ? await readContents(apiKey, [...new Set(opening)]) : {};

      const resultByUrl = new Map<string, ExaContentResult>();
      for (const result of data.results ?? []) {
        const url = result.url ?? result.id;
        if (url) resultByUrl.set(url, result);
      }

      const pages: FetchPage[] = requested.map((page) => {
        if ("error" in page) {
          return { url: page.asked, title: page.asked, text: "", error: page.error };
        }
        const url = page.link;
        const status = (data.statuses ?? []).find((entry) => entry.id === url);
        if (status?.status === "error") {
          return {
            url,
            title: url,
            text: "",
            error: statusErrorMessage(status),
          };
        }

        const result = resultByUrl.get(url);
        if (!result) {
          return {
            url,
            title: url,
            text: "",
            error: "Page content unavailable",
          };
        }

        return {
          url,
          title: result.title ?? url,
          text: truncateText(result.text ?? ""),
          ...(result.author ? { author: result.author } : {}),
          ...(result.publishedDate
            ? { publishedDate: result.publishedDate }
            : {}),
        };
      });

      const items: SearchSource[] = pages
        .filter((page) => !page.error)
        .map((page) => ({
          url: page.url,
          title: page.title,
          ...(page.author ? { author: page.author } : {}),
          ...(page.publishedDate ? { publishedDate: page.publishedDate } : {}),
        }));

      await onFetch({
        sources: items.length,
        items,
        costDollars: data.costDollars?.total ?? 0,
        callIdx,
      });

      return frameWebData(
        "fetchUrl",
        pages
          .map((page, index) =>
            [
              `[${index + 1}] ${page.title}`,
              `URL: ${page.url}`,
              page.author ? `Author: ${page.author}` : "",
              page.publishedDate ? `Published: ${page.publishedDate}` : "",
              page.error ? `Error: ${page.error}` : page.text || "(no readable text)",
            ]
              .filter(Boolean)
              .join("\n"),
          )
          .join("\n\n"),
      );
    },
  });
}

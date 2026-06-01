import { parse } from "node-html-parser";

const DDG_HTML_URL = "https://html.duckduckgo.com/html/";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.5",
};

export const definition = {
  name: "web_search",
  description: "Search the web using DuckDuckGo. No API key required.",
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Search query string",
      },
      count: {
        type: "number",
        description: "Number of results to return (1–10). Defaults to 5.",
      },
    },
    required: ["query"],
  },
};

export async function handler(args) {
  const { query, count = 16 } = args;

  let html;
  try {
    const res = await fetch(DDG_HTML_URL, {
      method: "POST",
      headers: { ...HEADERS, "Content-Type": "application/x-www-form-urlencoded" },
      body: `q=${encodeURIComponent(query)}&b=`,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  } catch (err) {
    return {
      content: [{ type: "text", text: `Search request failed: ${err.message}` }],
      isError: true,
    };
  }

  const root = parse(html);
  const items = root.querySelectorAll(".result");

  const results = [];
  for (const item of items) {
    if (results.length >= Math.min(count, 16)) break;

    const titleEl = item.querySelector(".result__a");
    const snippetEl = item.querySelector(".result__snippet");
    const urlEl = item.querySelector(".result__url");

    const title = titleEl?.text.trim();
    const snippet = snippetEl?.text.trim() ?? "";

    // DuckDuckGo wraps the real URL in a redirect — extract the `uddg` param
    const href = titleEl?.getAttribute("href") ?? "";
    const uddg = new URL("https://duckduckgo.com" + href).searchParams.get("uddg");
    const url = uddg ? decodeURIComponent(uddg) : (urlEl?.text.trim() ?? href);

    if (title && url) results.push({ title, url, snippet });
  }

  if (results.length === 0) {
    return {
      content: [{ type: "text", text: `No results found for: "${query}"` }],
    };
  }

  const text = results
    .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`)
    .join("\n\n");

  return {
    content: [{ type: "text", text: `Search results for "${query}":\n\n${text}` }],
  };
}

export default { definition, handler };

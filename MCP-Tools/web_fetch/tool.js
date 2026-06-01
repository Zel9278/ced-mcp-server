import { parse } from "node-html-parser";
import { existsSync } from "fs";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.7",
  "Accept-Language": "ja,en-US;q=0.9,en;q=0.8",
};

const DEFAULT_CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

export const definition = {
  name: "web_fetch",
  description: "URLを取得し、Webページ本文またはテキスト内容を読みやすい形で返します。",
  inputSchema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "取得したい http / https URL",
      },
      max_chars: {
        type: "number",
        description: "返す本文の最大文字数（100〜20000）。未指定時は 5000。",
      },
      render_js: {
        type: "boolean",
        description: "true の場合、PlaywrightでJavaScript実行後のDOMを取得します。未指定時は false。",
      },
      wait_until: {
        type: "string",
        enum: ["load", "domcontentloaded", "networkidle"],
        description: "render_js=true のときの待機条件。未指定時は networkidle。",
      },
    },
    required: ["url"],
  },
};

function normalizeUrl(value) {
  if (typeof value !== "string") {
    throw new Error("url は文字列で指定してください。");
  }

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("有効なURLを指定してください。");
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("http または https のURLのみ取得できます。");
  }

  return url.toString();
}

function clampMaxChars(value) {
  const n = Number(value ?? 5000);
  if (!Number.isFinite(n)) return 5000;
  return Math.max(100, Math.min(20000, Math.trunc(n)));
}

function cleanText(text) {
  return text
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractHtmlText(html) {
  const root = parse(html);

  root.querySelectorAll("script, style, noscript, svg, canvas, iframe").forEach((node) => node.remove());

  const title = cleanText(root.querySelector("title")?.text ?? "");
  const body = cleanText(root.querySelector("body")?.text ?? root.text);

  return { title, body };
}

async function fetchRenderedPage(url, waitUntil) {
  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    throw new Error("render_js=true を使うには playwright のインストールが必要です。");
  }

  const chromePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_CHROME_PATH;
  const launchOptions = { headless: true };

  if (existsSync(chromePath)) {
    launchOptions.executablePath = chromePath;
  }

  const browser = await playwright.chromium.launch(launchOptions);
  try {
    const page = await browser.newPage();
    await page.goto(url, {
      waitUntil,
      timeout: 30000,
    });

    return {
      url: page.url(),
      title: await page.title(),
      body: cleanText(await page.locator("body").innerText()),
      contentType: "text/html; rendered=playwright",
    };
  } finally {
    await browser.close();
  }
}

export async function handler(args = {}) {
  try {
    const url = normalizeUrl(args.url);
    const maxChars = clampMaxChars(args.max_chars);
    const renderJs = Boolean(args.render_js);
    const waitUntil = args.wait_until ?? "networkidle";

    let finalUrl;
    let title;
    let body;
    let contentType;

    if (renderJs) {
      ({ url: finalUrl, title, body, contentType } = await fetchRenderedPage(url, waitUntil));
    } else {
      const res = await fetch(url, {
        headers: HEADERS,
        redirect: "follow",
      });

      if (!res.ok) {
        throw new Error(`Fetch failed: HTTP ${res.status}`);
      }

      contentType = res.headers.get("content-type") ?? "";
      const raw = await res.text();

      finalUrl = res.url;
      title = "";
      body = raw;

      if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml")) {
        ({ title, body } = extractHtmlText(raw));
      } else {
        body = cleanText(raw);
      }
    }

    const truncated = body.length > maxChars;
    const text = body.slice(0, maxChars);

    const lines = [
      `URL: ${finalUrl}`,
      title ? `Title: ${title}` : null,
      `Content-Type: ${contentType || "unknown"}`,
      `Mode: ${renderJs ? "rendered" : "static"}`,
      "",
      text || "(本文を抽出できませんでした)",
      truncated ? `\n[${body.length - maxChars} 文字省略]` : null,
    ].filter((line) => line !== null);

    return {
      content: [{ type: "text", text: lines.join("\n") }],
    };
  } catch (err) {
    return {
      content: [{ type: "text", text: err.message }],
      isError: true,
    };
  }
}

export default { definition, handler };

import { existsSync } from "fs";

const DEFAULT_CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

export const definition = {
  name: "web_screenshot",
  description: "URLを開いてスクリーンショットを撮影し、PNG画像として返します。",
  inputSchema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "撮影したい http / https URL",
      },
      full_page: {
        type: "boolean",
        description: "true の場合、ページ全体を撮影します。未指定時は false。",
      },
      wait_until: {
        type: "string",
        enum: ["load", "domcontentloaded", "networkidle"],
        description: "ページ読み込み待機条件。未指定時は networkidle。",
      },
      width: {
        type: "number",
        description: "ビューポート幅。未指定時は 1280。",
      },
      height: {
        type: "number",
        description: "ビューポート高さ。未指定時は 720。",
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
    throw new Error("http または https のURLのみ撮影できます。");
  }

  return url.toString();
}

function clampViewport(value, fallback, min, max) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export async function handler(args = {}) {
  try {
    const url = normalizeUrl(args.url);
    const waitUntil = args.wait_until ?? "networkidle";
    const width = clampViewport(args.width, 1280, 320, 3840);
    const height = clampViewport(args.height, 720, 240, 2160);

    let playwright;
    try {
      playwright = await import("playwright");
    } catch {
      throw new Error("web_screenshot を使うには playwright のインストールが必要です。");
    }

    const chromePath = process.env.CHROME_EXECUTABLE_PATH || DEFAULT_CHROME_PATH;
    const launchOptions = { headless: true };
    if (existsSync(chromePath)) {
      launchOptions.executablePath = chromePath;
    }

    const browser = await playwright.chromium.launch(launchOptions);
    try {
      const page = await browser.newPage({
        viewport: { width, height },
      });

      await page.goto(url, {
        waitUntil,
        timeout: 30000,
      });

      const png = await page.screenshot({
        type: "png",
        fullPage: Boolean(args.full_page),
      });

      return {
        content: [
          {
            type: "text",
            text: `Screenshot captured: ${page.url()}`,
          },
          {
            type: "image",
            data: png.toString("base64"),
            mimeType: "image/png",
          },
        ],
      };
    } finally {
      await browser.close();
    }
  } catch (err) {
    return {
      content: [{ type: "text", text: err.message }],
      isError: true,
    };
  }
}

export default { definition, handler };

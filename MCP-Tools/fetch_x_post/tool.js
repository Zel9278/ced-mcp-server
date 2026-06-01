// X (旧Twitter) の公開ポストを FxTwitter API 経由で取得する
// https://github.com/FixTweet/FxTwitter
// 認証不要・APIキー不要。返信スレッドも追跡可能

const FXTWITTER_API = "https://api.fxtwitter.com";
const TWEET_ID_REGEX = /(?:twitter\.com|x\.com|fxtwitter\.com|fixupx\.com)\/[^/]+\/status\/(\d+)/i;

function extractTweetId(input) {
  if (/^\d+$/.test(input)) return input;
  const match = input.match(TWEET_ID_REGEX);
  return match?.[1] ?? null;
}

async function fetchTweet(id) {
  const res = await fetch(`${FXTWITTER_API}/i/status/${id}`, {
    headers: {
      "User-Agent": "mcp-server-fetch-x-post/1.0",
      Accept: "application/json",
    },
  });

  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`FxTwitter API ${res.status}`);

  const data = await res.json();
  if (data.code !== 200 || !data.tweet) return null;
  return data.tweet;
}

function formatTweet(t, indent = "") {
  const author = t.author ?? {};
  const lines = [
    `${indent}@${author.screen_name ?? "?"} (${author.name ?? "?"})`,
    `${indent}投稿: ${t.created_at ?? "?"}`,
    `${indent}URL : ${t.url ?? ""}`,
    `${indent}本文:`,
    ...(t.text ?? "").split("\n").map((l) => `${indent}  ${l}`),
  ];

  const stats = [];
  if (t.likes != null) stats.push(`♥ ${t.likes}`);
  if (t.retweets != null) stats.push(`🔁 ${t.retweets}`);
  if (t.replies != null) stats.push(`💬 ${t.replies}`);
  if (t.views != null) stats.push(`👁 ${t.views}`);
  if (stats.length) lines.push(`${indent}反応: ${stats.join("  ")}`);

  const photos = t.media?.photos ?? [];
  const videos = t.media?.videos ?? [];
  if (photos.length) {
    lines.push(`${indent}画像: ${photos.length}枚`);
    photos.forEach((p) => lines.push(`${indent}  - ${p.url}`));
  }
  if (videos.length) {
    lines.push(`${indent}動画: ${videos.length}本`);
    videos.forEach((v) => lines.push(`${indent}  - ${v.url}`));
  }

  return lines;
}

export const definition = {
  name: "fetch_x_post",
  description:
    "X (旧Twitter) の公開ポストの本文・投稿者・いいね数などを FxTwitter API で取得します。URL または ツイートID を指定。返信ポストの場合は元ポストも含めます。",
  inputSchema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "X/Twitter のポストURL または ツイートID。例: https://x.com/user/status/1234567890",
      },
      include_parent: {
        type: "boolean",
        description: "返信ポストの場合に元ポストも取得する。デフォルト true。",
      },
    },
    required: ["url"],
  },
};

export async function handler(args) {
  const { url, include_parent = true } = args;

  const id = extractTweetId(url);
  if (!id) {
    return {
      content: [{ type: "text", text: `URL またはツイートIDが認識できません: ${url}` }],
      isError: true,
    };
  }

  let tweet;
  try {
    tweet = await fetchTweet(id);
  } catch (err) {
    return {
      content: [{ type: "text", text: `取得失敗: ${err.message}` }],
      isError: true,
    };
  }

  if (!tweet) {
    return {
      content: [{ type: "text", text: `ポストが見つかりません（削除済み / 非公開 / 年齢制限の可能性）: ${id}` }],
    };
  }

  const lines = [];

  // 返信ポストなら元ポストも取得
  const parentId = tweet.replying_to_status;
  if (include_parent && parentId) {
    try {
      const parent = await fetchTweet(parentId);
      if (parent) {
        lines.push("【元ポスト】");
        lines.push(...formatTweet(parent, "  "));
        lines.push("");
        lines.push("【返信ポスト】");
      }
    } catch {
      // 元ポスト取得失敗は無視
    }
  }

  lines.push(...formatTweet(tweet));

  return {
    content: [{ type: "text", text: lines.join("\n") }],
  };
}

export default { definition, handler };

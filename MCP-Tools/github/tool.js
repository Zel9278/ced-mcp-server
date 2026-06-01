import { Buffer } from "buffer";

const API_BASE = "https://api.github.com";
const API_VERSION = "2022-11-28";

export const definition = {
  name: "github",
  description:
    "GitHub REST APIを使って、リポジトリ情報・Issue一覧・PR一覧・ファイル内容を取得します。",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["get_repo", "list_issues", "list_pull_requests", "get_file"],
        description:
          "実行する操作。get_repo / list_issues / list_pull_requests / get_file",
      },
      owner: { type: "string", description: "リポジトリ所有者。例: openai" },
      repo: { type: "string", description: "リポジトリ名。例: openai-node" },
      state: {
        type: "string",
        enum: ["open", "closed", "all"],
        description: "Issue/PRの状態。未指定時は open。",
      },
      per_page: { type: "number", description: "取得件数（1〜30）。未指定時は 10。" },
      path: { type: "string", description: "get_file で取得するファイルパス。例: README.md" },
      ref: { type: "string", description: "get_file で参照するブランチ名やSHA。未指定なら既定ブランチ。" },
    },
    required: ["action", "owner", "repo"],
  },
};

function clampPerPage(value) {
  const n = Number(value ?? 10);
  if (!Number.isFinite(n)) return 10;
  return Math.max(1, Math.min(30, Math.trunc(n)));
}

async function githubRequest(path) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
    "User-Agent": "mcp-server-github-tool",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  const res = await fetch(`${API_BASE}${path}`, { headers });
  const body = await res.text();
  if (!res.ok) {
    let detail = body;
    try { detail = JSON.parse(body).message ?? body; } catch {}
    throw new Error(`GitHub API error ${res.status}: ${detail}`);
  }
  return body ? JSON.parse(body) : null;
}

function repoPath(owner, repo) {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function summarizeIssue(item) {
  return `#${item.number} ${item.title}\n  状態: ${item.state}\n  作成者: ${item.user?.login ?? "unknown"}\n  URL: ${item.html_url}`;
}

function summarizePr(item) {
  return `#${item.number} ${item.title}\n  状態: ${item.state}\n  作成者: ${item.user?.login ?? "unknown"}\n  ブランチ: ${item.head?.ref ?? "unknown"} → ${item.base?.ref ?? "unknown"}\n  URL: ${item.html_url}`;
}

export async function handler(args) {
  const { action, owner, repo } = args;
  try {
    if (action === "get_repo") {
      const data = await githubRequest(repoPath(owner, repo));
      const lines = [
        data.full_name,
        data.description ? `説明: ${data.description}` : "説明: なし",
        `公開設定: ${data.private ? "private" : "public"}`,
        `既定ブランチ: ${data.default_branch}`,
        `Stars: ${data.stargazers_count}`,
        `Forks: ${data.forks_count}`,
        `Open Issues: ${data.open_issues_count}`,
        `URL: ${data.html_url}`,
      ];
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }

    if (action === "list_issues") {
      const state = args.state ?? "open";
      const perPage = clampPerPage(args.per_page);
      const data = await githubRequest(`${repoPath(owner, repo)}/issues?state=${encodeURIComponent(state)}&per_page=${perPage}`);
      const issues = data.filter((item) => !item.pull_request);
      return { content: [{ type: "text", text: issues.length ? issues.map(summarizeIssue).join("\n\n") : "Issueは見つかりませんでした。" }] };
    }

    if (action === "list_pull_requests") {
      const state = args.state ?? "open";
      const perPage = clampPerPage(args.per_page);
      const data = await githubRequest(`${repoPath(owner, repo)}/pulls?state=${encodeURIComponent(state)}&per_page=${perPage}`);
      return { content: [{ type: "text", text: data.length ? data.map(summarizePr).join("\n\n") : "Pull Requestは見つかりませんでした。" }] };
    }

    if (action === "get_file") {
      if (!args.path) throw new Error("get_file では path が必要です。");
      const ref = args.ref ? `?ref=${encodeURIComponent(args.ref)}` : "";
      const encodedPath = args.path.split("/").map(encodeURIComponent).join("/");
      const data = await githubRequest(`${repoPath(owner, repo)}/contents/${encodedPath}${ref}`);

      if (Array.isArray(data)) {
        return { content: [{ type: "text", text: data.map((item) => `${item.type}: ${item.path}`).join("\n") }] };
      }
      if (data.type !== "file") {
        return { content: [{ type: "text", text: `${data.path} はファイルではありません。` }] };
      }

      const decoded = data.encoding === "base64"
        ? Buffer.from(data.content.replace(/\n/g, ""), "base64").toString("utf8")
        : data.content;
      return { content: [{ type: "text", text: `ファイル: ${data.path}\nSHA: ${data.sha}\n\n${decoded}` }] };
    }

    return { content: [{ type: "text", text: `未対応の action: ${action}` }], isError: true };
  } catch (err) {
    return { content: [{ type: "text", text: err.message }], isError: true };
  }
}

export default { definition, handler };

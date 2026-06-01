import "dotenv/config";
import http from "http";
import { randomUUID } from "crypto";
import { pathToFileURL } from "url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isInitializeRequest,
} from "@modelcontextprotocol/sdk/types.js";

// ---- ツール登録 ----
// 新しいツールを追加する場合はここにimportして tools 配列に追加するだけ
import getDatetime from "./MCP-Tools/get_datetime/tool.js";
import webSearch from "./MCP-Tools/web_search/tool.js";
import webFetch from "./MCP-Tools/web_fetch/tool.js";
import webScreenshot from "./MCP-Tools/web_screenshot/tool.js";
import getWeather from "./MCP-Tools/get_weather/tool.js";
import getSystemInfo from "./MCP-Tools/get_system_info/tool.js";
import github from "./MCP-Tools/github/tool.js";
import convertIp from "./MCP-Tools/convert_ip/tool.js";
import fetchXPost from "./MCP-Tools/fetch_x_post/tool.js";

const tools = [getDatetime, webSearch, webFetch, webScreenshot, getWeather, getSystemInfo, github, convertIp, fetchXPost];

const SENSITIVE_KEY_PATTERN = /(?:api[-_]?key|authorization|cookie|password|secret|token)/i;

function timestamp() {
  return new Date().toISOString();
}

function redactSensitiveValues(value) {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValues(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        SENSITIVE_KEY_PATTERN.test(key) ? "[REDACTED]" : redactSensitiveValues(entry),
      ])
    );
  }

  return value;
}

function stringifyForLog(value) {
  try {
    return JSON.stringify(redactSensitiveValues(value));
  } catch {
    return "[Unserializable value]";
  }
}

function summarizeToolResult(result) {
  if (!result || typeof result !== "object") {
    return { type: typeof result };
  }

  const content = Array.isArray(result.content) ? result.content : [];
  return {
    isError: Boolean(result.isError),
    contentItems: content.length,
    contentTypes: content.map((item) => item?.type ?? "unknown"),
  };
}

function logToolCall(event, details) {
  console.error(`[${timestamp()}] tool.${event} ${stringifyForLog(details)}`);
}

// ---- サーバーファクトリ ----
// Server は1トランスポートにしか接続できないため、セッションごとに生成する
export function createServer() {
  const server = new Server(
    { name: "mcp-server", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => t.definition),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const tool = tools.find((t) => t.definition.name === name);
    const callId = randomUUID();
    const startedAt = Date.now();

    logToolCall("start", {
      callId,
      name,
      args: args ?? {},
    });

    if (!tool) {
      logToolCall("unknown", {
        callId,
        name,
        durationMs: Date.now() - startedAt,
      });

      return {
        content: [{ type: "text", text: `Unknown tool: ${name}` }],
        isError: true,
      };
    }

    try {
      const result = await tool.handler(args ?? {});
      logToolCall("success", {
        callId,
        name,
        durationMs: Date.now() - startedAt,
        result: summarizeToolResult(result),
      });

      return result;
    } catch (err) {
      logToolCall("error", {
        callId,
        name,
        durationMs: Date.now() - startedAt,
        error: {
          name: err?.name ?? "Error",
          message: err?.message ?? String(err),
          stack: err?.stack,
        },
      });

      return {
        content: [{ type: "text", text: `Tool error: ${err.message}` }],
        isError: true,
      };
    }
  });

  return server;
}

// ---- 起動 ----
const PORT = 10205;

// セッションごとに StreamableHTTPServerTransport を保持
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  return raw ? JSON.parse(raw) : undefined;
}

export function createHttpServer() {
  const transports = new Map();

  return http.createServer(async (req, res) => {
    // CORS ヘッダー（ブラウザクライアント対応）
    const origin = req.headers.origin ?? "*";
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, mcp-session-id, mcp-protocol-version");
    res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");

    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    if (req.url !== "/sse") {
      res.writeHead(404).end("Not Found");
      return;
    }

    const sessionId = req.headers["mcp-session-id"];

    if (req.method === "POST") {
      const body = await readBody(req);

      if (isInitializeRequest(body)) {
        // 新セッション開始 — Server とトランスポートをセットで生成
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => transports.set(id, transport),
        });
        transport.onclose = () => transports.delete(transport.sessionId);
        await createServer().connect(transport);
        await transport.handleRequest(req, res, body);
      } else if (sessionId && transports.has(sessionId)) {
        await transports.get(sessionId).handleRequest(req, res, body);
      } else {
        res.writeHead(400, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: "Invalid or missing mcp-session-id" }));
      }
    } else if (req.method === "GET") {
      // SSE ストリーム（サーバー→クライアント通知）
      if (sessionId && transports.has(sessionId)) {
        await transports.get(sessionId).handleRequest(req, res);
      } else {
        res.writeHead(400).end("Invalid or missing mcp-session-id");
      }
    } else if (req.method === "DELETE") {
      if (sessionId && transports.has(sessionId)) {
        await transports.get(sessionId).handleRequest(req, res);
      } else {
        res.writeHead(404).end();
      }
    } else {
      res.writeHead(405).end("Method Not Allowed");
    }
  });
}

export function startHttpServer(port = PORT) {
  const httpServer = createHttpServer();
  httpServer.listen(port, () => {
    console.error(`MCP server running on http://localhost:${port}/sse`);
  });

  return httpServer;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startHttpServer();
}

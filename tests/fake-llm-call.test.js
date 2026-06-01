import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../main.js";

class FakeLLM {
  chooseTool(userMessage, tools) {
    if (userMessage.includes("Xポスト")) {
      return {
        name: "fetch_x_post",
        arguments: { url: "https://x.com/example/status/1234567890", include_parent: false },
      };
    }

    if (userMessage.includes("検索")) {
      return {
        name: "web_search",
        arguments: { query: "MCP test", count: 1 },
      };
    }

    if (userMessage.includes("取得")) {
      return {
        name: "web_fetch",
        arguments: { url: userMessage.match(/https?:\/\/\S+/)?.[0], max_chars: 1000 },
      };
    }

    if (userMessage.includes("スクショ")) {
      return {
        name: "web_screenshot",
        arguments: { url: userMessage.match(/https?:\/\/\S+/)?.[0], wait_until: "load", width: 640, height: 480 },
      };
    }

    if (userMessage.includes("天気")) {
      return {
        name: "get_weather",
        arguments: { city: "Tokyo" },
      };
    }

    if (userMessage.includes("システム")) {
      return {
        name: "get_system_info",
        arguments: { category: "history", history_limit: 1 },
      };
    }

    if (userMessage.includes("GitHub")) {
      return {
        name: "github",
        arguments: { action: "get_repo", owner: "openai", repo: "openai-node" },
      };
    }

    if (userMessage.includes("IP")) {
      return {
        name: "convert_ip",
        arguments: { ip: "142.250.196.14" },
      };
    }

    const datetimeTool = tools.find((tool) => tool.name === "get_datetime");
    if (!datetimeTool) {
      throw new Error("get_datetime tool is not available");
    }

    return {
      name: datetimeTool.name,
      arguments: { timezone: "Asia/Tokyo", format: "iso" },
    };
  }
}

async function withMcpClient(run) {
  const server = createServer();
  const client = new Client({ name: "fake-llm-call-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    return await run(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function captureConsoleError() {
  const original = console.error;
  const lines = [];

  console.error = (...args) => {
    lines.push(args.map(String).join(" "));
    original(...args);
  };

  return {
    lines,
    restore() {
      console.error = original;
    },
  };
}

function createMockResponse(body, options = {}) {
  return new Response(body, {
    status: options.status ?? 200,
    headers: options.headers,
  });
}

async function withMockFetch(handler) {
  const original = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const value = String(url);

    if (value.startsWith("http://127.0.0.1:")) {
      return original(url);
    }

    if (value.includes("duckduckgo.com")) {
      return createMockResponse(`
        <html><body>
          <div class="result">
            <a class="result__a" href="/l/?uddg=${encodeURIComponent("https://example.com/mcp")}">MCP Test Result</a>
            <a class="result__url">example.com/mcp</a>
            <a class="result__snippet">Mocked search snippet.</a>
          </div>
        </body></html>
      `, { headers: { "content-type": "text/html" } });
    }

    if (value.includes("geocoding-api.open-meteo.com")) {
      return createMockResponse(JSON.stringify({
        results: [{ latitude: 35.6762, longitude: 139.6503, name: "Tokyo", country: "Japan" }],
      }), { headers: { "content-type": "application/json" } });
    }

    if (value.includes("api.open-meteo.com")) {
      return createMockResponse(JSON.stringify({
        current: {
          temperature_2m: 22,
          relative_humidity_2m: 50,
          apparent_temperature: 21,
          weather_code: 1,
          wind_speed_10m: 8,
          precipitation: 0,
        },
        daily: {
          time: ["2026-06-01", "2026-06-02"],
          weather_code: [1, 3],
          temperature_2m_max: [24, 23],
          temperature_2m_min: [18, 17],
          precipitation_sum: [0, 1],
        },
      }), { headers: { "content-type": "application/json" } });
    }

    if (value.includes("api.github.com")) {
      return createMockResponse(JSON.stringify({
        full_name: "openai/openai-node",
        description: "Mocked OpenAI Node SDK repo",
        private: false,
        default_branch: "master",
        stargazers_count: 123,
        forks_count: 45,
        open_issues_count: 6,
        html_url: "https://github.com/openai/openai-node",
      }), { headers: { "content-type": "application/json" } });
    }

    if (value.includes("api.fxtwitter.com")) {
      return createMockResponse(JSON.stringify({
        code: 200,
        tweet: {
          author: { screen_name: "example", name: "Example" },
          created_at: "Mon Jun 01 00:00:00 +0000 2026",
          url: "https://x.com/example/status/1234567890",
          text: "Mocked X post",
          likes: 10,
          retweets: 2,
          replies: 1,
          views: 100,
        },
      }), { headers: { "content-type": "application/json" } });
    }

    throw new Error(`Unexpected fetch in test: ${value}`);
  };

  try {
    return await handler();
  } finally {
    globalThis.fetch = original;
  }
}

async function withLocalPage(handler) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>Local MCP Test</title><main><h1>Local MCP Test Page</h1></main>");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    return await handler(`http://127.0.0.1:${port}/`);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  }
}

const TOOL_SCENARIOS = [
  {
    prompt: "現在日時を教えて",
    expectedTool: "get_datetime",
    expectedText: /Current datetime \(Asia\/Tokyo\):/,
  },
  {
    prompt: "検索して",
    expectedTool: "web_search",
    expectedText: /MCP Test Result/,
    mockFetch: true,
  },
  {
    prompt: (localUrl) => `${localUrl} を取得して`,
    expectedTool: "web_fetch",
    expectedText: /Local MCP Test Page/,
    localPage: true,
  },
  {
    prompt: (localUrl) => `${localUrl} のスクショ`,
    expectedTool: "web_screenshot",
    expectedText: /Screenshot captured:/,
    expectedTypes: ["text", "image"],
    localPage: true,
  },
  {
    prompt: "天気を教えて",
    expectedTool: "get_weather",
    expectedText: /Tokyo（Japan）の天気/,
    mockFetch: true,
  },
  {
    prompt: "システム情報を見て",
    expectedTool: "get_system_info",
    expectedText: /履歴|CPU|RAM|履歴はまだありません/,
  },
  {
    prompt: "GitHub repoを見て",
    expectedTool: "github",
    expectedText: /openai\/openai-node/,
    mockFetch: true,
  },
  {
    prompt: "IPを変換して",
    expectedTool: "convert_ip",
    expectedText: /IPv4: 142\.250\.196\.14/,
  },
  {
    prompt: "Xポストを取得して",
    expectedTool: "fetch_x_post",
    expectedText: /Mocked X post/,
    mockFetch: true,
  },
];

async function runFakeLlmScenario(scenario, localUrl) {
  const logs = captureConsoleError();

  try {
    await withMcpClient(async (client) => {
      const fakeLlm = new FakeLLM();
      const { tools } = await client.listTools();
      const prompt = typeof scenario.prompt === "function" ? scenario.prompt(localUrl) : scenario.prompt;
      const toolCall = fakeLlm.chooseTool(prompt, tools);
      const result = await client.callTool(toolCall);

      assert.equal(toolCall.name, scenario.expectedTool);
      assert.equal(result.isError, undefined, `${scenario.expectedTool} returned an error`);
      assert.match(result.content[0].text, scenario.expectedText);

      if (scenario.expectedTypes) {
        assert.deepEqual(result.content.map((item) => item.type), scenario.expectedTypes);
      }
    });
  } finally {
    logs.restore();
  }

  assert(logs.lines.some((line) => line.includes("tool.start") && line.includes(`"name":"${scenario.expectedTool}"`)));
  assert(logs.lines.some((line) => line.includes("tool.success") && line.includes(`"name":"${scenario.expectedTool}"`)));
}

test("fake LLM scenarios cover every registered MCP tool", async () => {
  await withMcpClient(async (client) => {
    const { tools } = await client.listTools();

    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      TOOL_SCENARIOS.map((scenario) => scenario.expectedTool).sort()
    );
  });
});

for (const scenario of TOOL_SCENARIOS) {
  test(`fake LLM can call ${scenario.expectedTool}`, async () => {
    const execute = (localUrl) => runFakeLlmScenario(scenario, localUrl);
    const executeWithLocalPage = () => scenario.localPage ? withLocalPage(execute) : execute();
    const executeWithMockFetch = () => scenario.mockFetch ? withMockFetch(executeWithLocalPage) : executeWithLocalPage();

    await executeWithMockFetch();
  });
}

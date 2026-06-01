# ced-mcp-server

Personal MCP server for local utility tools.

## Tools

- `get_datetime`: Get the current date and time.
- `web_search`: Search DuckDuckGo HTML results.
- `web_fetch`: Fetch and extract readable page text.
- `web_screenshot`: Capture a URL screenshot with Playwright.
- `get_weather`: Fetch weather from Open-Meteo.
- `get_system_info`: Show local system information.
- `github`: Read GitHub repository data through the REST API.
- `convert_ip`: Convert IPv4 addresses to decimal, hexadecimal, and octal forms.
- `fetch_x_post`: Fetch public X posts through FxTwitter.

## Setup

```sh
pnpm install
```

Optional environment variables can be placed in `.env`.

```sh
GITHUB_TOKEN=...
CHROME_EXECUTABLE_PATH=...
SYSTEM_INFO_HISTORY_INTERVAL_MS=60000
SYSTEM_INFO_HISTORY_MAX_ITEMS=32
```

## Run

```sh
pnpm start
```

The server listens on:

```text
http://localhost:10205/sse
```

## Test

```sh
pnpm test
```

The fake LLM tests call every registered MCP tool through the MCP client.

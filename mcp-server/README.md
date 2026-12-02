# obliq-2 MCP Server

Model Context Protocol (MCP) server (`v2.0.0`) for `obliq-2`. It exposes **26 tools across 7 categories** that call the local `obliq-2` Model Builder API (`/api/model-builder`) and Automation API (`/api/automations`).

## Prerequisites

- **Node.js 20+** and **npm**
- A running local `obliq-2` server (`npm run dev` on `http://127.0.0.1:3000`)
- An API token created on `http://127.0.0.1:3000/tokens`

## Setup and Build

```bash
cd mcp-server
npm install
npm run build
```

From the repository root you can also run `npm run mcp-server:build` and `npm run mcp-server:dev`.

## Configuration

The server reads environment variables (via `dotenv` from `mcp-server/.env` or the process environment):

| Variable | Default | Purpose |
|---|---|---|
| `MCP_API_TOKEN` | `""` | API token from `/tokens` (also falls back to `MODEL_BUILDER_API_TOKEN` or `AUTOMATION_API_TOKEN`) |
| `MCP_API_BASE_URL` | `http://localhost:3000` | Base URL of the local `obliq-2` server |
| `MCP_HTTP_MODE` | `false` | Set to `true` (or pass `--http`) for Streamable HTTP mode instead of STDIO |
| `MCP_SERVER_PORT` | `3001` | Port for HTTP mode |
| `MCP_DEBUG` | `false` | Set to `true` to log tool arguments and stack traces to `stderr` |

## Running

### STDIO Mode (Default — Claude Desktop / MCP Clients)

```bash
MCP_API_TOKEN=<token> node dist/index.js
```

Example MCP client configuration:

```json
{
  "mcpServers": {
    "obliq2": {
      "command": "node",
      "args": ["/absolute/path/to/obliq-2/mcp-server/dist/index.js"],
      "env": {
        "MCP_API_BASE_URL": "http://127.0.0.1:3000",
        "MCP_API_TOKEN": "<your-api-token>"
      }
    }
  }
}
```

### HTTP Mode (Streamable HTTP)

```bash
MCP_API_TOKEN=<token> node dist/index.js --http
```

Endpoints on `http://localhost:3001`:
- `ALL /mcp` — Streamable HTTP MCP transport (`mcp-session-id` header)
- `GET /health` — server status, tool count and active session count
- `GET /tools` — list of registered tool names and descriptions
- `DELETE /mcp/session/:sessionId` — close an active session

## Available Tools (26)

| Category | Tools | Notes |
|---|---|---|
| **Model Management (4)** | `create_model`, `get_model`, `list_models`, `delete_model` | Full CRUD against local storage |
| **Model Construction (9)** | `add_sheet`, `add_block`, `add_model_reference`, `set_model_reference`, `list_blocks`, `update_block`, `delete_block`, `add_connection`, `delete_connection` | Calls `/api/model-builder` |
| **Model Parameters (3)** | `list_parameters`, `set_parameter`, `delete_parameter` | Manage model-scoped parameters |
| **Simulation (2)** | `run_simulation`, `get_simulation_results` | `run_simulation` supports `timeStep`, `duration`, `inputs`, `includeTimeSeries`, `sampleRate`, `optimizationLevel`, and returns `asserts` and `performance`. Pass `includeTimeSeries: true` to `run_simulation` instead of calling `get_simulation_results`. |
| **Validation (3)** | `validate_model`, `list_sheet_labels`, `validate_sheet_labels` | Structure, type and sheet-label checks |
| **Code Generation (2)** | `generate_code`, `get_generated_files` | `generate_code` runs `/api/automations`; `get_generated_files` is not stored on disk by the API (use `npm run obliq:cgen` or editor export for full project files). |
| **Batch Operations (1)** | `batch_execute` | Execute multiple tool calls sequentially |
| **Block Type Discovery (2)** | `list_block_types`, `list_block_types_summary` | Returns supported block types, categories, parameters and ports |

## Notes

- Tool calls time out after 30 seconds (`TOOL_TIMEOUT` in `src/index.ts`).
- Logs go to `stderr` so `stdout` stays clean for STDIO JSON-RPC traffic.
- See [docs/model-builder-api.md](../docs/model-builder-api.md) and [docs/automation-api.md](../docs/automation-api.md) for the underlying HTTP endpoints.

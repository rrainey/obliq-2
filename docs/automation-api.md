# Automation API

The Automation API (`src/app/api/automations/route.ts`) lets scripts, CI jobs and the MCP server list, validate, simulate and generate C code for models stored on the local `obliq-2` server.

## Endpoint and Authentication

```
POST http://127.0.0.1:3000/api/automations
```

Send `Content-Type: application/json` and authenticate with one of:
- `Authorization: Bearer <token>` using an API token created on the `/tokens` page.
- The local browser `obliq_session` cookie (`GET /api/session`).

The server binds to `127.0.0.1` and accepts loopback `Host` headers only (unless `OBLIQ_ALLOWED_HOSTS` is set).

## Request Format

```json
{
  "action": "listModels | validateModel | simulate | generateCode",
  "modelId": "uuid-of-the-model",
  "version": 1,
  "parameters": {}
}
```

- `modelId` is required for `validateModel`, `simulate` and `generateCode`, and omitted for `listModels`.
- `version` (optional) selects a saved snapshot. If omitted, the server reads the current model file.
- Model references are expanded from the local store before code generation and simulation.

## Actions

### 1. `listModels`

Lists all models in the local store ordered by last update.

```json
{ "action": "listModels" }
```

Response `data`:

```json
{
  "models": [
    {
      "id": "123e4567-e89b-12d3-a456-426614174000",
      "name": "FPV Vehicle",
      "latest_version": 1,
      "created_at": "2026-11-12T00:00:00.000Z",
      "updated_at": "2026-11-12T00:00:00.000Z"
    }
  ],
  "count": 1
}
```

### 2. `validateModel`

Validates model structure, connections and required inputs.

```json
{
  "action": "validateModel",
  "modelId": "123e4567-e89b-12d3-a456-426614174000"
}
```

Response `data.validation` includes `errors`, `warnings`, `blockCounts`, `totalBlocks`, `totalWires` and `sheets`.

### 3. `simulate`

Compiles the model to WebAssembly via `/api/compile-wasm` and executes it on the server (`ServerWasmExecutor`). Requires Docker with the `obliq-emscripten:latest` image.

```json
{
  "action": "simulate",
  "modelId": "123e4567-e89b-12d3-a456-426614174000",
  "parameters": {
    "timeStep": 0.01,
    "duration": 5.0,
    "inputs": { "Input1": 1.0 },
    "includeTimeSeries": false,
    "sampleRate": 1,
    "optimizationLevel": "O2"
  }
}
```

If `parameters` is omitted, `timeStep` and `duration` default to the model's `globalSettings` (`0.01` s and `10.0` s if unset).

Response `data`:

```json
{
  "simulationDuration": 5.0,
  "timePoints": 500,
  "outputPorts": { "Output1": 2.456 },
  "signals": {
    "Display1": {
      "type": "signal_display",
      "samples": 500,
      "finalValue": 2.456,
      "min": -1.2,
      "max": 3.1,
      "average": 1.8
    }
  },
  "asserts": [],
  "stoppedByAssert": null,
  "config": { "timeStep": 0.01, "duration": 5.0 },
  "performance": {
    "compilationTimeMs": 2100,
    "executionTimeMs": 12,
    "totalTimeMs": 2112,
    "cacheHit": false
  }
}
```

`asserts` and `stoppedByAssert` are included when the model contains Assert blocks.

### 4. `generateCode`

Runs `CodeGenerator` on the model and returns a summary of generated files and warnings.

```json
{
  "action": "generateCode",
  "modelId": "123e4567-e89b-12d3-a456-426614174000"
}
```

Response `data`:

```json
{
  "filesGenerated": ["MyModel.h", "MyModel.c", "SubModule.h", "SubModule.c"],
  "summary": {
    "headerFile": "MyModel.h",
    "sourceFile": "MyModel.c",
    "blocksProcessed": 12,
    "connectionsProcessed": 11,
    "subsystemsFlattened": 1
  },
  "warnings": []
}
```

## Error Responses

HTTP errors (`400`, `401`, `404`, `422`, `500`) return `{ success: false, error, code, details?, timestamp }`. Action-level failures (validation, compilation or simulation errors) return `200` with `{ success: false, action, modelId, timestamp, errors: [...] }`.

## Example (`curl`)

```bash
curl -s -X POST http://127.0.0.1:3000/api/automations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OBLIQ_API_TOKEN" \
  -d '{"action":"simulate","modelId":"123e4567-e89b-12d3-a456-426614174000"}' | jq .
```

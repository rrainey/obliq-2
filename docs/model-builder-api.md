# Model Builder API

The Model Builder API (`src/app/api/model-builder/route.ts`) creates, inspects and modifies `obliq-2` models programmatically. The MCP server uses this endpoint for all model-construction tools.

## Endpoint, Authentication and Rate Limit

```
GET | POST | PUT | DELETE  http://127.0.0.1:3000/api/model-builder
```

- **Authentication:** `Authorization: Bearer <token>` (create tokens on `/tokens`) or the local browser `obliq_session` cookie.
- **Rate limit:** `1000` requests per minute per token (or `'session'` bucket for cookie requests). Exceeding the limit returns HTTP `429` with `code: "RATE_LIMIT_EXCEEDED"` and a `Retry-After` header.
- **Response envelope:** Every response returns `{ success, timestamp, data }` on success or `{ success: false, timestamp, error, code, details? }` on error.

## Persistence, Checkpoints and Conflict Detection

Write actions update the model file in place (`ModelRepository.writeInPlace()`) without creating a new version snapshot unless you pass `checkpoint: true` (JSON body) or `?checkpoint=true` (query string).

If the file on disk changes externally while a client edits it, pass `baseHash` to detect conflicts (returns HTTP `409` with `code: "MODEL_CONFLICT"` and `details.currentHash`).

## Actions by Category

`GET` and `DELETE` actions take `action` and parameters as query string parameters. `POST` and `PUT` actions take `action` and parameters in the JSON body.

### Model Operations

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `getModel` (default) | `modelId`, optional `version` | Return full model JSON and metadata |
| `GET` | `getModelMetadata` | `modelId` | Return model name, version and timestamps |
| `POST` | `createModel` | `name`, optional `data` | Create a new managed model (returns `201`) |
| `PUT` | `updateModelName` | `modelId`, `name` | Rename a model |
| `POST` | `validateModel` | `modelId` | Validate structure, connections and types |

### Sheet Operations

`sheetId` can identify either a top-level sheet or a nested sheet inside a `subsystem` or `for_iterator_subsystem` (`sheet-search.ts`).

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listSheets` | `modelId` | List all sheets in the model |
| `GET` | `exportSheet` | `modelId`, `sheetId` | Export a single sheet's JSON |
| `POST` | `createSheet` | `modelId`, optional `name` | Add a new top-level sheet |
| `POST` | `importSheet` | `modelId`, `sheet`, optional `overrideId`, `overrideName` | Import a sheet JSON object |
| `POST` | `cloneSheet` | `modelId`, `sheetId`, optional `newName` | Duplicate a sheet with remapped IDs |
| `PUT` | `renameSheet` | `modelId`, `sheetId`, `newName` | Rename a sheet |
| `DELETE` | `clearSheet` | `modelId`, `sheetId` | Remove all blocks and wires from a sheet |
| `DELETE` | `deleteSheet` | `modelId`, `sheetId` | Delete a sheet (fails on the last top-level sheet) |

### Block and Model-Reference Operations

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listBlocks` | `modelId`, `sheetId` | List blocks on a sheet |
| `GET` | `getBlock` | `modelId`, `sheetId`, `blockId` | Get one block |
| `GET` | `getBlockPorts` | `modelId`, `sheetId`, `blockId` | Return input and output port counts and labels |
| `POST` | `addBlock` | `modelId`, `sheetId`, `blockType` (or `type`), optional `name`, `position`, `parameters` | Add a block (returns `201`; for subsystems/For Iterators, returns `subsystemSheet.id`) |
| `POST` | `addModelReference` | `modelId`, `sheetId`, `referencedModelId`, optional `version` (`null` = latest), `name`, `position` | Embed another saved model as a Model Reference block |
| `PUT` | `setModelReference` | `modelId`, `blockId`, optional `referencedModelId`, `version`, `dropMissingWires` | Retarget or repin a Model Reference block |
| `PUT` | `updateBlockPosition` | `modelId`, `sheetId`, `blockId`, `position: { x, y }` | Move a block |
| `PUT` | `updateBlockName` | `modelId`, `sheetId`, `blockId`, `name` | Rename a block |
| `PUT` | `updateBlockParameters` | `modelId`, `sheetId`, `blockId`, `parameters` | Update block parameters (see notes below) |
| `DELETE` | `deleteBlock` | `modelId`, `sheetId`, `blockId` | Delete a block and its attached wires |

**Block-specific notes:**
- Full block types, parameters and port semantics are in [docs/blocks-reference.md](blocks-reference.md) (and discoverable via MCP `list_block_types`).
- `updateBlockParameters` merges parameters for `subsystem` and `for_iterator_subsystem` so nested `sheets` are preserved; for other blocks, pass the full parameter set you want stored.
- For `for_iterator_subsystem`, `addBlock` returns `subsystemSheet.id`; add body blocks (including `iteration_index`) to that sheet and wire them to its `Input1`/`Output1` ports.

### Connection Operations

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listConnections` | `modelId`, `sheetId` | List wires on a sheet |
| `GET` | `getConnection` | `modelId`, `sheetId`, `connectionId` | Get one wire |
| `POST` | `addConnection` | `modelId`, `sheetId`, `sourceBlockId`, `targetBlockId`, `sourcePortIndex` (or `sourcePort`), `targetPortIndex` (or `targetPort`) | Connect an output port to an input port (returns `201`) |
| `DELETE` | `deleteConnection` | `modelId`, `sheetId`, `connectionId` | Delete a wire |

### Model Parameters (Model-Scoped)

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listParameters` | `modelId` | List all model parameters |
| `POST` | `setParameter` | `modelId`, `name`, `signalType`, `value` | Create or update a model parameter (`name` must be a C identifier; `signalType` is `float`, `double`, `long`, `bool`, or array/matrix form) |
| `DELETE` | `deleteParameter` | `modelId`, `name` | Delete a model parameter |

### Subsystem Block Parameters (Segregated Subsystems)

These actions manage subsystem-scoped parameters stored in `parameters.parameters` on a `subsystem` block (`dataType` uses C type syntax; `defaultValue` must be a valid C99 initializer string such as `"42"` or `"{1, 2, 3}"`).

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listBlockParameters` | `modelId`, `blockId` | List parameters on a subsystem block |
| `GET` | `getBlockParameter` | `modelId`, `blockId`, `name` | Get one subsystem parameter |
| `POST` | `addBlockParameter` | `modelId`, `blockId`, `name`, `dataType`, `defaultValue` | Add a subsystem parameter |
| `PUT` | `updateBlockParameter` | `modelId`, `blockId`, `name`, optional `dataType`, `defaultValue` | Update a subsystem parameter |
| `DELETE` | `deleteBlockParameter` | `modelId`, `blockId`, `name` | Delete a subsystem parameter |

### Batch Operations

`POST /api/model-builder` with `action: "batchOperations"` executes up to **50** operations sequentially. Set `transactional: true` to roll back all touched models to their pre-batch content if any operation fails.

```json
{
  "action": "batchOperations",
  "transactional": true,
  "operations": [
    { "id": "op1", "action": "addBlock", "modelId": "...", "sheetId": "main", "blockType": "source", "name": "Src1", "position": { "x": 100, "y": 100 }, "parameters": { "value": 5.0, "dataType": "double" } },
    { "id": "op2", "action": "addBlock", "modelId": "...", "sheetId": "main", "blockType": "scale", "name": "Gain1", "position": { "x": 300, "y": 100 }, "parameters": { "gain": 2.0 } }
  ]
}
```

Actions supported inside `batchOperations`:
- Read: `getModel`, `listSheets`, `listBlocks`, `getBlock`, `listConnections`, `getConnection`, `getBlockPorts`, `listParameters`
- Create/validate: `createModel`, `createSheet`, `addBlock`, `addConnection`, `validateModel`, `setParameter`
- Update: `renameSheet`, `updateBlockPosition`, `updateBlockName`, `updateBlockParameters`
- Delete: `deleteSheet`, `deleteBlock`, `deleteConnection`, `deleteParameter`

### API Metrics

- `GET /api/model-builder?metricsAction=summary` — aggregate call counts, latency and error rate.
- `GET /api/model-builder?metricsAction=hourly&hours=24` — hourly buckets (`1` to `168`).
- `GET /api/model-builder?metricsAction=export` — CSV download.
- `DELETE /api/model-builder?metricsAction=clear` — clear recorded in-memory metrics.

## Error Codes

| HTTP | Code | Meaning |
|---:|---|---|
| `400` | `MISSING_PARAMETER`, `INVALID_PARAMETER`, `INVALID_JSON`, `UNKNOWN_ACTION`, `VALIDATION_ERROR`, `INVALID_OPERATIONS`, `EMPTY_OPERATIONS`, `TOO_MANY_OPERATIONS`, `INVALID_PARAMETER_NAME`, `INVALID_SIGNAL_TYPE`, `INVALID_DATA_TYPE`, `INVALID_DEFAULT_VALUE`, `INVALID_REFERENCE` | Invalid request or parameter value |
| `401` | `MISSING_AUTH_HEADER`, `UNAUTHORIZED` | Missing or invalid token/session |
| `404` | `MODEL_NOT_FOUND`, `MODEL_FILE_MISSING`, `SHEET_NOT_FOUND`, `BLOCK_NOT_FOUND`, `CONNECTION_NOT_FOUND`, `PARAMETER_NOT_FOUND`, `REFERENCED_MODEL_NOT_FOUND` | Resource does not exist |
| `409` | `DUPLICATE_ENTITY`, `DUPLICATE_NAME`, `MODEL_CONFLICT` | Conflict with existing entity or external file edit |
| `422` | `INVALID_MODEL_FILE` | Model JSON on disk could not be parsed |
| `429` | `RATE_LIMIT_EXCEEDED` | Rate limit (`1000`/min) exceeded |
| `500` | `SERVER_ERROR`, `DATABASE_ERROR`, `SAVE_FAILED` | Server or storage failure |

## Example (`curl`)

```bash
# Create a model
curl -s -X POST http://127.0.0.1:3000/api/model-builder \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $OBLIQ_API_TOKEN" \
  -d '{"action":"createModel","name":"Demo"}' | jq .

# List sheets in that model
curl -s "http://127.0.0.1:3000/api/model-builder?action=listSheets&modelId=$MODEL_ID" \
  -H "Authorization: Bearer $OBLIQ_API_TOKEN" | jq .
```

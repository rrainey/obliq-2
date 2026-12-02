# Adding New Block Types and Block Modules

This guide tells you how to write a block module (`IBlockModule`) and register a new block type across the editor, type system, code generator, PDF export and MCP server.

## 1. The `IBlockModule` Interface

Each block type that takes part in simulation or code generation has a module in `src/lib/blocks/{Name}BlockModule.ts` that implements `IBlockModule` (`src/lib/blocks/BlockModule.ts`). The `comment` block is an annotation and has no module.

### Required Methods

| Method | Purpose |
|---|---|
| `generateComputation(block, inputs, inputTypes?, context?)` | Returns C statements that compute the block's output into `model->signals.<name>`. |
| `getOutputType(block, inputTypes)` | Returns the C output type string (for example `double`, `double[3]`, `double[3][3]`, `bool`). |
| `generateStructMember(block, outputType)` | Returns the C struct field declaration for `signals_t`, or `null` when no signal storage is needed. |
| `requiresState(block)` | Returns `true` when the block stores state across steps. |
| `generateStateStructMembers(block, outputType)` | Returns C struct field declarations for `states_t` (empty array if stateless). |
| `getInputPortCount(block)` | Returns the number of data input ports (may depend on parameters). |
| `getOutputPortCount(block)` | Returns the number of data output ports (may depend on parameters). |

### Optional Methods

| Method | Purpose |
|---|---|
| `generateInitialization(block, outputType?, initSignalExpr?)` | C statements for `<model>_init()`. |
| `generateDeferredStateUpdate(block, inputs, inputTypes?, context?)` | Post-RK4 major-step state update (used by `unit_delay` and memory blocks). |
| `generatePostIntegrationLimiting(block, outputType)` | Post-integration clamping (used by `integrator` with saturation limits). |
| `isDirectFeedthrough(block)` | Returns `false` for blocks that break algebraic loops (`integrator`, `unit_delay`, `transfer_function`, `source`, `random_noise`). Defaults to `true`. |
| `getInputPortLabels(block)` / `getOutputPortLabels(block)` | Custom port labels shown on the canvas and in PDF export. |
| `employsDataCollection(block)` | Returns `true` for sample collectors (`signal_display`, `signal_logger`). |
| `getMaxSampleCount(block)` | Circular buffer length for data-collection blocks (default `1000`). |
| `generateDataCollectionStructMembers(block, inputType)` | Struct fields for sample pointers, write index and sample count. |
| `generateDataCollectionInit(block, inputType)` | `malloc` and metadata setup in `<model>_init()`. |
| `generateSampleStorage(block, inputExpression, inputType)` | Circular-buffer write executed once per step. |
| `generateDataCollectionCleanup(block)` | `free` statements in `<model>_cleanup()`. |

`CodeGenContext` (passed as the fourth argument to `generateComputation` and `generateDeferredStateUpdate`) provides:
- `parameterNames`: validated model-parameter identifiers available in expressions.
- `debugMath`: when `true`, emit safe divide/modulo and finite-value checks (`OBLIQ_DEBUG_MATH`).
- `enableExpr`: C condition for the enclosing enabled subsystem scope (used by integrators with `showInitPort`).
- `forIteratorBody`: `true` inside a For Iterator Subsystem body (where `model->iteration_index` exists).

### `BlockModuleUtils` Helpers

`BlockModuleUtils` (`src/lib/blocks/BlockModule.ts`) provides shared helpers:
- `sanitizeIdentifier(name)`: converts a block or signal name into a safe C identifier.
- `parseType(typeString)`: parses scalar, vector (`double[N]`) and matrix (`double[R][C]`) type strings.
- `generateStructMember(name, typeString)`: emits an indented C struct member declaration.
- `generateElementWiseOperation(outputName, inputs, operation, typeInfo, inputTypes?)`: emits scalar, vector or matrix element-wise C loops with scalar broadcasting.

### Minimal Module Example

```typescript
import { BlockData } from '@/components/BlockNode'
import { IBlockModule, BlockModuleUtils, CodeGenContext } from './BlockModule'

export class ExampleBlockModule implements IBlockModule {
  generateComputation(
    block: BlockData,
    inputs: string[],
    inputTypes?: string[],
    _context?: CodeGenContext
  ): string {
    const out = `model->signals.${BlockModuleUtils.sanitizeIdentifier(block.name)}`
    const factor = Number(block.parameters?.factor ?? 1.0)
    return `    ${out} = (${inputs[0]}) * ${factor};\n`
  }

  getOutputType(_block: BlockData, inputTypes: string[]): string {
    return inputTypes[0] ?? 'double'
  }

  generateStructMember(block: BlockData, outputType: string): string | null {
    return BlockModuleUtils.generateStructMember(block.name, outputType)
  }

  requiresState(): boolean { return false }
  generateStateStructMembers(): string[] { return [] }
  getInputPortCount(): number { return 1 }
  getOutputPortCount(): number { return 1 }
  getInputPortLabels(): string[] { return ['in'] }
  getOutputPortLabels(): string[] { return ['out'] }
}
```

## 2. Registration Steps

### 2.1 Block Module Factory (`src/lib/blocks/BlockModuleFactory.ts`)

1. Import the new module class.
2. Add a `case` in `createInstance()`.
3. Add the block type string to `getSupportedBlockTypes()`.

### 2.2 Block Type Registry (`src/lib/blockTypeRegistry.ts`)

1. Add a constant to `BlockTypes`.
2. Add an entry to `blockTypeRegistry` with `type`, `displayName`, `category`, `defaultParameters`, `inputs`, `outputs` and `description`.

`src/lib/modelSchema.ts` derives `REGULAR_BLOCK_TYPES` from `Object.values(BlockTypes)` automatically, so you do not edit the schema enum for standard blocks.

If the block needs computed defaults beyond `defaultParameters`, add a case in `getTypeSpecificDefaultParameters()` in `src/lib/blockFactory.ts`.

### 2.3 Parameter Validation (`src/lib/blockParameterValidator.ts`)

Add a `case` for the new block type, even if it has no parameters. Without a case, the Model Builder API rejects requests that create or update the block.

### 2.4 Block Library Sidebar (`src/components/BlockLibrarySidebar.tsx`)

Add an entry to the exported `blockTypes` array:

```typescript
{
  id: 'my_block',
  name: 'My Block',
  category: 'Math',
  description: 'Short description for the palette',
  icon: 'M',
  vectorSupport: 'full' // 'full' | 'scalar-only' | 'element-wise' | 'partial'
}
```

Existing palette and registry categories:
- `Sources` (`source`, `clock`, `random_noise`, `iteration_index`)
- `Ports` (`input_port`, `output_port`)
- `Math` (`sum`, `multiply`, `divide`, `scale`, `abs`, `uminus`, `square`, `sign`, `limit`, `evaluate`, `trig`)
- `Dynamic` (`transfer_function`, `discrete_transform`, `integrator`, `unit_delay`, `notch_filter`, `spectrum_peaks`, `derivative`, `variable_transport_delay`)
- `Discontinuities` (`saturation_dynamic`, `relay`, `rate_limiter`, `quantizer`, `edge_detect`)
- `Lookup` (`lookup_1d`, `lookup_2d`)
- `Matrix` (`matrix_multiply`, `transpose`, `mux`, `demux`, `selector`)
- `Vector` (`cross`, `dot`, `mag`)
- `Control` (`if`, `condition`)
- `Data` (`data_store_write`, `data_store_read`)
- `Hierarchy` / `Hierarchical` (`subsystem`, `for_iterator_subsystem`)
- `Display` / `Sinks` (`signal_display`, `signal_logger`, `assert`, `no_connection`)
- `Sheet Labels` (`sheet_label_sink`, `sheet_label_source`)
- `Aerospace` (`orientation_conversion`, `units_conversion`, `body2quaternion_rates`, `atmosphere`)
- `Annotation` (`comment`)

### 2.5 Canvas Rendering and Configuration Dialog

1. **Canvas symbol (`src/components/BlockNode.tsx`):** Add custom face rendering or a fallback symbol in `getBlockSymbol()`.
2. **Configuration dialog (if the block has parameters):**
   - Create `src/components/{Name}Config.tsx`.
   - In `src/app/models/[id]/page.tsx`, import the dialog, add the block type to the double-click condition (`handleBlockDoubleClick`), and render the dialog when `configBlock.type` matches.

### 2.6 Signal Type Propagation and Validation

Update the editor's type propagator in `src/lib/signalTypePropagation.ts`:
1. `getBlockOutputType()`: return the output type from parameters or input types.
2. `determineProcessingBlockOutputType()`: compute output type from `parsedTypes`.
3. `getBlockInputPortCount()` and `getBlockOutputPortCount()`: return port counts.
4. `getMultiSheetBlockOutputType()`: handle multi-sheet propagation.

If the block has special input compatibility rules, add checks in `src/lib/typeCompatibilityValidator.ts` and `src/lib/multiSheetTypeValidator.ts`.

### 2.7 PDF Export Symbols

Update `src/lib/export/blockGlyphs.ts` and `src/lib/export/pdfRenderer.ts` to classify or draw the block's PDF symbol. Note: `blockGlyphs.ts` contains a NUL byte; edit it with a byte-safe tool.

### 2.8 MCP Server and Documentation

1. Add the block type, parameters and ports to `BLOCK_TYPES` in `mcp-server/src/tools/block-types.ts`.
2. Add the block entry to [docs/blocks-reference.md](blocks-reference.md).

## 3. Verification Checklist

| Step | File | Check |
|---|---|---|
| 1 | `src/lib/blocks/{Name}BlockModule.ts` | Implements `IBlockModule` |
| 2 | `src/lib/blocks/BlockModuleFactory.ts` | Imported, handled in `createInstance()`, listed in `getSupportedBlockTypes()` |
| 3 | `src/lib/blockTypeRegistry.ts` | Added to `BlockTypes` and `blockTypeRegistry` |
| 4 | `src/lib/blockParameterValidator.ts` | Validation case added (also for parameterless blocks) |
| 5 | `src/components/BlockLibrarySidebar.tsx` | Added to `blockTypes` palette (unless API-only) |
| 6 | `src/components/BlockNode.tsx` | Canvas symbol added |
| 7 | `src/components/{Name}Config.tsx`, `src/app/models/[id]/page.tsx` | Dialog created and wired in all 3 places (if configurable) |
| 8 | `src/lib/signalTypePropagation.ts` | Output type and port counts handled |
| 9 | `src/lib/export/blockGlyphs.ts`, `src/lib/export/pdfRenderer.ts` | PDF symbol added |
| 10 | `mcp-server/src/tools/block-types.ts` | MCP block metadata added |
| 11 | `docs/blocks-reference.md` | Block documented |
| 12 | `__tests__/block-type-consistency.test.ts` | Run Jest: verifies factory, registry, palette and MCP list agree |
| 13 | `__tests__/` | Add unit tests; for numeric or stateful blocks, add a native C test with `__tests__/support/nativeCgen.ts` |

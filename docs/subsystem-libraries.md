# Component Subsystem Libraries Design

This document defines the architecture for modular component subsystem libraries in `obliq-2`. It covers the core subsystem enhancements, the model JSON format, library repository packaging, Git version resolution, code generation, CLI tools, HTTP API, MCP server, and editor UI (including Component Authoring Mode).

All designs in this document follow the invariants in [design/00-architecture.md](../design/00-architecture.md):

- One JSON model document is the single source of truth.
- One generated-C path serves browser WASM simulation, native `Assert` tests, and C library export.
- Pure logic lives in `src/lib/` so the editor, API routes, and CLI commands give identical results.
- Existing models (`reference-models/*.json`, `test-models/fpv/*.json`) and host C contracts remain backwards compatible.

## Contents

1. [Overview and Motivation](#1-overview-and-motivation)
2. [Core `obliq-2` Subsystem Enhancements (Phase 1 Foundation)](#2-core-obliq-2-subsystem-enhancements-phase-1-foundation)
3. [Model Document Schema (Version 2.3)](#3-model-document-schema-version-23)
4. [Unified External Reference Model](#4-unified-external-reference-model)
5. [Component Library Packaging and Repository Layout](#5-component-library-packaging-and-repository-layout)
6. [Local Storage, Git Resolution, and Multi-Version Cache](#6-local-storage-git-resolution-and-multi-version-cache)
7. [Code Generation, Provenance, and Diagnostics](#7-code-generation-provenance-and-diagnostics)
8. [Editor UI: Library Manager, Palette, and Canvas](#8-editor-ui-library-manager-palette-and-canvas)
9. [Component Authoring Mode and Native Test Runner](#9-component-authoring-mode-and-native-test-runner)
10. [HTTP API, Model Builder API, MCP Server, and CLI](#10-http-api-model-builder-api-mcp-server-and-cli)
11. [Migration, Compatibility, and Invariants](#11-migration-compatibility-and-invariants)
12. [Phased Implementation Plan](#12-phased-implementation-plan)

---

## 1. Overview and Motivation

A **Component Library** is a versioned collection of reusable `obliq-2` subsystems stored in a Git repository or a local directory. A user can drag components from the editor palette onto a sheet, or an external tool can add them by reference in model JSON.

A **Library Component** is an extended `obliq-2` subsystem:

- It uses the core subsystem interface contract: typed ports with optional physical units and default values, per-instance parameters, private lexically scoped data stores, and Markdown/LaTeX documentation.
- It carries Git provenance metadata: library identifier, component identifier, pinned tag or commit SHA, and SHA-256 content hash.
- It ships with self-contained test benches (models containing stimuli and `Assert` blocks) that verify the component natively and in the editor.

### Lessons from Large `obliq-2` Models

Two production-scale models shaped this design:

- **FPV Vehicle** (`reference-models/fpv-vehicle.json`): Four motor instances share a `segregated_atomic` subsystem (`Motor_RR`), but carry zero parameters. Per-motor geometry (`MomentArms`, `ThrustDirection`, `RotorInertiaTorque`) leaked into `Frame`. Sensor and battery constants are hardcoded literals, and switching sensor fidelity (`modelled`, `noiseless`, `ideal`) requires a 5,800-line TypeScript builder.
- **Apollo Saturn IB** (`~/src/Apollo-Saturn-IB/model/saturn_ib_stack.json`): 3,318 blocks with zero subsystem references. Eight H-1 engines (4 gimbaled, 4 fixed) and six APS thrusters duplicate identical physics with different per-instance mounting vectors and scale factors, causing port-name drift (`F_N`/`M_Nm` vs. `Thrust_N`/`Moment_Nm`). Two stages duplicate a 77-block 6-DOF EOM solely because Stage 2 adds one initial angular-rate input port (`omega_0_rad_per_sec`). Sixteen copy-pasted timers pollute the top-level model with 16 path-mangled global data stores.

From these two models, seven design requirements follow directly:

1. Library components compile as shared **`segregated_atomic`** C modules with per-instance `<Name>_params_t`.
2. Stateful and dynamic blocks support **`PARAM_*`** parameter binding, not only `Source`, `Scale`, and `Evaluate`.
3. Subsystem input ports support **optional default values** when unconnected.
4. Data stores use **lexical subsystem scoping**, encapsulated at component boundaries.
5. Components **compose transitively** (components inside components, within or across libraries).
6. Host models embed a **deduplicated read-only snapshot** of each referenced component so V&V/VVA-pinned models remain self-contained and reproducible offline.
7. External JSON builders can write **minimal references** (optional port lists and **port-name wiring**) without hardcoding fragile port indices or stamping out internal blocks.

```mermaid
flowchart LR
  git[(Git / GitHub Repo)] --> cache
  local[(Linked Local Library)] --> resolver
  subgraph home [OBLIQ_HOME]
    db[(obliq.db)]
    cache["libraries/id/repo + immutable commit cache"]
    models["models/"]
  end
  cache --> resolver["Pure Library and Reference Resolver (src/lib/libraries/)"]
  models --> resolver
  resolver --> ui[Editor UI & Palette]
  resolver --> author[Component Authoring Mode]
  resolver --> api[Model Builder API & MCP]
  resolver --> cli[CLI: cgen, test, layout, pdf]
  resolver --> codegen["CodeGenerator (segregated_atomic C99)"]
```

---

## 2. Core `obliq-2` Subsystem Enhancements (Phase 1 Foundation)

All five enhancements below belong in Phase 1. They apply to core `obliq-2` subsystems as well as library components so that there is only one subsystem model to learn and maintain.

### 2.1 Core Subsystem Interface Contracts (`portSpecs`)

Extend `SubsystemParameters` with structured port specifications alongside the existing `inputPorts` and `outputPorts` name arrays:

```ts
export interface SubsystemPortSpec {
  /** Port name matching the corresponding input_port or output_port block */
  name: string
  /** C99 signal type, e.g. "double", "double[3]", "double[3][3]", "bool" */
  dataType: string
  /** Optional physical unit suffix or label (per CLAUDE.md, e.g. "m", "rad/s", "N") */
  unit?: string
  /** Optional human-readable description shown in tooltips and docs */
  description?: string
  /**
   * Input ports only: optional C99 initializer used when the caller leaves
   * this input port unconnected (e.g. "0.0", "{0.0, 0.0, 0.0}").
   * Presence of defaultValue marks the input port as optional.
   */
  defaultValue?: string
}
```

Rules:

- `inputPortSpecs?: SubsystemPortSpec[]` and `outputPortSpecs?: SubsystemPortSpec[]` live on `subsystem` and `for_iterator_subsystem` parameters.
- When `inputPortSpecs` is present, its order defines the canonical port order and keeps `inputPorts` synchronized (`inputPorts = inputPortSpecs.map(p => p.name)`). The same applies to `outputPortSpecs` and `outputPorts`.
- **Legacy models:** Models saved without `inputPortSpecs` / `outputPortSpecs` continue to load, simulate, and export without error. When opened in the editor UI, `obliq-2` infers `portSpecs` in memory from the code-generator type propagation rules (`TypePropagator`) and offers a non-destructive upgrade (or persists the inferred specs on explicit user Save, never mutating read-only or reference files silently).
- **Validation:** When a wire connects to a port with a declared `dataType`, both editor type propagation (`signalTypePropagation.ts`) and code generation (`TypePropagator.ts`) verify compatibility immediately against the contract. If both source and target ports carry `unit` metadata that disagrees, **Validate Model** emits a warning.

### 2.2 Default Values on Unconnected Subsystem Input Ports

When a caller leaves a subsystem input port unconnected:

1. If the port declares `defaultValue` (either on `inputPortSpecs` or on the inner `input_port` block's `parameters.defaultValue`), the port is **optional**:
   - **Validation** emits no unconnected-input error.
   - **Type propagation** assigns the port's declared `dataType` to the inner `input_port` output signal.
   - **C code generation** initializes `model-><Instance>.inputs.<Port>` to the validated C99 initializer (`defaultValue`) inside `_init` (and preserves it if no wire overwrites it in `_evaluate_algebraic`).
2. If the port has no `defaultValue`, existing behavior stays unchanged (warning or error according to current validation rules, zero-initialized in C).

Example benefit: A single `SixDofVarMass` component declares `omega_0_radps` (`double[3]`, `defaultValue: "{0.0, 0.0, 0.0}"`). Saturn IB Stage 1 leaves it unwired; Stage 2 wires separation angular rate to it.

### 2.3 Lexically Scoped Data Stores with Component Encapsulation

Today, `ModelData.dataStores[]` declares all data stores at the model root. Extend `SubsystemParameters` with an optional `dataStores?: DataStore[]` array and apply **lexical scoping**:

1. **Declaration scope:** A data store declared on the model root is visible to all non-encapsulated sheets and subsystems (100% backwards compatible with existing models). A data store declared on a subsystem is visible to that subsystem's sheets and all non-encapsulated child subsystems.
2. **Default placement in the editor:** When a user drops a `data_store_write` or `data_store_read` block inside a subsystem with a new store name that does not exist in an enclosing scope, the editor declares the store on that enclosing subsystem (not the model root). The user can promote or move a store's declaring scope in the subsystem or model Data Stores dialog.
3. **Name resolution:** A `data_store_read` or `data_store_write` resolves `storeName` by walking upward from its own sheet to the nearest enclosing subsystem (or model root) that declares `storeName`.
4. **Encapsulation boundary:** A **library component** (and any `segregated_atomic` external reference) forms a strict lexical barrier. Blocks inside a library component can read and write only data stores declared inside that component (or its child subsystems). They cannot access host-model data stores, and the host model cannot access a component's private data stores.
5. **Code generation:** `SubsystemCodeGenerator` already emits `<Sub>_data_stores_t data_stores;` per segregated subsystem and copies only stores whose names exist in `parentStoreNames`. Enforcing lexical resolution in `ModelFlattener` keeps private component stores completely isolated inside `<Component>_t.data_stores` with zero name collisions across instances.

Example benefit: Saturn IB's 16 `Triggered_Timer` copies collapse into one `TriggeredTimer` component with one private data store `t_trigger_s`, removing 16 mangled global entries from `ModelData.dataStores`.

### 2.4 Expanded `PARAM_*` Support Across Block Modules

Today, only `SourceBlockModule`, `ScaleBlockModule`, and `EvaluateBlockModule` read `PARAM_<name>` (bound to `model->params.<name>` inside segregated modules). Extend parameter binding to the remaining blocks needed by physical engineering components:

| Block Type | Parameterized Fields | C99 Mechanism |
|---|---|---|
| `transfer_function` | `numerator`, `denominator` (accept C99 expressions or parameter names per coefficient, e.g., `["1"]`, `["tau_s", "1"]`) | Compute state-space / derivative coefficients in `_init` or directly from `PARAM_<name>` |
| `discrete_transform` | `numerator`, `denominator`, `sampleInterval` | Same coefficient expression support, using `PARAM_<name>` |
| `integrator` | `initialValue`, `upperLimit`, `lowerLimit` | Accept parameter name or C99 expression; emit in `generateInitialization()` and post-integration limiting |
| `random_noise` | `seed`, `mean`, `stdDev` (or `noiseDensity`) | Accept `long` parameter for `seed` and `double` parameter for `mean`/`stdDev` so multiple instances produce independent streams |
| `limit` | `lowerLimit`, `upperLimit` | Accept parameter names or expressions for bounds |
| `rate_limiter` | `risingSlewLimit`, `fallingSlewLimit` | Accept parameter names or expressions |
| `quantizer` | `quantizationInterval` | Accept parameter name or expression |
| `lookup_1d`, `lookup_2d` | `inputValues`, `outputValues` (or table parameter reference) | Allow binding `inputValues` / `outputValues` to 1D/2D `double[N]` subsystem parameters when array sizes match |

Rules:

- `BlockModuleContext` already passes `parameterNames?: string[]` to block modules. Extend it with `parameterTypes?: Record<string, string>` so `TransferFunction`, `Integrator`, and `Lookup` modules can validate scalar vs. vector parameter dimensions at validation and codegen time.
- Extend `src/lib/blockParameterValidator.ts` and the corresponding `*Config.tsx` dialogs so users can enter either a literal number/array or a subsystem parameter reference.
- Bump `CODEGEN_VERSION` in `src/lib/wasm/cache/cacheKey.ts` when codegen output changes.

### 2.5 Runtime `Assert` Support Inside Segregated Subsystems

Lift the limitation documented in [design/00-architecture.md](../design/00-architecture.md#L708) where `Assert` blocks inside segregated subsystems are dropped:

1. **Segregated module assert table (`SubsystemCodeGenerator.ts`):** When generating with `asserts: true` (`#ifdef OBLIQ_ASSERTS`):
   - Emit `obliq_assert_result_t asserts[N]` and `int stop_requested` inside `<Sub>_t` when the subsystem (or any nested segregated child) contains `Assert` blocks.
   - Emit `<Sub>_assert_count()` and `<Sub>_assert_result(const <Sub>_t* model, int index, obliq_assert_result_t* out)` functions.
   - Evaluate the subsystem's `Assert` blocks once per major step (from the parent's post-algebra assert pass, never during RK4 minor stages `k2..k4`).
2. **Parent aggregation (`CodeGenerator.ts` / `AssertResults.ts`):**
   - `<model>_assert_count()` sums top-level asserts plus each segregated instance's `_assert_count()`.
   - `<model>_assert_result()` maps flat indices cleanly across top-level asserts and segregated instances, prefixing `qualified_name` with the instance path (for example `H1_Engine_3 / domain_check_mass_positive`).
   - Propagate `stop_requested` from any segregated instance to `model->stop_requested`.
3. **Production C export:** As today, `OBLIQ_ASSERTS` is not defined in normal C exports unless requested, so embedded builds incur zero runtime overhead.

### 2.6 Component-Scoped Error Diagnostics

Add a diagnostic attribution layer (`src/lib/diagnostics/componentDiagnostics.ts`) shared by editor validation, WASM compilation, `obliq:test`, and `OBLIQ_DEBUG_MATH`:

- Maintain a source map during expansion and flattening that maps each generated C identifier and prefixed block ID back to:
  - `instancePath` (e.g., `Main / S_IB_Stage / H1_Engine_3`)
  - `componentRef` (e.g., `obliq-engineering-core/h1_engine@v1.2.0 (a1b2c3d)`)
  - `innerBlockName` (e.g., `Thrust_vs_Time`)
- Classify every error into one of two scopes:
  - **Interface / Caller Error:** Missing required input, wire type mismatch on component boundary, invalid instance parameter value, or unresolved library/component. Reported directly on the host block (e.g., `H1_Engine_3 (obliq-engineering-core/h1_engine@v1.2.0): input "Cg_m" expects double[3], got double`).
  - **Internal Component Fault:** Algebraic loop, division by zero (`OBLIQ_DEBUG_MATH`), or internal type error inside a component snapshot. Reported with the component's identity and inner block name—never raw internal mangled IDs like `main__H1_3~inner_div_2`.

---

## 3. Model Document Schema (Version 2.3)

Bump `ModelData.version` in `src/lib/modelSchema.ts` to accept `'2.3'` alongside `'1.0'`, `'2.0'`, `'2.1'`, and `'2.2'`.

### 3.1 Top-Level `ModelData` Additions

```ts
export interface ModelData {
  version: '1.0' | '2.0' | '2.1' | '2.2' | '2.3'
  metadata: Metadata
  globalSettings: GlobalSettings
  parameters?: ModelParameter[]
  dataStores?: DataStore[]
  /**
   * Optional library declarations used by this model.
   * Allows the UI and CLI to know which Git URLs supply referenced libraries
   * and prompt for one-click clone when a library is missing locally.
   */
  libraries?: ModelLibraryRequirement[]
  /**
   * Deduplicated read-only snapshots of external components embedded in this
   * model. Keyed by snapshotKey (e.g. "obliq-engineering-core/h1_engine@a1b2c3d4").
   * Enables offline open, rendering, simulation, and C codegen even when the
   * source library repository is not cloned.
   */
  componentSnapshots?: Record<string, EmbeddedComponentSnapshot>
  sheets: Sheet[]
}
```

```ts
export interface ModelLibraryRequirement {
  /** Stable library slug matching obliq-library.json `id`, e.g. "obliq-engineering-core" */
  id: string
  /** Optional Git clone URL (HTTPS or SSH) for discovery / one-click clone */
  repoUrl?: string
  /** Optional human-readable description */
  description?: string
}

export interface EmbeddedComponentSnapshot {
  /** Library identifier */
  libraryId: string
  /** Component identifier within the library */
  componentId: string
  /** Resolved 40-character Git commit SHA, or "local-dirty" when synced from an uncommitted tree */
  commit: string
  /** Optional Git tag name if pinned by tag, e.g. "h1-engine/v1.0.0" or "v1.2.0" */
  tag?: string
  /** SHA-256 hex digest of the canonical component.json payload */
  contentHash: string
  /** True when the snapshot came from a dirty local working tree */
  dirty?: boolean
  /** ISO-8601 timestamp when embedded or last refreshed */
  syncedAt: string
  /** Minimum obliq-2 version required by the component, if declared */
  minObliqVersion?: string
  /** Subsystem block type: "subsystem" or "for_iterator_subsystem" */
  blockType: 'subsystem' | 'for_iterator_subsystem'
  /** Component metadata and interface contract */
  name: string
  description?: string
  category?: string
  icon?: string
  subsystemFunction?: SubsystemFunction
  inputPortSpecs: SubsystemPortSpec[]
  outputPortSpecs: SubsystemPortSpec[]
  showEnableInput?: boolean
  parameters: ModelParameter[]
  dataStores?: DataStore[]
  /** For Iterator settings when blockType === "for_iterator_subsystem" */
  iterationLimit?: number
  indexBase?: 0 | 1
  resetStates?: 'held' | 'reset'
  accumulateOutputs?: boolean
  /** Nested sheets that implement the component */
  sheets: Sheet[]
  /** Transitive snapshots needed if this component references other components */
  dependencies?: Array<{
    snapshotKey: string
    libraryId: string
    componentId: string
    commit: string
    tag?: string
    contentHash: string
  }>
}
```

### 3.2 Component Reference Block Shape

A library component instance on a sheet is a `subsystem` (or `for_iterator_subsystem`) block with `parameters.externalRef`:

```json
{
  "id": "sib__H1_Engine_1",
  "type": "subsystem",
  "name": "H1_Engine_1",
  "position": { "x": 420, "y": 120 },
  "parameters": {
    "externalRef": {
      "kind": "library",
      "libraryId": "obliq-engineering-core",
      "componentId": "h1_engine_gimbaled",
      "ref": "h1-engine-gimbaled/v1.1.0",
      "commit": "9f8c2a1e4b7d60123456789abcdef0123456789a",
      "contentHash": "sha256:4d91...",
      "snapshotKey": "obliq-engineering-core/h1_engine_gimbaled@9f8c2a1e"
    },
    "codeGenStrategy": "segregated_atomic",
    "parameters": [
      { "name": "Installation_location_m", "dataType": "double[3]", "defaultValue": "{0.0, -1.704, 1.704}" },
      { "name": "Neutral_tilt_Euler_angles_deg", "dataType": "double[3]", "defaultValue": "{0.0, -6.0, 0.0}" },
      { "name": "Engine_Mount_Point_Rotation", "dataType": "double[3]", "defaultValue": "{0.0, 0.0, 0.0}" },
      { "name": "Engine_Performance_Scaling_Factor", "dataType": "double", "defaultValue": "1.0543875" }
    ]
  }
}
```

Notice how minimal and clean this is for **external model-construction tools**:

- `inputPorts`, `outputPorts`, `inputPortSpecs`, `outputPortSpecs`, and `sheets` are **optional** on a block with `externalRef`.
- An external generator (such as `build-fpv-reference-model.ts` or Saturn IB scripts) can omit `componentSnapshots`, `commit`, `contentHash`, and `inputPorts`/`outputPorts`, writing only:
  - `externalRef: { kind: "library", libraryId, componentId, ref }` (where `ref` is a Git tag, commit SHA, or `"local"` for linked dev), plus
  - only the per-instance `parameters` it overrides (omitted parameters inherit the component defaults).
- When `obliq-2` loads, hydrates, simulates, tests, or builds the model, the resolver fills in the resolved `commit`, `contentHash`, `componentSnapshots[snapshotKey]`, synchronized port lists, and full instance parameter list.

### 3.3 Port-Name Wiring (`WireSchema`)

Extend `Wire` with optional `sourcePortName` and `targetPortName`:

```ts
export interface Wire {
  id: string
  sourceBlockId: string
  sourcePortIndex?: number
  sourcePortName?: string
  targetBlockId: string
  targetPortIndex?: number
  targetPortName?: string
  routing?: WireRouting
}
```

Resolution rules:

1. A wire must specify at least one of `sourcePortIndex` or `sourcePortName`, and at least one of `targetPortIndex` or `targetPortName`.
2. When `sourcePortName` (or `targetPortName`) is present, the loader and resolver look up the matching port name on the connected block and compute the effective numeric index (`sourcePortIndex` / `targetPortIndex`).
3. If the named port no longer exists after a component upgrade or edit, validation reports a clear error naming the block and missing port instead of silently wiring to the wrong index.
4. When the editor saves a wire attached to a subsystem or external reference, it stores **both** the port name and the current port index. Legacy models with indices only continue to work unchanged.

---

## 4. Unified External Reference Model

To keep `obliq-2` simple while preserving 100% backwards compatibility with existing `modelRef` models (`test-models/fpv/t01..t23.json`, `reference-models/fpv-demo-flight.json`), library components and local model references share **one unified external reference pipeline** (`src/lib/externalReferences.ts`).

### 4.1 Two Source Kinds Under One Abstraction

```ts
export type ExternalRef =
  | {
      kind: 'library'
      libraryId: string
      componentId: string
      /** Requested Git tag, commit SHA, or "local" (for live-linked authoring) */
      ref: string
      /** Resolved 40-char commit SHA (filled on hydrate/save) */
      commit?: string
      /** Canonical SHA-256 content hash */
      contentHash?: string
      /** Key into ModelData.componentSnapshots */
      snapshotKey?: string
      /** True if hydrated from a dirty local working tree */
      dirty?: boolean
    }
  | {
      kind: 'model'
      modelId: string
      /** null = latest saved file; positive integer = pinned saved version */
      version: number | null
      name?: string
      /** Optional snapshot key when cached in ModelData.componentSnapshots */
      snapshotKey?: string
    }
```

### 4.2 Backwards Compatibility for Legacy `parameters.modelRef`

- Existing blocks with `parameters.modelRef = { modelId, version, name }` (and no `externalRef`) are normalized in memory to `{ kind: 'model', ... }` by `externalRefOf(block)`.
- **No breaking change to existing models or tests:**
  - Legacy `modelRef` blocks without an explicit `codeGenStrategy` keep their current `flatten` + global parameter merge behavior so `t01..t23`, `reference-models/*.json`, `reference-models/*.pdf`, and existing model-reference tests produce identical outputs byte for byte.
  - New local model references (and legacy ones opted into `codeGenStrategy: 'segregated_atomic'`) gain shared C module generation, per-instance parameter overrides (when the referenced model declares parameters), port-name wiring, and unified UI badges and dialogs.
- Existing `src/lib/modelReferences.ts` exports remain as thin wrappers over `src/lib/externalReferences.ts` during migration.

### 4.3 Snapshot-First Resolution Order

When opening, validating, simulating, or building a model with `externalRef` (`kind: 'library'`):

```mermaid
flowchart TD
  start["Resolve library ExternalRef"] --> mode{"Library in Live-Link dev override?"}
  mode -- Yes --> live["Read component from local working tree; mark dirty if git status dirty"]
  mode -- No --> snap{"Embedded snapshot in componentSnapshots matches commit and hash?"}
  snap -- Yes --> useSnap["Use embedded snapshot (works offline)"]
  snap -- No --> libLookup["Resolve via LibraryLoader: CLI path, local linked library, or OBLIQ_HOME commit cache"]
  libLookup -- Found --> hydrate["Hydrate snapshot in memory and sync ports and defaults"]
  libLookup -- Missing --> err["ComponentMissingError with repoUrl for one-click clone"]
```

Key properties of this resolution order:

- **Offline & VVA safety:** Once a model embeds a snapshot pinned to commit `9f8c2a1e`, opening, simulating, testing, or exporting that model **always** produces identical results—even if the user is offline, on another machine, or has moved the library's `HEAD` forward by 50 commits.
- **Bare JSON ergonomics:** If an external script omits `componentSnapshots`, resolution falls straight through to `LibraryLoader`, resolves the exact `ref` (tag or commit), hydrates the snapshot, and runs cleanly.
- **No silent upgrades:** Fetching new commits from GitHub **never** modifies an existing model's pinned snapshot. Instead, the UI detects newer commits or tags touching `components/<componentId>/` and offers an explicit upgrade flow (§8.4).

---

## 5. Component Library Packaging and Repository Layout

One Git repository holds one domain library (for example `obliq-engineering-core`, `obliq-multirotor`, `obliq-saturn-ib`). In v1, components are pure `obliq-2` JSON block diagrams (no hand-written C source files).

### 5.1 Repository Directory Layout

```text
obliq-engineering-core/
├── obliq-library.json              # Library manifest (required)
├── README.md                       # Library overview
├── LICENSE
└── components/
    ├── triggered_timer/
    │   ├── component.json          # Component definition + sheets + interface contract
    │   ├── README.md               # Optional Markdown/LaTeX component documentation
    │   └── tests/
    │       ├── t01-rising-edge.json
    │       └── t02-reset.json
    ├── six_dof_var_mass/
    │   ├── component.json
    │   ├── README.md
    │   └── tests/
    │       ├── t01-free-fall.json
    │       └── t02-constant-thrust-var-mass.json
    └── h1_engine_gimbaled/
        ├── component.json
        ├── README.md
        └── tests/
            └── t01-nominal-burn.json
```

### 5.2 Library Manifest (`obliq-library.json`)

```json
{
  "schemaVersion": "1.0",
  "id": "obliq-engineering-core",
  "name": "Engineering Core",
  "description": "Reusable kinematics, dynamics, timers, frames, and control components.",
  "version": "1.0.0",
  "minObliqVersion": "3.10.0",
  "license": "MIT",
  "repository": "https://github.com/rrainey/obliq-engineering-core.git",
  "dependencies": [
    {
      "id": "obliq-math-primitives",
      "repoUrl": "https://github.com/rrainey/obliq-math-primitives.git",
      "defaultRef": "v1.0.0"
    }
  ],
  "categories": [
    "Kinematics",
    "Dynamics",
    "Propulsion",
    "Sensors",
    "Timing",
    "Frames"
  ],
  "components": [
    {
      "id": "triggered_timer",
      "path": "components/triggered_timer/component.json",
      "category": "Timing",
      "tags": ["timer", "trigger", "sequencer"]
    },
    {
      "id": "six_dof_var_mass",
      "path": "components/six_dof_var_mass/component.json",
      "category": "Dynamics",
      "tags": ["6dof", "quaternion", "variable-mass"]
    }
  ]
}
```

### 5.3 Component File (`components/<id>/component.json`)

A `component.json` file stores one extended subsystem definition plus metadata and test bench pointers:

```json
{
  "schemaVersion": "1.0",
  "id": "six_dof_var_mass",
  "name": "6-DOF Variable Mass",
  "version": "1.0.0",
  "category": "Dynamics",
  "icon": "6DOF",
  "description": "Variable-mass rigid-body 6-DOF quaternion equations of motion.",
  "minObliqVersion": "3.10.0",
  "deprecated": null,
  "blockType": "subsystem",
  "subsystemFunction": "plant",
  "showEnableInput": false,
  "inputPortSpecs": [
    { "name": "forces_body_N", "dataType": "double[3]", "unit": "N", "description": "Total body-frame force" },
    { "name": "moments_body_Nm", "dataType": "double[3]", "unit": "Nm", "description": "Total body-frame moment" },
    { "name": "mass_kg", "dataType": "double", "unit": "kg" },
    { "name": "mdot_kgps", "dataType": "double", "unit": "kg/s", "defaultValue": "0.0" },
    { "name": "inertia_kgm2", "dataType": "double[3][3]", "unit": "kg*m^2" },
    { "name": "inertia_dot_kgm2ps", "dataType": "double[3][3]", "unit": "kg*m^2/s", "defaultValue": "{{0,0,0},{0,0,0},{0,0,0}}" },
    { "name": "q0", "dataType": "double[4][1]", "defaultValue": "{{1},{0},{0},{0}}" },
    { "name": "pos_0_m", "dataType": "double[3]", "unit": "m", "defaultValue": "{0,0,0}" },
    { "name": "vel_body_0_mps", "dataType": "double[3]", "unit": "m/s", "defaultValue": "{0,0,0}" },
    { "name": "omega_body_0_radps", "dataType": "double[3]", "unit": "rad/s", "defaultValue": "{0,0,0}" }
  ],
  "outputPortSpecs": [
    { "name": "pos_inertial_m", "dataType": "double[3]", "unit": "m" },
    { "name": "vel_inertial_mps", "dataType": "double[3]", "unit": "m/s" },
    { "name": "vel_body_mps", "dataType": "double[3]", "unit": "m/s" },
    { "name": "accel_body_mps2", "dataType": "double[3]", "unit": "m/s^2" },
    { "name": "quat", "dataType": "double[4][1]" },
    { "name": "euler_rad", "dataType": "double[3]", "unit": "rad" },
    { "name": "dcm", "dataType": "double[3][3]" },
    { "name": "omega_body_radps", "dataType": "double[3]", "unit": "rad/s" },
    { "name": "omega_dot_body_radps2", "dataType": "double[3]", "unit": "rad/s^2" }
  ],
  "parameters": [
    { "name": "q_norm_gain", "dataType": "double", "defaultValue": "1.0", "description": "Quaternion normalization feedback gain" }
  ],
  "dataStores": [],
  "sheets": [ "..." ],
  "tests": [
    { "id": "free-fall", "name": "Free Fall Verification", "path": "tests/t01-free-fall.json" },
    { "id": "constant-thrust", "name": "Variable Mass Burn", "path": "tests/t02-constant-thrust-var-mass.json" }
  ]
}
```

### 5.4 Per-Component Tagging and Versioning Convention

To support long-term VVA pinning per component inside a multi-component library repository:

- Every component reference pins an exact **40-character Git commit SHA** (`commit`) and records an optional Git **tag** (`ref`).
- Both library-wide tags (e.g., `v1.2.0`) and per-component tags (e.g., `six_dof_var_mass/v1.0.0` or `components/six_dof_var_mass/v1.0.0`) are supported.
- **Update detection:** To detect updates for a specific component without false positives from unrelated components in the same repo, `obliq-2` runs:
  - `git log <pinnedCommit>..HEAD -- components/<id>/` (commits that actually changed that component)
  - `git tag --points-at` / tag scan matching either `<componentId>/v*` or repo-level `v*` tags that include commits touching `components/<id>/`.
- **Canonical content hash:** `sha256` of `component.json` serialized with sorted keys (ignoring `tests` and cosmetic whitespace) lets `obliq-2` detect whether a component's functional definition actually changed between two commits.

---

## 6. Local Storage, Git Resolution, and Multi-Version Cache

### 6.1 Disk Layout Under `$OBLIQ_HOME`

Extend `StoragePaths` (`src/lib/server/storage/paths.ts`):

```text
$OBLIQ_HOME/
├── obliq.db
├── local-secret
├── models/<id>/...
├── cache/wasm/<cacheKey>/...
└── libraries/
    ├── <libraryId>/
    │   ├── repo/                 # Cloned Git repo (for kind = 'git')
    │   └── snapshots/
    │       └── <commitSha>/      # Immutable extracted component JSONs by commit
    │           └── <componentId>.json
    └── catalog-cache.json        # Cached remote catalog index (optional)
```

- **Git-backed libraries (`source_kind = 'git'`):** Cloned into `$OBLIQ_HOME/libraries/<id>/repo` using the user's host `git` binary (`execFileSync('git', ...)` — never shell interpolation, inheriting SSH keys and Git credential helpers).
- **Linked local libraries (`source_kind = 'local'`):** Stays in place at the user's chosen directory (like `obliq:link` for models). Used for authoring, offline work, and local overrides.
- **Multi-version coexistence:** Reading a pinned historical commit/tag **never** runs `git checkout` on a shared working tree. Instead, `GitLibraryService` reads immutable blobs via `git show <commit>:obliq-library.json` and `git show <commit>:components/<id>/component.json`, caching the extracted JSON under `libraries/<id>/snapshots/<commitSha>/`. Two models—or two blocks in the same model—can pin different commits of the same component at the same time with zero working-tree conflicts.

### 6.2 SQLite Schema Additions (Migration 4)

Extend `src/lib/server/storage/db.ts` with Migration 4:

```sql
CREATE TABLE component_libraries (
  id              TEXT PRIMARY KEY,          -- matches obliq-library.json id (SAFE_SEGMENT)
  name            TEXT NOT NULL,
  description     TEXT,
  source_kind     TEXT NOT NULL CHECK (source_kind IN ('git', 'local')),
  repo_url        TEXT,                      -- Git clone URL (NULL for pure local)
  local_path      TEXT NOT NULL,             -- repo dir in OBLIQ_HOME or linked user dir
  visible         INTEGER NOT NULL DEFAULT 1,-- shown in editor palette
  live_override   INTEGER NOT NULL DEFAULT 0,-- resolve from working tree instead of pinned commit
  default_ref     TEXT,                      -- default branch/tag shown in palette
  head_commit     TEXT,                      -- last observed HEAD commit SHA
  last_fetched_at TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE library_catalog_sources (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  url             TEXT NOT NULL UNIQUE,      -- HTTPS URL or local file path to catalog JSON
  enabled         INTEGER NOT NULL DEFAULT 1,
  last_synced_at  TEXT,
  created_at      TEXT NOT NULL
);
```

### 6.3 Library Discovery Sources

Users can make libraries visible in three ways:

1. **Direct Git URL or Local Folder:** Add a Git URL (cloned via local `git`) or link an existing local folder on disk.
2. **Configurable Catalog Registry:** One or more catalog JSON URLs (stored in `library_catalog_sources`, plus an optional built-in default list of official libraries). A catalog JSON lists `{ id, name, description, repoUrl, categories, minObliqVersion }`, allowing the `/libraries` page to show "Available to Clone" libraries with a one-click **Clone** button.
3. **Model-Declared Library Requirements:** When opening a model whose `libraries[]` or `externalRef` blocks reference a library not yet installed locally, the editor displays a non-blocking banner (similar to `ExternalChangeBanner.tsx`): *"This model uses `obliq-engineering-core` (currently running from embedded snapshot). Clone library to inspect updates or edit?"*

### 6.4 Security Rules for Git Execution

- Execute `git` with `child_process.execFile` / `spawnSync` (`shell: false`) and explicit argument arrays.
- Validate `libraryId`, `componentId`, and `ref` against strict safe patterns (reject leading `-` on refs/URLs to prevent Git flag injection, and validate paths stay inside the repository root).
- Validate `repoUrl` schemes (`https://`, `http://`, `ssh://`, `git@host:path`, or local path when explicitly linking a local directory).
- Enforce command timeouts (default 60 s for clone/fetch, 10 s for local `git show` / `git status` / `git log`).

---

## 7. Code Generation, Provenance, and Diagnostics

### 7.1 Expansion and Deduplication in `CodeGenerator`

Update the code generation pipeline in `src/lib/codegen/` as follows:

1. **Unified External Expansion (`expandExternalReferences()`):**
   - Runs before `CodeGenerator.generate()` (replacing direct calls to `expandModelReferences()` across `/api/compile-wasm`, `/api/compile-wasm-stream`, `/api/generate-code`, `obliq:cgen`, `obliq:test`, and `obliq:pdf`).
   - Resolves each `externalRef` (snapshot-first for `kind: 'library'`, store/sibling loader for `kind: 'model'`), including transitive component references up to `MAX_REFERENCE_DEPTH = 8`, with cycle detection naming the full chain.
   - Maps port-name wires (`sourcePortName`/`targetPortName`) to verified port indices and applies `defaultValue` for unconnected optional input ports.
   - Deduplicates identical `(libraryId, componentId, commit, contentHash)` targets into **one synthetic definition subsystem** (`codeGenStrategy: 'segregated_atomic'`, `sharedModule: true`) and converts every instance block into a subsystem reference pointing to that definition with its own `parameters[]` overrides.
2. **Shared C Module Naming:**
   - Generate clean, deterministic, collision-free C module names from `<componentId>` (and append a short commit suffix `_<commit7>` only when two different commits of the same component coexist in one model).
   - Example: Eight `H1_Engine_1..8` instances in Saturn IB compile into **one** `h1_engine_gimbaled.h` / `h1_engine_gimbaled.c` pair with `h1_engine_gimbaled_params_t`, instantiated eight times inside `saturn_ib_stack_t`.
3. **WASM Cache Key (`src/lib/wasm/cache/cacheKey.ts`):**
   - Include the sorted list of resolved `(libraryId, componentId, commit, contentHash, dirty)` entries in `hashModel()` so live-link edits or component upgrades always invalidate the WASM cache.
4. **C Project Provenance (`cgen-manifest.json`):**
   - Extend `buildCProject()` in `src/lib/codegen/cProject.ts` to write a `components` array into `cgen-manifest.json`:

```json
"components": [
  {
    "libraryId": "obliq-engineering-core",
    "repoUrl": "https://github.com/rrainey/obliq-engineering-core.git",
    "componentId": "h1_engine_gimbaled",
    "ref": "h1-engine-gimbaled/v1.1.0",
    "commit": "9f8c2a1e4b7d60123456789abcdef0123456789a",
    "contentHash": "sha256:4d91...",
    "dirty": false,
    "cModule": "h1_engine_gimbaled",
    "instances": ["S_IB_Stage/H1_Engine_1", "S_IB_Stage/H1_Engine_2", "S_IB_Stage/H1_Engine_3", "S_IB_Stage/H1_Engine_4"]
  }
]
```

If any component has `dirty: true`, `cgen-manifest.json` also sets `"hasDirtyComponents": true` and emits a code generation warning so release/VVA builds can reject dirty exports.

---

## 8. Editor UI: Library Manager, Palette, and Canvas

### 8.1 Library Manager Page (`/libraries`)

Add a top-level `/libraries` page linked from the `/models` navigation bar (alongside `/tokens`):

- **Installed Libraries Tab:** Lists all registered Git and local libraries with:
  - Name, ID, source kind (`Git` / `Local`), current branch/HEAD commit, dirty badge, component count
  - **Show in Palette** toggle (`visible`)
  - **Live Dev Override** toggle (`live_override`) for local authoring loops
  - Actions: **Fetch Updates**, **Open in Authoring Mode**, **View Dependent Models**, **Remove / Unlink**
- **Discover / Clone Tab:** Shows libraries from configured catalog URLs (with **Clone** buttons), plus forms to **Clone from Git URL**, **Link Local Folder**, **Create New Library**, and **Manage Catalog URLs**.

### 8.2 Block Palette Extension (`BlockLibrarySidebar.tsx`)

Keep `blockTypes[]` intact (so `__tests__/block-type-consistency.test.ts` stays green) and extend `BlockLibrarySidebar.tsx`:

- Add a top segmented switch: **All** | **Built-in** | **Libraries**.
- Unified search filters both built-in blocks and enabled library components by name, description, library name, and tags.
- Group library components by library (and category inside each library).
- Each component card shows icon, name, library badge, default version/tag, and a rich hover tooltip listing input/output ports (with types and units) and parameters.
- Drag payload: add `application/obliq-component` JSON (`{ libraryId, componentId, ref }`) alongside `application/reactflow`. On drop, `CanvasReactFlow.tsx` hydrates the component snapshot into `ModelData.componentSnapshots` (if not already present) and creates the `externalRef` block with default instance parameters.

### 8.3 Canvas Visual Identity, Geometry, and PDF Export

- **One block geometry (`src/lib/layout/blockGeometry.ts`):** Library component blocks use the subsystem geometry rules (dynamic height from port count, port label widths, optional enable port), ensuring ELK layout and `obliq:pdf` align identically.
- **Visual distinction (`BlockNode.tsx` & `pdfRenderer.ts`):**
  - Library components render a subtle accent left border (or double-line frame) and a unified **Reference Badge** (evolving `ModelReferenceBadge.tsx`) showing tag or short commit (`v1.1.0` or `9f8c2a1`), status colors:
    - Blue: pinned & up to date
    - Amber (`update`): newer commit or tag touches this component in the local library
    - Orange (`dirty` / `live`): hydrated from uncommitted local changes
    - Gray (`snapshot`): library not installed locally (running from embedded snapshot)
    - Red (`missing` / `error`): bare reference with no snapshot and library missing
- **Double-click & Context Menu:**
  - **Double-click** opens the component's sheets **read-only** ("Peek Inside") with a top banner showing library/version/commit and buttons: **Open in Authoring Mode** (when local) and **Detach to Editable Subsystem** (copies snapshot sheets into a normal editable subsystem and removes `externalRef`).
  - **Block Properties** opens the unified Reference Config dialog: edit instance parameter overrides (with reset-to-default per parameter), inspect port contracts (types, units, defaults), inspect documentation, pin/switch tag or commit, or **Swap Component…** (lists compatible components matching connected port names/types and preserves wires).

### 8.4 Safe Upgrade Wizard

When a user clicks an `update` badge or **Upgrade Component…**:

1. `obliq-2` computes a structured diff between the current snapshot and the target commit/tag:
   - Added, removed, renamed, or retyped input/output ports (highlighting any connected wires that would break)
   - Added, removed, or retyped parameters (preserving existing instance values by name via `syncReferenceParameterSchema()`)
   - Commit log messages touching `components/<id>/` between the pinned commit and target commit
   - Deprecation notices or `minObliqVersion` checks
2. If multiple instances in the model share the old snapshot, the user chooses **"Upgrade this instance only"** (coexisting multi-version) or **"Upgrade all N instances of this component in this model"**.
3. Applying the upgrade updates `componentSnapshots`, remaps wires by port name, preserves compatible parameter values, and marks the model dirty for explicit user save.

---

## 9. Component Authoring Mode and Native Test Runner

### 9.1 Entering Authoring Mode (`/libraries/[libraryId]` and `/libraries/[libraryId]/components/[componentId]`)

Authoring Mode reuses the existing `obliq-2` canvas, blocks, type propagation, simulation plots, and layout engine, scoped cleanly to a **local** (editable) library folder:

- **Library Workspace View (`/libraries/[libraryId]`):**
  - Read-only **Git Status Bar**: current branch, HEAD commit SHA, clean/dirty file count, unpushed/tag summary (commits, tags, and pushes stay in the user's terminal).
  - Component table showing each component's name, category, port count, parameter count, test bench count, and last test status badge (`Pass` / `Fail` / `Not Run`).
  - **Run All Library Tests** button: executes all component test benches natively via the server test runner and displays a summary matrix.
  - **New Component** button: scaffolds `components/<id>/component.json`, `README.md`, and a starter `tests/t01-basic.json`.
- **Component Editor View (`/libraries/[libraryId]/components/[componentId]`):**
  - Reuses the sheet canvas to edit the component's internal sheets directly, saving directly to `components/<id>/component.json`.
  - **Interface & Metadata Drawer:** Edit `inputPortSpecs` (name, `dataType`, `unit`, `description`, `defaultValue`), `outputPortSpecs`, `parameters` (schema + defaults + descriptions), private `dataStores`, `category`, `icon`, `subsystemFunction`, `deprecated`, and Markdown/LaTeX `README.md` (with live preview).
  - **Tests Tab / Drawer:** Lists all test benches in `components/<id>/tests/`:
    - **New Test Bench:** Scaffolds a test model pre-wired with an instance of the component under test (`externalRef` pointing to `"local"`), `Source` stimuli, and an `Assert` block.
    - **Run Tests (Native):** Compiles and runs all test benches for this component via the native server endpoint (`POST /api/libraries/[id]/test`), showing per-bench Assert results, failed values, timestamps, and elapsed ms.
    - **Open in Editor (WASM):** Opens any individual test bench in the interactive model editor so the author can run WASM simulation, inspect `Signal Display` plots, and debug failures visually.

### 9.2 Extract Subsystem to Component Wizard

Available from any subsystem block's context menu in a regular model (**Extract to Library Component…**):

1. **Dependency Audit:** Inspects the selected subsystem's sheets recursively and reports:
   - References to host model-level `parameters[]` → offers one-click conversion into component `parameters[]`.
   - References to host `dataStores[]` → offers conversion into component-local `dataStores[]` or explicit input/output ports.
   - Dangling `sheet_label_source` / `sheet_label_sink` crossing outside the subsystem → flags as an error or offers conversion into ports.
   - Inferred `inputPortSpecs` and `outputPortSpecs` (types from `TypePropagator`, units inferred from suffix rules in `CLAUDE.md`).
2. **Destination & Scaffolding:** User picks a target local library, component ID, name, and category.
3. **Write & Replace:** Writes `components/<id>/component.json`, `README.md`, and a starter test bench, then optionally replaces the original subsystem in the host model with an `externalRef` instance pointing to the newly created component.

### 9.3 Live-Link Authoring Loop

While authoring a component and testing it inside a real vehicle model (such as `FPV Vehicle` or `Saturn IB`):

1. Enable **Live Dev Override** for the library on `/libraries`.
2. Edit and save the component in Authoring Mode.
3. Return to the host model tab: focus detection (extending `useReferencedModelUpdates.ts`) reloads the changed component, updates ports/parameters, invalidates WASM cache, and marks instances with an orange `live` badge.
4. Once tests pass and the user runs `git commit` and `git tag` in the library repo, turn off **Live Dev Override** and click **Pin to Commit/Tag** in the host model to lock the clean snapshot.

---

## 10. HTTP API, Model Builder API, MCP Server, and CLI

### 10.1 New HTTP API Routes (`src/app/api/libraries/`)

All routes set `export const runtime = 'nodejs'` and authenticate with `authenticateRequest()` (API token or session cookie):

| Route | Methods | Purpose |
|---|---|---|
| `/api/libraries` | `GET`, `POST` | List installed libraries (plus catalog entries); clone Git repo, link local folder, or initialize a new local library |
| `/api/libraries/[id]` | `GET`, `PATCH`, `DELETE` | Get library manifest, components, and Git status; toggle `visible` / `live_override`; unlink or remove |
| `/api/libraries/[id]/fetch` | `POST` | Run `git fetch --tags` on a Git-backed library and return updated refs |
| `/api/libraries/[id]/components` | `GET`, `POST` | List components (at HEAD, local working tree, or `?ref=<tag\|sha>`); create a new component in a local library |
| `/api/libraries/[id]/components/[cid]` | `GET`, `PUT`, `DELETE` | Read component JSON/docs/versions (supports `?ref=<tag\|sha>`); save edited component in a local library; delete component |
| `/api/libraries/[id]/components/[cid]/updates` | `GET` | Given `?fromCommit=<sha>`, return commits/tags touching the component and the interface/parameter diff |
| `/api/libraries/[id]/test` | `POST` | Run native `modelTestRunner.ts` tests for one component (`componentId`), one test bench (`testPath`), or the whole library; returns structured `ModelTestReport[]` |
| `/api/libraries/catalogs` | `GET`, `POST`, `DELETE` | Manage configurable library catalog JSON URLs |

### 10.2 Model Builder API Additions (`/api/model-builder`)

| Method | `action` | Parameters | Purpose |
|---|---|---|---|
| `GET` | `listLibraries` | optional `includeHidden` | List registered libraries and their components |
| `GET` | `getComponent` | `libraryId`, `componentId`, optional `ref` | Return component interface contract, parameter schema, and docs |
| `POST` | `addComponentReference` | `modelId`, `sheetId`, `libraryId`, `componentId`, optional `ref`, `name`, `position`, `parameters` | Instantiate a library component block and embed its deduplicated snapshot |
| `PUT` | `upgradeComponentReference` | `modelId`, `blockId`, `ref`, optional `upgradeAll`, `dropMissingWires` | Upgrade a component instance to a target tag/commit and remap wires by port name |
| `PUT` | `swapComponentReference` | `modelId`, `blockId`, `libraryId`, `componentId`, optional `ref`, `dropMissingWires` | Swap to another interface-compatible component while preserving wires by port name |
| `POST` | `hydrateComponents` | `modelId`, optional `refreshSnapshots` | Resolve bare `externalRef` blocks and port-name wires into full embedded snapshots |
| `POST` | `addConnection` *(extended)* | adds optional `sourcePortName`, `targetPortName` | Wire blocks by port name or numeric index |

### 10.3 MCP Server Additions (`mcp-server/`)

Expose matching MCP tools calling the endpoints above:

- `list_libraries`
- `list_library_components`
- `get_library_component`
- `add_component_reference`
- `upgrade_component_reference`
- `swap_component_reference`
- `run_library_tests`
- Extend `add_connection` to accept `source_port_name` and `target_port_name`.

### 10.4 CLI Tools (`scripts/`)

1. **Shared library resolution flags** on `obliq:cgen`, `obliq:test`, `obliq:pdf`, and `obliq:layout`:
   - `--library-path <dir>` (repeatable) and environment variable `OBLIQ_LIBRARY_PATH` (colon-separated list of library directories or parent folders containing libraries).
   - Optional `--lockfile <path>` (a `obliq-libraries.lock.json` pinning library IDs to exact commits and repo URLs for CI).
   - Resolution order for bare (un-hydrated) references: `--library-path` / `OBLIQ_LIBRARY_PATH` → `$OBLIQ_HOME/libraries/` (when store exists). Hydrated models with embedded snapshots work with zero flags and no `$OBLIQ_HOME`.
   - `--strict-clean` on `obliq:cgen` and `obliq:test`: fail with exit code 2 if any component snapshot is marked `dirty: true` (for VVA/release CI gates).
2. **New CLI command: `npm run obliq:lib`** (`scripts/obliq-lib.ts`):
   - `obliq:lib list` — list registered libraries and versions
   - `obliq:lib clone <git-url>` / `obliq:lib link <dir>` — register a library without opening the browser
   - `obliq:lib hydrate <model.json>` — resolve bare `externalRef` blocks and write embedded snapshots into a model JSON (ideal for CI and programmatic builder post-processing)
   - `obliq:lib test <library-dir-or-id> [componentId]` — run all component test benches natively (with `--json` and `--junit <file>` for GitHub Actions CI in library repositories)
   - `obliq:lib check-updates <model.json>` — report pinned components that have newer commits/tags available

---

## 11. Migration, Compatibility, and Invariants

| Invariant (from `design/00-architecture.md`) | How This Design Keeps It |
|---|---|
| Reference models equal builder output byte for byte | Legacy `modelRef` and v2.2 files remain valid without mutation; `portSpecs` inference is non-destructive until explicit user save. |
| Public port names of shipped models do not change | `FPV Vehicle` top-level ports and generated C headers do not change. |
| One block geometry (`blockGeometry.ts`) | Library component blocks use `blockGeometry.ts` for canvas, ELK layout, and PDF rendering. |
| One generated-C path | Browser WASM, native `obliq:test` / Authoring Mode tests, and `obliq:cgen` all call `expandExternalReferences()` → `CodeGenerator`. |
| Pure library code in `src/lib/` | Schema, snapshot resolution, port-name wire mapping, upgrade diffing, and codegen stay pure in `src/lib/`; Git and SQLite stay strictly in `src/lib/server/`. |
| Bump `CODEGEN_VERSION` | Bump `CODEGEN_VERSION` in `src/lib/wasm/cache/cacheKey.ts` for each codegen change in Phase 1. |

---

## 12. Phased Implementation Plan

Because all five core `obliq-2` enhancements and the v1 library workflows belong in Phase 1, organize delivery into five sequential, independently testable milestones:

### Milestone 1A — Core `obliq-2` Subsystem Foundation
- Add `inputPortSpecs`, `outputPortSpecs`, `defaultValue` handling for unconnected subsystem inputs, and port-name wire resolution (`sourcePortName`/`targetPortName`) in schema, type propagation, validation, and codegen.
- Add lexical `dataStores[]` scoping on subsystems with encapsulation at segregated external-reference boundaries.
- Expand `PARAM_*` support to `TransferFunction`, `DiscreteTransform`, `Integrator`, `RandomNoise`, `Limit`, `RateLimiter`, `Quantizer`, and `Lookup1D`/`Lookup2D` (with native C unit tests).
- Add runtime `Assert` generation and aggregation for segregated subsystems (`OBLIQ_ASSERTS`).
- Add component-scoped diagnostic source mapping (`src/lib/diagnostics/componentDiagnostics.ts`).

### Milestone 1B — Library Storage, Git Cache, and Unified Resolver
- Add SQLite Migration 4 (`component_libraries`, `library_catalog_sources`) and `$OBLIQ_HOME/libraries/` path helpers.
- Implement `GitLibraryService` (`src/lib/server/libraries/`) for safe `git` clone, fetch, status, commit/tag log, and immutable `git show` snapshot caching, plus local linked library loading and catalog fetching.
- Implement pure `src/lib/externalReferences.ts` (unifying `library` and legacy `model` refs, snapshot-first resolution, transitive expansion, cycle detection, and interface/parameter diffing).
- Extend `ModelDataSchema` to version `2.3` (`libraries`, `componentSnapshots`, `externalRef`).

### Milestone 1C — Codegen Provenance, CLI, API, and MCP
- Wire `expandExternalReferences()` into `/api/compile-wasm`, `/api/compile-wasm-stream`, `/api/generate-code`, `obliq:cgen`, `obliq:test`, `obliq:pdf`, and `obliq:layout`.
- Record component provenance and `hasDirtyComponents` in `cgen-manifest.json`; add component hashes to WASM cache keys.
- Add `--library-path` / `OBLIQ_LIBRARY_PATH`, `--lockfile`, `--strict-clean`, and `scripts/obliq-lib.ts` (`npm run obliq:lib`).
- Add `/api/libraries/**` routes, new `/api/model-builder` actions, and matching MCP server tools.

### Milestone 1D — Editor UI: Library Manager, Palette, Canvas, and Upgrade Wizard
- Build `/libraries` management page (installed libraries, catalog discovery, clone/link/create, visibility and live-override toggles).
- Extend `BlockLibrarySidebar.tsx` with Built-in / Libraries filtering, search, hover previews, and drag-and-drop hydration.
- Update `BlockNode.tsx`, `pdfRenderer.ts`, unified Reference Badge, Read-Only "Peek Inside" banner, Detach/Fork action, Swap Component dialog, and Safe Upgrade Wizard.

### Milestone 1E — Component Authoring Mode, Extraction Wizard, and Validation Proof
- Build `/libraries/[libraryId]` and `/libraries/[libraryId]/components/[componentId]` authoring views (sheet editor, Interface & Metadata Drawer, Markdown/LaTeX docs, read-only Git status bar, Tests drawer wired to native `POST /api/libraries/[id]/test`, and one-click "Open Test Bench in Editor").
- Build the **Extract Subsystem to Component Wizard** (dependency audit + scaffolding).
- Validate the complete design end to end by extracting a pilot **`obliq-engineering-core`** library (for example `TriggeredTimer`, `SixDofVarMass`, `BldcMotorProp`, and `BatteryPack`), running its native test suite via `obliq:lib test` and the Authoring Mode UI, and verifying numeric parity against the reference models.

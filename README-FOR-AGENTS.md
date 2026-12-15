# obliq-2 Guide for AI Agents & Automated Model Generators

This document is a practical handbook for AI agents and automated scripts (especially Python) that **generate, modify, validate, test, compile, or parse** `obliq-2` models and reusable component libraries.

---

## 1. Fastest Path: How to Generate a Valid Model

You have three supported ways to construct models programmatically:

| Approach | Best For | Key Entry Point |
|---|---|---|
| **Python Builder (Recommended for scripts)** | Offline Python pipelines, parametric sweeps, vehicle/plant builders, test benches | [`python/obliq_builder.py`](python/obliq_builder.py) |
| **Minimal Authoring JSON + CLI** | Any language emitting JSON directly | [`schemas/obliq-model.schema.json`](schemas/obliq-model.schema.json) + `obliq:validate` / `obliq:import` |
| **MCP Server / Model Builder HTTP API** | Interactive edits against a running local `obliq-2` server | `mcp-server/` (33 tools) or `/api/model-builder` |

### End-to-End Python Example

`python/obliq_builder.py` has **zero third-party dependencies** (pure Python 3.10+ stdlib; NumPy arrays are accepted automatically via `.tolist()`).

```python
import sys
sys.path.insert(0, "/path/to/obliq-2/python")

from obliq_builder import LibraryCatalog, ModelBuilder

# 1. Discover peer/local component libraries (validates port & parameter names in Python)
catalog = LibraryCatalog.discover()

# 2. Construct the model
m = ModelBuilder("DropTest", dt=0.01, duration=2.0, algorithm="rk4")
s = m.main_sheet

f = s.constant("Force_N", [0.0, 0.0, 0.0])
tau = s.constant("Moment_Nm", [0.0, 0.0, 0.0])
g = s.constant("Gravity_mps2", [0.0, 0.0, 9.81])
kin = s.component(
    "Kinematics",
    "obliq-engineering-core",
    "rigid_body_6dof_fixed",
    ref="v0.1.0",
    params={"mass_kg": 1.5, "pos0_ned_m": [0.0, 0.0, -100.0]},
    catalog=catalog,
)
disp_pos = s.signal_display("Position_NED_m")
disp_vel = s.signal_display("Velocity_NED_mps")

s.connect(f, kin, dst_port="force_body_N")
s.connect(tau, kin, dst_port="moment_body_Nm")
s.connect(g, kin, dst_port="gravity_ned_mps2")
s.connect(kin, disp_pos, src_port="pos_ned_m")
s.connect(kin, disp_vel, src_port="vel_ned_mps")

# 3. Save, validate, auto-layout, hydrate snapshots, and import into the web app
model_path = m.save("drop_test.json")
val = m.validate(model_path, library_paths=catalog.library_paths)
assert val["valid"], val

imp = m.import_to_app(model_path, upsert=True, hydrate=True, layout=True, library_paths=catalog.library_paths)
print("Open in browser:", imp["url"])
```

---

## 2. Minimal Authoring JSON Format

If you generate JSON directly (without `obliq_builder.py`), `obliq-2`'s normalizer (`src/lib/modelNormalizer.ts`) runs automatically in `parseModelDocument`, `obliq:validate`, `obliq:import`, `obliq:layout`, `obliq:test`, and `obliq:cgen`. You do **not** need to emit UI boilerplate:

- **Optional top-level fields:** `version` (defaults to `"2.3"`), `metadata` (auto-timestamped), `globalSettings` (defaults to `dt=0.01`, `duration=10.0`, `rk4`), `parameters`, `dataStores`.
- **Optional sheet/block fields:** sheet `id`/`name`/`extents`, block `id` (slugified from `name`), block `position` (defaults to `{ "x": 0, "y": 0 }` — run `obliq:layout` or `obliq:import --layout` to lay out diagrams automatically).
- **Native JSON arrays for C99 initializers:** `ModelParameter.defaultValue`, `SubsystemPortSpec.defaultValue`, and `DataStore.initialValue` all accept native JSON numbers, booleans, 1D arrays (`[0, 0, 9.81]`), or 2D arrays (`[[1, 0], [0, 1]]`) in addition to C99 strings (`"{0, 0, 9.81}"`). They are normalized to C99 strings automatically.
- **Name-based wires & automatic single-port indices:**
  - Wire `id` is optional (auto-generated).
  - Use `sourceBlock` / `targetBlock` (block `name` or `id`) instead of `sourceBlockId` / `targetBlockId`.
  - Use `sourcePort` / `targetPort` (aliases for `sourcePortName` / `targetPortName`) for multi-port blocks and library components.
  - Omit port index/name entirely on single-port blocks (defaults to port `0`).
- **Library component shorthand:** On a `subsystem` block with `parameters.externalRef.kind === "library"`, `codeGenStrategy` defaults to `"segregated"`, and `obliq:import --hydrate` / `obliq:lib hydrate` automatically populates `inputPorts`, `outputPorts`, `inputPortSpecs`, `outputPortSpecs`, and `componentSnapshots`.

### Minimal Valid Model Example

```json
{
  "sheets": [
    {
      "blocks": [
        { "type": "source", "name": "Accel_mps2", "parameters": { "signalType": "constant", "dataType": "double", "value": 9.81 } },
        { "type": "integrator", "name": "Velocity_mps", "parameters": { "initialValue": 0.0 } },
        { "type": "signal_display", "name": "VelDisplay", "parameters": {} }
      ],
      "connections": [
        { "sourceBlock": "Accel_mps2", "targetBlock": "Velocity_mps" },
        { "sourceBlock": "Velocity_mps", "targetBlock": "VelDisplay" }
      ]
    }
  ]
}
```

### Exported JSON Schemas

Machine-readable JSON Schemas (Draft 2020-12, generated directly from Zod v4 via `npm run obliq:schemas`):
- [`schemas/obliq-model.schema.json`](schemas/obliq-model.schema.json) — model files (`ModelData` v1.0–v2.3, canonical and minimal authoring forms)
- [`schemas/obliq-component.schema.json`](schemas/obliq-component.schema.json) — library component documents (`components/<id>.json`)
- [`schemas/obliq-library.schema.json`](schemas/obliq-library.schema.json) — library manifests (`obliq-library.json`)

---

## 3. CLI Toolchain Reference

All commands run from the `obliq-2` repository root (Node.js 26+):

| Command | Purpose | Key Flags |
|---|---|---|
| `npm run obliq:validate -- <file.json>` | Schema, port/block name resolution, library expansion, and multi-sheet signal-type validation | `--json`, `--library-path <dir>`, `--strict-clean` |
| `npm run obliq:import -- <file.json>` | Normalize, hydrate snapshots, ELK layout, validate, and upsert into local `$OBLIQ_HOME` app storage | `--name "<N>"`, `--id <uuid>`, `--upsert`, `--link`, `--layout`, `--hydrate`/`--no-hydrate`, `--out <file>`, `--no-store`, `--library-path <dir>`, `--json` |
| `npm run obliq:layout -- <file.json>` | Run ELK diagram auto-layout or print layout quality metrics | `--in-place`, `-o <out.json>`, `--report`, `--tidy-labels`, `--json` |
| `npm run obliq:test -- <file-or-model>` | Compile to native C (`$CC`/`cc`) and execute all `Assert` blocks | `--json`, `--junit <file>`, `--all`, `--keep`, `--timeout <s>`, `--library-path <dir>`, `--strict-clean` |
| `npm run obliq:cgen -- <file.json> --out <dir>` | Generate standalone C99 + CMake project + `cgen-manifest.json` | `--compile`, `--name <id>`, `--dt <s>`, `--algorithm rk4\|euler`, `--debug-math`, `--library-path <dir>`, `--strict-clean`, `--json` |
| `npm run obliq:lib -- <subcmd>` | Manage & test component libraries (`list`, `clone`, `link`, `init`, `hydrate`, `test`, `check-updates`) | `--json`, `--junit <file>`, `--library-path <dir>`, `--refresh` |
| `npm run obliq:schemas` | Regenerate `schemas/*.schema.json` from Zod schemas | `--out-dir <dir>` |
| `npm run obliq:pdf -- <file.json> -o <out.pdf>` | Export vector PDF of all sheets | `--scope model\|subsystem\|sheet` |

**Exit codes:**
- `obliq:validate`: `0` valid, `1` validation errors, `2` file/CLI error.
- `obliq:test` / `obliq:lib test`: `0` all Asserts passed, `1` Assert failed or no Asserts found, `2` build/runtime/file error.

**Testing isolation tip:** Set `OBLIQ_HOME=/tmp/my-isolated-home` in automated tests so CLI calls never pollute `~/.config/obliq-2`. Set `OBLIQ_AUTO_DISCOVER_LIBRARIES=0` if you do not want sibling library folders auto-linked during hermetic tests.

---

## 4. Block Parameter Cheat Sheet & Common Gotchas

These are the exact parameter keys expected by codegen and type propagation (the most common source of subtle bugs in generated JSON):

### Sources & Ports
- **`source` (constant):** `{ "signalType": "constant", "dataType": "double[3]", "value": [0, 0, 9.81] }`.
  - For a **parameter reference**, set `{ "signalType": "constant", "dataType": "double[3]", "useParameter": true, "parameterName": "g_ned_mps2" }` (do **not** omit `dataType` for vectors/matrices!).
  - Waveforms: `signalType` in `"constant" | "step" | "ramp" | "sine" | "square" | "triangle" | "chirp" | "noise"`.
- **`input_port` / `output_port`:** `{ "portName": "vel_ned_mps", "dataType": "double[3]" }`.
  - Always set `dataType` explicitly on `input_port` and `output_port` blocks inside components so vector/matrix types are unambiguous.
  - Optional component inputs: add `"defaultValue": "{0.0, 0.0, 0.0}"` (or `[0, 0, 0]`) on both the `inputPortSpecs` entry and the inner `input_port` block.

### Math & Linear Algebra
- **`sum`:** `{ "signs": "+-", "numInputs": 2 }` (`signs` length controls port count and sign per input).
- **`multiply` vs `matrix_multiply`:**
  - `multiply` is **element-wise** (or scalar × vector/matrix), with `{ "numInputs": 2 }`.
  - `matrix_multiply` is **linear algebra matrix/vector product** ($A \cdot B$ or $A \cdot v$), always 2 inputs (`0` = left operand, `1` = right operand). **Never use `multiply` for `DCM * vec`!**
- **`scale`:** `{ "gain": 2.5 }` or `{ "gain": "mass_kg" }` or `{ "gain": "1/mass_kg" }`.
- **`evaluate`:** `{ "numInputs": 2, "expression": "sqrt(in(0)*in(0) + in(1)*in(1))" }`.
  - Inputs are **0-indexed**: `in(0)`, `in(1)`, ...
  - Vector element indexing: `in(0)[0]`, `in(0)[1]`, `in(0)[2]`.
  - Model/subsystem parameter identifiers used inside `expression` are automatically rewritten to `PARAM_<name>` in shared segregated modules.
  - Output is scalar `double` (use `mux` to assemble vectors from multiple `evaluate` blocks).
- **`mux` / `demux`:**
  - `mux`: `{ "rows": 3, "cols": 1 }` produces `double[3]` (when `cols == 1`) or `double[rows][cols]` (for matrices, row-major input order `0 .. rows*cols-1`).
  - `demux`: `{ "outputCount": 3 }` splits a vector into scalar outputs `0 .. outputCount-1`.
- **`cross` / `dot` / `mag` / `transpose`:** empty parameters `{}`. `cross` and `dot` take 2 vector inputs; `mag` takes 1 vector; `transpose` takes 1 matrix.

### Dynamics & State
- **`integrator`:** `{ "initialValue": 0.0, "showInitPort": false, "showResetInput": false, "showEnableInput": false }`.
  - Port `0`: derivative $\dot{x}$.
  - Port `1` (when `showInitPort: true`): initial condition $x(0)$ — **this also drives the integrator's vector/matrix output type** when `initialValue` is scalar/omitted!
  - Special control ports: `targetPortIndex: -1` (enable), `targetPortIndex: -2` (reset).
  - Always connects cleanly to break algebraic loops (both `integrator` and `unit_delay` are type & execution loop breakers).
- **`unit_delay`:** `{ "initialValue": 0.0 }`. Advances once per major step (after RK4 sub-stages).

### Aerospace / 3D Orientation
- **`orientation_conversion`:** `{ "conversionType": "<mode>" }` where `<mode>` is one of:
  - `"euler_to_dcm"`, `"euler_to_quat"` — **3 scalar inputs** (`0`: `phi`, `1`: `theta`, `2`: `psi`, **in radians**, ZYX 3-2-1 sequence).
  - `"dcm_to_euler"`, `"quat_to_euler"` — **1 input** (`double[3][3]` or `double[4][1]`), **1 output** `double[3]` (`[phi, theta, psi]` in **radians**).
  - `"quat_to_dcm"` — **1 input** `double[4][1]`, **1 output** `double[3][3]` (passive NED-to-Body $C_{B/N}$).
  - `"dcm_to_quat"` — **1 input** `double[3][3]`, **1 output** `double[4][1]`.
  - **Quaternion convention:** **scalar-first `double[4][1]`** = $[q_0, q_1, q_2, q_3]^T$ where $q_0 = \cos(\theta/2)$.
- **`body2quaternion_rates`:** 4 inputs (`0`: `q` `double[4][1]`, `1`: `P`, `2`: `Q`, `3`: `R` in `rad/s`), 1 output $\dot{q}$ (`double[4][1]`).

### Verification & Routing
- **`assert`:**
  - `mode: "near"` — **2 inputs** (`0`: actual, `1`: expected), `{ "mode": "near", "tolerance": 1e-6, "relativeTolerance": 0 }`.
  - `mode: "bounds"` — **1 input**, `{ "mode": "bounds", "lowerBound": 0, "upperBound": 10 }`.
  - `mode: "true"` / `"false"` — **1 boolean/scalar input**.
  - Optional time window: `afterTime`, `beforeTime`; optional early exit: `stopOnFailure: true`.
  - Works inside segregated subsystems and library components as well as top-level test benches.
- **`sheet_label_sink` / `sheet_label_source`:** `{ "signalName": "MySignal" }`. Connects signals cleanly across blocks without long crossing wires (and across sibling sheets at the same scope).
- **`no_connection`:** `{}`. Terminates unused outputs explicitly (prevents dangling-output ambiguity).

---

## 5. Component Libraries & Auto-Discovery

A component library is a Git repository (or local directory) with two required items:
1. **`obliq-library.json`** at its root containing `"format": "obliq-component-library"` (the unambiguous discovery marker), `"schemaVersion": "1.0"`, `id`, `name`, `version`, and `components: [{ "id", "path", "category" }]`.
2. **`components/`** directory containing `<componentId>.json` (`ComponentDocument` v1.0) and optional `tests/<bench>.json` test benches.

**Peer-folder auto-discovery:** When `obliq-2` runs from e.g. `~/src/obliq-2`, it automatically scans immediate sibling folders (`~/src/*`) and links any directory matching `obliq-library.json` + `components/`. Use `OBLIQ_LIBRARY_PATH` or `--library-path <dir>` to point CLI tools at libraries located anywhere else.

### Referencing a Library Component in Model JSON

```json
{
  "id": "kin",
  "type": "subsystem",
  "name": "Kinematics",
  "parameters": {
    "codeGenStrategy": "segregated",
    "externalRef": {
      "kind": "library",
      "libraryId": "obliq-engineering-core",
      "componentId": "rigid_body_6dof_fixed",
      "ref": "v0.1.0"
    },
    "parameters": [
      { "name": "mass_kg", "dataType": "double", "defaultValue": 1.5 },
      { "name": "pos0_ned_m", "dataType": "double[3]", "defaultValue": [0, 0, -100] }
    ]
  }
}
```

Then run `npm run obliq:import -- my_model.json --hydrate --layout --upsert` (or `npm run obliq:lib -- hydrate my_model.json`) to embed the offline `componentSnapshots` entry and port specs.

---

## 6. Parsing & Inspecting Existing `obliq-2` Models

When writing an agent or script that **reads** existing models:

1. **Handle both wrapper and bare formats:**
   - Managed store files look like `{ "name": "MyModel", "data": { "version": "2.3", "sheets": [...] } }`.
   - Exported/authored files may be bare `ModelData` (`{ "sheets": [...] }`).
   - Always check: `data = doc["data"] if ("data" in doc and "sheets" not in doc) else doc`.
2. **Walk sheets recursively:** Inline subsystems store child sheets at `block["parameters"]["sheets"]`.
3. **Resolve library components via `componentSnapshots`:** Library component blocks do **not** inline `block.parameters.sheets`. Look up `ref = block["parameters"]["externalRef"]`, compute `key = ref.get("snapshotKey") or f"{ref['libraryId']}/{ref['componentId']}@{ref.get('commit', 'local-dirty')}"`, and read `data["componentSnapshots"][key]`.
4. **Resolve wire endpoints cleanly:**
   - A wire may specify `sourcePortName`/`targetPortName` (or `sourcePort`/`targetPort`) in addition to (or instead of) `sourcePortIndex`/`targetPortIndex`.
   - Special negative `targetPortIndex`: `-1` = subsystem/integrator **enable**, `-2` = integrator **reset**.
5. **Check signal conventions:** Follow `CLAUDE.md` unit suffixes (`_m`, `_mps`, `_mps2`, `_rad`, `_deg`, `_radps`, `_radps2`, `_N`, `_Nm`, `_kg`, `_s`, `_V`, `_A`, `_W`). Angular signals on canonical interfaces use **radians** unless explicitly suffixed `_deg` / `_dps`.

---

## 7. Troubleshooting Common Failures

| Symptom | Cause | Fix |
|---|---|---|
| `Cannot determine output type for <Sub> port <p>` | Library component has no embedded snapshot and no `outputPortSpecs` | Run `obliq:lib hydrate` / `obliq:import --hydrate`, or pass `--library-path <dir>` |
| `Algebraic loop detected` | Combinational cycle without a state block | Break feedback with an `integrator` or `unit_delay` |
| Matrix × vector type error | Used `multiply` instead of `matrix_multiply` | Switch block type to `matrix_multiply` |
| Quaternion dimension mismatch | Used `double[4]` instead of `double[4][1]` | Quaternions in `orientation_conversion` and `body2quaternion_rates` are `double[4][1]` |
| `Parameter name conflicts with a top-level block name` | Model parameter and top-level block share the same identifier | Rename either the parameter or the block |
| Dirty component error under `--strict-clean` | Library repo has uncommitted changes or `ref: "local"` | Commit & tag the library repo and pin `ref` to the tag or commit SHA |
| Unconnected optional input warning | Optional port missing `defaultValue` in `inputPortSpecs` | Add `"defaultValue"` (C99 string or JSON value) to the port's `inputPortSpecs` entry |

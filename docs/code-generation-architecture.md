# Code Generation Architecture

This document describes the C code that `obliq-2` generates, how algebraic evaluation and state integration work, how segregated subsystems compile as C modules, and how to embed the exported C library in a host program.

For the TypeScript pipeline stages (`ModelFlattener`, `CodeGenerationValidator`, `TypePropagator`, `SubsystemCodeGenerator`, `HeaderGenerator`), see [design/00-architecture.md](../design/00-architecture.md#7-code-generation-pipeline).

## 1. One Generated-C Path

`CodeGenerator` (`src/lib/codegen/CodeGenerator.ts`) generates standard C99 code from a flattened model. The same C code runs in all three modes:

- **Browser simulation:** `WasmCodeGenerator` (`src/lib/wasm/codegen/WasmCodeGenerator.ts`) adds an `EMSCRIPTEN_KEEPALIVE` wrapper (`<model>_wasm.c`), and Emscripten compiles it to WebAssembly in Docker.
- **Native Assert tests:** `npm run obliq:test` compiles with `-DOBLIQ_ASSERTS` using the host C compiler (`$CC`, else `cc`).
- **C library export:** Both **Export → Generate Code (C library)** in the editor and `npm run obliq:cgen` call `buildCProject()` (`src/lib/codegen/cProject.ts`).

The exported C project contains:

| File | Purpose |
|---|---|
| `<model>.h`, `<model>.c` | Top-level model types and functions |
| `<module>.h`, `<module>.c` | One pair for each segregated subsystem or shared module |
| `CMakeLists.txt` | Builds a static library and the smoke test executable |
| `smoke_main.c` | Minimal host driver (built by `CMakeLists.txt`, not part of the library) |
| `cgen-manifest.json` | Ports, generator version and commit, warnings, statistics and file list |
| `library.properties` | PlatformIO and Arduino library metadata |
| `README.md` | Build and call instructions |

## 2. Top-Level Generated C API

### 2.1 Model Struct (`<model>_t`)

`HeaderGenerator` (`src/lib/codegen/HeaderGenerator.ts`) generates typed sub-structs and combines them into `<model>_t`:

- `<model>_inputs_t inputs` — top-level Input Port blocks
- `<model>_outputs_t outputs` — top-level Output Port blocks
- `<model>_signals_t signals` — block output signals
- `<model>_states_t states` — continuous and discrete states (including embedded state copies for stateful segregated subsystems)
- `<model>_data_stores_t data_stores` — model-scoped data stores (when present)
- `<model>_enable_states_t enable_states` — enabled-subsystem flags (when present)
- `<SubName>_t <InstanceName>` — one embedded struct per segregated subsystem instance
- `double time`, `double dt`, `unsigned long long sample_tick`
- `int use_rk4` — integration flag (`1` for RK4, `0` for Euler)
- Data-collection fields (`<block>_samples`, `_sample_index`, `_max_samples`, `_num_samples`, `_last_sample_time`) when Signal Display or Signal Logger blocks exist
- `#ifdef OBLIQ_ASSERTS`: `int stop_requested` and assert result tables

Model parameters are emitted as `#define` macros (scalars) or `extern const` arrays in `<model>.h` with storage in `<model>.c`. Each parameter also gets a `PARAM_<name>` alias to avoid collisions with signal names.

### 2.2 Public Functions

| Function | Emitted | Purpose |
|---|---|---|
| `void <model>_init(<model>_t* model, double dt)` | Always | Zeroes the struct, sets `dt`, initializes states, data stores, segregated modules and sample buffers. |
| `void <model>_seed_from_inputs(<model>_t* model)` | Always | Runs algebra → enable states → integrator ICs → algebra after the host writes initial inputs. |
| `void <model>_reseed_integrator_ics(<model>_t* model)` | Always | Re-applies external `x(0)` initial conditions from current algebraic signals. |
| `void <model>_evaluate_algebraic(<model>_t* model)` | Always | Computes all algebraic blocks and outputs in topological order from current inputs and states. |
| `void <model>_step(<model>_t* model)` | Always | Advances the model by one time step `dt` (see section 3). |
| `void <model>_update_memory_states(<model>_t* model)` | Always | Latches deferred major-step states (`unit_delay`, memory) after integration. |
| `void <model>_derivatives(double t, const <model>_t* model, const <model>_states_t* current_states, <model>_states_t* state_derivatives)` | If stateful | Computes continuous state derivatives for RK4 or Euler integration. |
| `void <model>_evaluate_enable_states(<model>_t* model)` | If enabled subsystems exist | Updates subsystem enable flags before algebraic evaluation. |
| `void <model>_cleanup(<model>_t* model)` | If data-collection blocks exist | Frees sample buffers allocated in `_init`. |

When compiled with `-DOBLIQ_ASSERTS`, additional assert query functions are declared (`src/lib/codegen/AssertResults.ts`).

## 3. Two-Layer Execution and Integration

Generated C separates **algebraic evaluation** (outputs from inputs and states) from **state integration** (continuous state updates).

### 3.1 Step Sequence (`<model>_step`)

`IntegrationOrchestrator` (`src/lib/codegen/IntegrationOrchestrator.ts`) emits this sequence for each step:

1. Evaluate subsystem enable states (`<model>_evaluate_enable_states`), if present.
2. Evaluate algebraic blocks (`<model>_evaluate_algebraic`).
3. Store samples for Signal Display and Signal Logger blocks, and check Assert blocks (under `OBLIQ_ASSERTS`).
4. Integrate continuous states with RK4 (`StateIntegrator.ts`) or Euler, according to `globalSettings.integrationAlgorithm`.
5. Latch deferred discrete states (`<model>_update_memory_states`) for top-level and segregated memory/delay blocks.
6. Increment `sample_tick` and advance `time += dt`.

### 3.2 RK4 vs. Euler

| Aspect | Euler (`euler`) | RK4 (`rk4`, default) |
|---|---|---|
| Derivative evaluations per step | 1 | 4 (`k1`, `k2`, `k3`, `k4`) |
| Global error order | O(dt) | O(dt⁴) |
| Typical use | Small step sizes or strict CPU budgets | Dynamic systems, oscillators, 6-DOF flight models |

In RK4 mode, `<model>_step` saves a snapshot of the major-step model (`static <model>_t rk4_major`), re-evaluates algebraic blocks at intermediate stages `k2`, `k3` and `k4` using trial states, restores the major-step snapshot, and writes the combined RK4 state update plus post-integration limiting (`generatePostIntegrationLimiting`). This gives true fourth-order accuracy across multi-block feedback loops while leaving discrete states, random-noise draws (`sample_tick` / `drawn_tick`), and logged samples untouched during minor stages.

Memory and Unit Delay blocks update in `<model>_update_memory_states` **after** RK4 completes, so minor stages see the held major-step value.

When `globalSettings.debugMath` is `true` (or `--debug-math` is passed to `obliq:cgen`), `DebugMathRuntime` (`src/lib/codegen/DebugMathRuntime.ts`) emits safe divide/modulo wrappers and checks for non-finite state values on each RK4 stage, aborting with the offending block name.

## 4. Segregated Subsystems and Shared Modules

A subsystem's `codeGenStrategy` selects one of three strategies (`ModelFlattener.ts`):

- **`flatten` (default):** Subsystem blocks are flattened into the parent model with scoped names.
- **`segregated`:** The subsystem becomes its own C module (`<Name>.h` and `<Name>.c`). The parent embeds a `<Name>_t` instance and accesses outputs directly via `model-><Instance>.outputs.<Port>`.
- **`segregated_atomic`:** A segregated module forced for subsystem definitions that have subsystem references. All references share one C module (`sharedModule: true`) and receive per-instance parameters via `<Name>_params_t`.

### Segregated Module C ABI (`SubsystemCodeGenerator.ts`)

Each segregated module defines:

```c
typedef struct {
    /* Optional: <Name>_params_t params;  (for shared modules with parameters) */
    <Name>_inputs_t inputs;
    <Name>_outputs_t outputs;
    <Name>_signals_t signals;
    <Name>_states_t states;
    <Name>_data_stores_t data_stores;
    /* Optional: <Name>_enable_states_t enable_states; */
    double time;
    double dt;
    unsigned long long sample_tick;
    int enabled;
    /* Optional: int iteration_index;  (for For Iterator Subsystems) */
} <Name>_t;
```

Generated module functions:

| Function | Condition |
|---|---|
| `void <Name>_init(<Name>_t* model)` or `void <Name>_init(<Name>_t* model, const <Name>_params_t* params)` | Always (2-arg form for shared modules with parameters) |
| `void <Name>_compute_outputs(<Name>_t* model)` | Always |
| `void <Name>_compute_derivatives(const <Name>_t* model, const <Name>_states_t* current_states, <Name>_states_t* derivatives)` | If stateful |
| `void <Name>_reset_states(<Name>_t* model)` | If the subsystem has a reset port |
| `void <Name>_update_memory_states(<Name>_t* model)` | If the subsystem has memory/delay blocks |
| `void <Name>_evaluate_enable_states(<Name>_t* model)` | If the subsystem has nested enabled scopes |

For stateful segregated modules, the parent embeds a copy of `<Name>_states_t` inside `<model>_states_t` and synchronizes `model->states.<Instance>` ↔ `model-><Instance>.states` with `memcpy` around each integration stage.

## 5. Embedding the Exported C Library

### Standard Host Call Pattern

```c
#include "MyModel.h"

int main(void) {
    MyModel_t model;
    double dt = 0.005;

    MyModel_init(&model, dt);

    /* Write initial inputs before seeding */
    model.inputs.cmd = 1.0;
    MyModel_seed_from_inputs(&model);

    for (int i = 0; i < 1000; i++) {
        model.inputs.cmd = read_sensor();
        MyModel_step(&model);
        write_actuator(model.outputs.out);
    }

    /* Call MyModel_cleanup(&model) if the model has Signal Display or Signal Logger blocks */
    return 0;
}
```

### Building for Host or Embedded Targets

- **CMake (host):**
  ```bash
  npm run obliq:cgen -- my-model.json --out build/my-model
  cmake -S build/my-model -B build/my-model/build
  cmake --build build/my-model/build
  ```
- **PlatformIO / Arduino:** Copy the generated directory into `lib/<ModelName>/` (omit `smoke_main.c` if compiling all files in the directory).
- **Bare-metal cross-compiler (example, ARM Cortex-M4F):**
  ```bash
  arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard \
    -O2 -c MyModel.c -o MyModel.o
  ```

Note on memory allocation: Core simulation code uses no heap allocation during `_step`. Signal Display and Signal Logger blocks call `malloc` in `_init` and `free` in `_cleanup`; remove those sink blocks for strict zero-heap embedded builds.

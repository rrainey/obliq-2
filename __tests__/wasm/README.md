# WebAssembly (WASM) Tests and Docker Image

This folder holds the Emscripten Docker image definition and the Jest suites that test WebAssembly compilation, caching and execution.

## Prerequisites

- **Docker**: running on the host (Docker Desktop or Docker Engine).
- **Node.js 20+** and **npm**.
- **Optional (no Docker)**: a local Emscripten SDK (`emcc` in `PATH`) for `scripts/compile-hello.sh`.

## Build and Verify the Docker Image

Build the `obliq-emscripten:latest` image before you run simulations or Docker-based WASM tests:

```bash
npm run wasm:build-docker
docker run --rm obliq-emscripten:latest emcc --version
```

The Dockerfile (`docker/Dockerfile.emscripten`) uses `emscripten/emsdk:3.1.56` as its base image, adds Node.js 20, and sets `WORKDIR /workspace`.

Note: `emscripten-setup.test.ts` and `model-compilation.test.ts` build and run against the `obliq-emscripten:test` tag. The app's compile routes use `obliq-emscripten:latest`.

## Run the Tests

```bash
npm run test:wasm          # All suites under __tests__/wasm/
npm run test:wasm:setup    # Basic Emscripten Docker image and hello.c compile
npm run test:wasm:model    # Full model C codegen and WASM compile
npm run test:wasm:cache    # Cache key tests and FileCacheManager storage tests
```

Optional API integration tests require a running local server and environment variables (`TEST_WASM_INTEGRATION=true`, `TEST_WASM_MODEL_ID`, `TEST_WASM_MODEL_ID_MULTISHEET`).

## Directory Contents

| Path | Purpose |
|---|---|
| `docker/Dockerfile.emscripten` | Emscripten 3.1.56 + Node.js 20 image |
| `fixtures/hello.c`, `fixtures/hello.html` | Minimal C fixture and browser test page |
| `scripts/compile-hello-docker.{sh,bat,ps1}` | Compile `hello.c` in Docker (Linux/macOS/Windows) |
| `scripts/compile-hello.sh` | Compile `hello.c` with local `emcc` |
| `emscripten-setup.test.ts` | Docker build, `emcc`, and `hello.c` compile/run tests |
| `model-compilation.test.ts` | End-to-end `WasmCodeGenerator` compile and run tests |
| `assert-wasm.test.ts` | Assert block WASM exports and stop-on-fail tests |
| `collector-element-size.test.ts` | Sample collector vector element size tests |
| `WasmErrorParser.test.ts` | Emscripten error categorization tests |
| `cache/` | Cache key generation and validation tests |
| `codegen/` | `WasmCodeGenerator` unit tests |
| `simulation/` | `WasmSimulationEngine`, memory, scope data, multi-sheet and factory tests |
| `api/`, `integration/`, `validation/` | Route and end-to-end WASM validation tests |

## Manual Browser Check (`hello.c`)

1. Compile `hello.c`:
   ```bash
   # Linux / macOS
   __tests__/wasm/scripts/compile-hello-docker.sh
   # Windows
   __tests__\wasm\scripts\compile-hello-docker.bat
   ```
2. Serve the fixtures folder:
   ```bash
   cd __tests__/wasm/fixtures
   python3 -m http.server 8000
   ```
3. Open `http://localhost:8000/hello.html`.

## Emscripten Flags Used by the Compile Routes

The compile routes (`src/app/api/compile-wasm/route.ts` and `compile-wasm-stream/route.ts`) run `emcc` with:

- `-s WASM=1`
- `-s EXPORTED_FUNCTIONS=[...]` (from `src/lib/wasm/wasmExports.ts`)
- `-s EXPORTED_RUNTIME_METHODS=["ccall","cwrap","UTF8ToString"]`
- `-s MODULARIZE=1 -s EXPORT_NAME=createModule`
- `-s ALLOW_MEMORY_GROWTH=1 -s INITIAL_MEMORY=16MB`
- `-O0`..`-O3`, optional `-msimd128`, and `-lm`

## Troubleshooting

- **Cannot connect to Docker daemon**: Start Docker and run the command again.
- **Image not found (`obliq-emscripten:latest`)**: Run `npm run wasm:build-docker`.
- **Docker timeout in tests**: Check that Docker has enough CPU and memory.
- **No space left on device**: Run `docker system prune` to remove old build artifacts.

## Related Documents

- [design/00-architecture.md](../../design/00-architecture.md) (section 6.3, simulation flow)
- [docs/wasm-compilation-api.md](../../docs/wasm-compilation-api.md) (compile HTTP routes)
- [src/lib/wasm/cache/README.md](../../src/lib/wasm/cache/README.md) (local disk and SQLite cache)

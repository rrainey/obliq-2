/**
 * Hermetic in-memory Emscripten module factory for testing WasmSimulationEngine
 * via loadCompiledModule() without needing Docker or a running dev server.
 */

export interface MockWasmFixtureOptions {
  modelName?: string
  inputs?: string[]
  outputs?: string[]
  /** Optional circular buffer collectors exposed through _wasm_get_collector_* */
  collectors?: Array<{
    name: string
    elementSize?: number
    maxSamples: number
    /** Samples written in chronological order (may exceed maxSamples to simulate wrap) */
    samples: number[][]
  }>
  heapBytes?: number
}

export function buildMockCompiledBundle(options: MockWasmFixtureOptions = {}) {
  const {
    modelName = 'MockModel',
    inputs = ['u0', 'u1'],
    outputs = ['y0', 'logger_Temperature', 'logger_Pressure', 'display_Speed'],
    collectors = [],
    heapBytes = 256 * 1024
  } = options

  const inputMap: Array<[string, number]> = inputs.map((name, i) => [name, i])
  const outputMap: Array<[string, number]> = outputs.map((name, i) => [name, i])

  const serializedCollectors = JSON.stringify(collectors)

  const jsCode = `
function createModule() {
  const buffer = new ArrayBuffer(${heapBytes});
  const HEAPU8 = new Uint8Array(buffer);
  const HEAPF32 = new Float32Array(buffer);
  const HEAPF64 = new Float64Array(buffer);

  // Reserve low bytes for collector names & circular buffers, bump-allocate from offset 65536
  let nextPtr = 65536;
  const allocated = new Set();

  let simTime = 0;
  let simDt = 0.01;
  const inputVals = new Float64Array(${Math.max(1, inputs.length)});
  const outputVals = new Float64Array(${Math.max(1, outputs.length)});

  // Lay out collector strings and sample ring buffers in the first 64 KB
  const collectorSpecs = ${serializedCollectors};
  let staticOffset = 16;
  const collectorMeta = collectorSpecs.map(spec => {
    const elemSize = spec.elementSize || 1;
    const namePtr = staticOffset;
    for (let i = 0; i < spec.name.length; i++) {
      HEAPU8[staticOffset++] = spec.name.charCodeAt(i);
    }
    HEAPU8[staticOffset++] = 0;
    // Align to 8 bytes for Float64Array
    staticOffset = (staticOffset + 7) & ~7;

    const samplesPtr = staticOffset;
    const totalFloats = spec.maxSamples * elemSize;
    staticOffset += totalFloats * 8;

    let writeIndex = 0;
    let count = 0;
    for (const sample of spec.samples) {
      for (let k = 0; k < elemSize; k++) {
        HEAPF64[samplesPtr / 8 + writeIndex * elemSize + k] = sample[k] ?? 0;
      }
      writeIndex = (writeIndex + 1) % spec.maxSamples;
      if (count < spec.maxSamples) count++;
    }

    return {
      namePtr,
      samplesPtr,
      elementSize: elemSize,
      maxSamples: spec.maxSamples,
      count,
      writeIndex
    };
  });

  const mod = {
    HEAPU8,
    HEAPF32,
    HEAPF64,
    UTF8ToString(ptr) {
      let s = '';
      for (let i = ptr; i < HEAPU8.length && HEAPU8[i] !== 0; i++) {
        s += String.fromCharCode(HEAPU8[i]);
      }
      return s;
    },
    _malloc(size) {
      const aligned = (size + 7) & ~7;
      if (nextPtr + aligned > buffer.byteLength) return 0;
      const ptr = nextPtr;
      nextPtr += aligned;
      allocated.add(ptr);
      return ptr;
    },
    _free(ptr) {
      allocated.delete(ptr);
    },
    _wasm_init(dt) {
      simTime = 0;
      simDt = dt;
      inputVals.fill(0);
      outputVals.fill(0);
    },
    _wasm_step(dt) {
      simTime += dt;
      // Deterministic outputs: y0 = 2*u0 + u1 + simTime, loggers/displays scale with index
      const base = 2 * (inputVals[0] || 0) + (inputVals[1] || 0) + simTime;
      for (let i = 0; i < outputVals.length; i++) {
        outputVals[i] = base + i * 10;
      }
    },
    _wasm_get_time() {
      return simTime;
    },
    _wasm_set_input(index, value) {
      if (index >= 0 && index < inputVals.length) {
        inputVals[index] = value;
      }
    },
    _wasm_get_output(index) {
      return index >= 0 && index < outputVals.length ? outputVals[index] : 0;
    },
    _wasm_get_collector_count() {
      return collectorMeta.length;
    },
    _wasm_get_collector_name(i) {
      return collectorMeta[i].namePtr;
    },
    _wasm_get_sample_count(i) {
      return collectorMeta[i].count;
    },
    _wasm_get_samples(i) {
      return collectorMeta[i].samplesPtr;
    },
    _wasm_get_element_size(i) {
      return collectorMeta[i].elementSize;
    },
    _wasm_get_max_samples(i) {
      return collectorMeta[i].maxSamples;
    },
    _wasm_get_sample_write_index(i) {
      return collectorMeta[i].writeIndex;
    }
  };
  return Promise.resolve(mod);
}
`

  const wasmBytes = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
  const wasmDataBase64 = Buffer.from(wasmBytes).toString('base64')
  const jsDataBase64 = Buffer.from(jsCode, 'utf8').toString('base64')

  const metadata = {
    modelName,
    version: 1,
    cacheKey: 'mock-cache-key',
    cacheHit: false,
    compilationTime: 10,
    wasmSize: wasmBytes.length,
    jsSize: jsCode.length,
    optimizationLevel: 'O2',
    blockCount: 4,
    inputMap,
    outputMap
  }

  return { wasmDataBase64, jsDataBase64, metadata }
}

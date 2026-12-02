/**
 * Tests for WasmSimulationEngine Memory Management
 *
 * Covers:
 * - Memory allocation/deallocation (malloc/free)
 * - Buffer copying (Float32Array, Float64Array, Uint8Array JS <-> WASM)
 * - Memory usage tracking and peak accounting
 * - Leak detection and emergency freeAll/destroy cleanup
 * - Memory limit enforcement
 */

import { WasmSimulationEngine } from '@/lib/simulation/WasmSimulationEngine'
import { buildMockCompiledBundle } from '../fixtures/mock-wasm-module'

async function createLoadedEngine(options: {
  enableLeakDetection?: boolean
  memoryLimit?: number
} = {}): Promise<WasmSimulationEngine> {
  const engine = new WasmSimulationEngine('test-model-id', options)
  const bundle = buildMockCompiledBundle()
  await engine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
  await engine.initialize(0.01)
  return engine
}

describe('WasmSimulationEngine Memory Management', () => {
  describe('Uninitialized Guards', () => {
    it('should throw error when allocating before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(() => engine.malloc(100)).toThrow('not initialized')
    })

    it('should throw error when freeing before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(() => engine.free(12345)).toThrow('not initialized')
    })

    it('should throw error when writing buffers before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(() => engine.writeFloat32Array(new Float32Array([1, 2, 3]))).toThrow('not initialized')
    })

    it('should throw error when reading buffers before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(() => engine.readFloat32Array(0, 10)).toThrow('not initialized')
    })

    it('should return zero immutable stats for uninitialized engine', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      const stats = engine.getMemoryStats()

      expect(stats).toEqual({
        activeAllocations: 0,
        totalAllocated: 0,
        peakMemory: 0,
        totalAllocationsCount: 0,
        totalDeallocationsCount: 0,
        potentialLeaks: 0
      })

      ;(stats as any).activeAllocations = 999
      expect(engine.getMemoryStats().activeAllocations).toBe(0)
    })

    it('should warn when leak detection is disabled', () => {
      const engine = new WasmSimulationEngine('test-model-id', {
        enableLeakDetection: false
      })
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation()

      expect(engine.checkForLeaks()).toBe(0)
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Leak detection disabled'))
      consoleSpy.mockRestore()
    })
  })

  describe('malloc/free & Tracking', () => {
    let engine: WasmSimulationEngine

    beforeEach(async () => {
      engine = await createLoadedEngine({
        enableLeakDetection: true,
        memoryLimit: 10 * 1024 * 1024
      })
    })

    afterEach(() => {
      engine.destroy()
    })

    it('should allocate and free memory', () => {
      const ptr = engine.malloc(1024)
      expect(ptr).toBeGreaterThan(0)

      const stats1 = engine.getMemoryStats()
      expect(stats1.activeAllocations).toBe(1)
      expect(stats1.totalAllocated).toBe(1024)
      expect(stats1.totalAllocationsCount).toBe(1)

      engine.free(ptr)

      const stats2 = engine.getMemoryStats()
      expect(stats2.activeAllocations).toBe(0)
      expect(stats2.totalAllocated).toBe(0)
      expect(stats2.totalDeallocationsCount).toBe(1)
    })

    it('should track multiple allocations and peak memory usage', () => {
      const ptr1 = engine.malloc(512)
      const ptr2 = engine.malloc(2048)
      const ptr3 = engine.malloc(128)

      const stats1 = engine.getMemoryStats()
      expect(stats1.activeAllocations).toBe(3)
      expect(stats1.totalAllocated).toBe(512 + 2048 + 128)
      expect(stats1.peakMemory).toBe(512 + 2048 + 128)

      engine.free(ptr2)

      const stats2 = engine.getMemoryStats()
      expect(stats2.activeAllocations).toBe(2)
      expect(stats2.totalAllocated).toBe(512 + 128)
      expect(stats2.peakMemory).toBe(512 + 2048 + 128)

      engine.free(ptr1)
      engine.free(ptr3)

      const stats3 = engine.getMemoryStats()
      expect(stats3.activeAllocations).toBe(0)
      expect(stats3.totalAllocated).toBe(0)
    })

    it('should enforce memory limit', async () => {
      const limited = await createLoadedEngine({ memoryLimit: 1000 })
      try {
        expect(() => limited.malloc(2000)).toThrow('Memory limit exceeded')
      } finally {
        limited.destroy()
      }
    })

    it('should warn when freeing null or untracked pointers', () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation()

      engine.free(0)
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Attempting to free null pointer'))

      engine.free(99999)
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Attempting to free untracked pointer'))

      consoleSpy.mockRestore()
    })
  })

  describe('TypedArray Buffer Operations', () => {
    let engine: WasmSimulationEngine

    beforeEach(async () => {
      engine = await createLoadedEngine({ enableLeakDetection: true })
    })

    afterEach(() => {
      engine.destroy()
    })

    it('should write and read Float32Array', () => {
      const data = new Float32Array([1.5, 2.5, 3.5, 4.5])
      const ptr = engine.writeFloat32Array(data)
      expect(ptr).toBeGreaterThan(0)

      const readData = engine.readFloat32Array(ptr, data.length)
      expect(Array.from(readData)).toEqual(Array.from(data))
      engine.free(ptr)
    })

    it('should write and read Float64Array', () => {
      const data = new Float64Array([1.123456789, 2.987654321, 3.555555555])
      const ptr = engine.writeFloat64Array(data)
      expect(ptr).toBeGreaterThan(0)

      const readData = engine.readFloat64Array(ptr, data.length)
      expect(Array.from(readData)).toEqual(Array.from(data))
      engine.free(ptr)
    })

    it('should write and read Uint8Array', () => {
      const data = new Uint8Array([0, 1, 2, 255, 128, 64])
      const ptr = engine.writeUint8Array(data)
      expect(ptr).toBeGreaterThan(0)

      const readData = engine.readUint8Array(ptr, data.length)
      expect(Array.from(readData)).toEqual(Array.from(data))
      engine.free(ptr)
    })
  })

  describe('Leak Detection, freeAll, and destroy', () => {
    it('should detect and log unreleased allocations', async () => {
      const engine = await createLoadedEngine({ enableLeakDetection: true })
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation()

      engine.malloc(512)
      engine.malloc(256)

      expect(engine.checkForLeaks(false)).toBe(2)
      expect(engine.getMemoryStats().potentialLeaks).toBe(2)

      engine.checkForLeaks(true)
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Detected 2 potential memory leak'))

      engine.destroy()
      expect(engine.getMemoryStats().activeAllocations).toBe(0)
      expect(engine.getMemoryStats().totalAllocated).toBe(0)
      expect(engine.getMemoryStats().peakMemory).toBe(0)

      consoleSpy.mockRestore()
    })

    it('should free all tracked allocations with freeAll()', async () => {
      const engine = await createLoadedEngine({ enableLeakDetection: true })
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation()

      engine.malloc(512)
      engine.malloc(256)
      engine.malloc(128)
      expect(engine.getMemoryStats().activeAllocations).toBe(3)

      engine.freeAll()
      expect(engine.getMemoryStats().activeAllocations).toBe(0)
      expect(engine.getMemoryStats().totalAllocated).toBe(0)
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Freeing 3 tracked allocation'))

      consoleSpy.mockClear()
      engine.freeAll()
      expect(consoleSpy).not.toHaveBeenCalled()

      consoleSpy.mockRestore()
      engine.destroy()
    })

    it('should complete 200 simulation lifecycles without leaks', async () => {
      let totalLeaks = 0
      const bundle = buildMockCompiledBundle()

      for (let i = 0; i < 200; i++) {
        const testEngine = new WasmSimulationEngine('test-model-id', { enableLeakDetection: true })
        await testEngine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
        await testEngine.initialize(0.01)

        for (let j = 0; j < 5; j++) {
          testEngine.step()
        }

        totalLeaks += testEngine.checkForLeaks(false)
        testEngine.destroy()
      }

      expect(totalLeaks).toBe(0)
    })
  })
})

/**
 * Tests for WasmSimulationEngine
 *
 * Covers constructor/guard behavior, API compilation error handling, and full
 * lifecycle execution (step, run, stop, reset, inputs/outputs, destroy) using
 * an in-memory compiled module fixture via loadCompiledModule().
 */

import { WasmSimulationEngine } from '@/lib/simulation/WasmSimulationEngine'
import { buildMockCompiledBundle } from '../fixtures/mock-wasm-module'

describe('WasmSimulationEngine', () => {
  describe('Constructor & Pre-Initialization Guards', () => {
    it('should create instance with initial uninitialized state', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(engine).toBeInstanceOf(WasmSimulationEngine)
      expect(engine.getMetadata()).toBeNull()

      const state = engine.getState()
      expect(state).toMatchObject({
        time: 0,
        timeStep: 0.01,
        isInitialized: false,
        isRunning: false,
        inputs: {},
        outputs: {}
      })
    })

    it('should throw error when calling simulation methods before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')

      expect(() => engine.setInputs({ a: 1.0 })).toThrow('not initialized')
      expect(() => engine.step()).toThrow('not initialized')
      expect(() => engine.getOutputs()).toThrow('not initialized')
    })

    it('should allow destroy before initialization', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(() => engine.destroy()).not.toThrow()
      expect(engine.getState().isInitialized).toBe(false)
      expect(engine.getMetadata()).toBeNull()
    })
  })

  describe('Initialization API Flow', () => {
    const originalFetch = global.fetch
    let mockFetch: jest.Mock

    beforeEach(() => {
      mockFetch = jest.fn()
      global.fetch = mockFetch as unknown as typeof fetch
    })

    afterEach(() => {
      global.fetch = originalFetch
    })

    it('should throw error if already initialized', async () => {
      const engine = new WasmSimulationEngine('test-model-id')
      const bundle = buildMockCompiledBundle()
      await engine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
      await engine.initialize(0.01)

      await expect(engine.initialize(0.01)).rejects.toThrow('already initialized')
      engine.destroy()
    })

    it('should throw error if compilation API returns non-OK response', async () => {
      const engine = new WasmSimulationEngine('test-model-id')

      mockFetch.mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: 'Model not found' })
      } as Response)

      await expect(engine.initialize(0.01)).rejects.toThrow('Failed to compile WASM')
    })

    it('should call /api/compile-wasm with modelId and optimizationLevel', async () => {
      const engine = new WasmSimulationEngine('test-model-id')
      const bundle = buildMockCompiledBundle()

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          wasmData: bundle.wasmDataBase64,
          jsData: bundle.jsDataBase64,
          metadata: bundle.metadata
        })
      } as Response)

      await engine.initialize(0.01, { optimizationLevel: 'O0' })

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/compile-wasm',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            modelId: 'test-model-id',
            optimizationLevel: 'O0'
          })
        })
      )
      expect(engine.getState().isInitialized).toBe(true)
      engine.destroy()
    })
  })

  describe('Full Simulation Lifecycle (Hermetic Module)', () => {
    let engine: WasmSimulationEngine

    beforeEach(async () => {
      engine = new WasmSimulationEngine('test-model-id')
      const bundle = buildMockCompiledBundle({
        modelName: 'TestGainModel',
        inputs: ['u0', 'u1'],
        outputs: ['y0', 'logger_Out']
      })
      await engine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
      await engine.initialize(0.01)
    })

    afterEach(() => {
      engine.destroy()
    })

    it('should advance time and update outputs on step()', () => {
      engine.setInput('u0', 3.0)
      engine.step()

      expect(engine.getTime()).toBeCloseTo(0.01, 10)
      expect(engine.getOutput('y0')).toBeCloseTo(2 * 3.0 + 0.01, 10)
    })

    it('should set multiple inputs at once and reflect them in state and outputs', () => {
      engine.setInputs({ u0: 1.5, u1: 4.0 })
      const state = engine.getState()
      expect(state.inputs.u0).toBe(1.5)
      expect(state.inputs.u1).toBe(4.0)

      engine.step()
      expect(engine.getOutput('y0')).toBeCloseTo(2 * 1.5 + 4.0 + 0.01, 10)
    })

    it('should warn on unknown input', () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation()

      engine.setInput('nonexistent_input', 1.0)

      expect(consoleSpy).toHaveBeenCalledWith(
        '[WasmSimulationEngine] Unknown input: nonexistent_input'
      )
      consoleSpy.mockRestore()
    })

    it('should throw on unknown output', () => {
      expect(() => engine.getOutput('nonexistent_output')).toThrow('Unknown output')
    })

    it('should run simulation for specified duration', async () => {
      let stepCount = 0
      const finalTime = await engine.run(0.2, () => {
        stepCount++
      })

      expect(stepCount).toBe(20)
      expect(finalTime).toBeCloseTo(0.2, 6)
    })

    it('should stop early when stop() is called during run()', async () => {
      let stepCount = 0
      const finalTime = await engine.run(10.0, () => {
        stepCount++
        if (stepCount === 5) {
          engine.stop()
        }
      })

      expect(stepCount).toBe(5)
      expect(finalTime).toBeCloseTo(0.05, 6)
    })

    it('should reset time to zero and continue stepping cleanly', async () => {
      engine.step()
      engine.step()
      engine.step()
      expect(engine.getTime()).toBeCloseTo(0.03, 10)

      await engine.reset()
      expect(engine.getTime()).toBe(0)

      engine.step()
      expect(engine.getTime()).toBeCloseTo(0.01, 10)
    })

    it('should clear initialized state and metadata on destroy()', () => {
      engine.destroy()
      expect(engine.getState().isInitialized).toBe(false)
      expect(engine.getMetadata()).toBeNull()
    })
  })
})

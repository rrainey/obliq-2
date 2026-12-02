/**
 * Tests for SimulationEngineFactory
 *
 * Tests the factory pattern for creating WASM simulation engines.
 * As of Phase 6, WASM is the only supported simulation engine.
 */

import {
  createSimulationEngine,
  getWasmPreference,
  setWasmPreference,
  isWasmAvailable,
  getEngineType,
  CreateEngineOptions
} from '@/lib/simulation/SimulationEngineFactory'
import { WasmSimulationEngine } from '@/lib/simulation/WasmSimulationEngine'

describe('SimulationEngineFactory', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('Preference Management (Deprecated)', () => {
    it('should always return true for getWasmPreference', () => {
      expect(getWasmPreference()).toBe(true)
    })

    it('setWasmPreference should be a no-op', () => {
      const consoleSpy = jest.spyOn(console, 'log').mockImplementation()
      setWasmPreference(false)
      expect(consoleSpy).toHaveBeenCalledWith(
        '[SimulationEngineFactory] WASM is now the only simulation engine'
      )

      expect(getWasmPreference()).toBe(true)
    })
  })

  describe('WASM Availability', () => {
    it('should detect WebAssembly support', () => {
      expect(isWasmAvailable()).toBe(true)
    })

    // The server-side case lives in SimulationEngineFactory.server.test.ts: jsdom's
    // window can't be deleted (non-configurable since Jest 30), so it runs under node.
  })

  describe('Engine Type Detection', () => {
    it('should always return wasm for getEngineType', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(getEngineType(engine)).toBe('wasm')
    })
  })

  describe('Factory - WASM Engine Creation', () => {
    it('should create WASM engine with modelId', async () => {
      const options: CreateEngineOptions = {
        modelId: 'test-model-id',
        config: { timeStep: 0.01, duration: 1.0 }
      }

      const initSpy = jest
        .spyOn(WasmSimulationEngine.prototype, 'initialize')
        .mockResolvedValue(undefined)

      const engine = await createSimulationEngine(options)
      expect(engine).toBeInstanceOf(WasmSimulationEngine)
      expect(getEngineType(engine)).toBe('wasm')
      expect(initSpy).toHaveBeenCalledWith(0.01, {
        optimizationLevel: undefined
      })
    })

    it('should pass WASM options to engine', async () => {
      const options: CreateEngineOptions = {
        modelId: 'test-model-id',
        config: { timeStep: 0.02, duration: 1.0 },
        wasmOptions: {
          enableLeakDetection: true,
          memoryLimit: 1024 * 1024,
          optimizationLevel: 'O2'
        }
      }

      const initSpy = jest
        .spyOn(WasmSimulationEngine.prototype, 'initialize')
        .mockResolvedValue(undefined)

      const engine = await createSimulationEngine(options)
      expect(engine).toBeInstanceOf(WasmSimulationEngine)
      expect(initSpy).toHaveBeenCalledWith(0.02, {
        optimizationLevel: 'O2'
      })
    })

    it('should use default timeStep when not provided', async () => {
      const options: CreateEngineOptions = {
        modelId: 'test-model-id'
      }

      const initSpy = jest
        .spyOn(WasmSimulationEngine.prototype, 'initialize')
        .mockResolvedValue(undefined)

      await createSimulationEngine(options)
      expect(initSpy).toHaveBeenCalledWith(0.01, {
        optimizationLevel: undefined
      })
    })
  })
})

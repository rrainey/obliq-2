/**
 * Tests for WasmSimulationEngine Scope & Logger Data Retrieval
 *
 * Covers:
 * - Logger and display discovery (logger_ and display_ prefixes)
 * - Point-in-time logger value retrieval (full and short names)
 * - Data collection during run() callbacks
 * - Internal circular-buffer getSampleData() (unwrapped, wrapped, and vector signals)
 */

import { WasmSimulationEngine } from '@/lib/simulation/WasmSimulationEngine'
import { buildMockCompiledBundle } from '../fixtures/mock-wasm-module'

describe('WasmSimulationEngine Scope Data', () => {
  describe('Uninitialized Behavior', () => {
    it('should return empty array when no metadata', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(engine.getLoggerNames()).toEqual([])
    })

    it('should return empty object for logger values when not initialized', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(engine.getLoggerValues()).toEqual({})
    })

    it('should return empty Map for getSampleData when not initialized', () => {
      const engine = new WasmSimulationEngine('test-model-id')
      expect(engine.getSampleData().size).toBe(0)
    })
  })

  describe('Logger & Display Outputs (Hermetic Module)', () => {
    let engine: WasmSimulationEngine

    beforeEach(async () => {
      engine = new WasmSimulationEngine('test-model-id')
      const bundle = buildMockCompiledBundle({
        inputs: ['u0'],
        outputs: ['y0', 'logger_Temperature', 'logger_Pressure', 'display_Speed']
      })
      await engine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
      await engine.initialize(0.01)
    })

    afterEach(() => {
      engine.destroy()
    })

    it('should detect both logger_ and display_ outputs while excluding regular outputs', () => {
      const names = engine.getLoggerNames()
      expect(names).toEqual(['logger_Temperature', 'logger_Pressure', 'display_Speed'])
    })

    it('should retrieve logger values by full name and short name', () => {
      engine.setInput('u0', 2.0)
      engine.step()

      const fullVal = engine.getLoggerValue('logger_Temperature')
      const shortVal = engine.getLoggerValue('Temperature')
      expect(typeof fullVal).toBe('number')
      expect(shortVal).toBe(fullVal)

      const displayVal = engine.getLoggerValue('display_Speed')
      expect(typeof displayVal).toBe('number')
    })

    it('should strip logger_ and display_ prefixes in getLoggerValues()', () => {
      engine.setInput('u0', 1.5)
      engine.step()

      const values = engine.getLoggerValues()
      expect(Object.keys(values).sort()).toEqual(['Pressure', 'Speed', 'Temperature'])
      expect(values.Temperature).toBe(engine.getLoggerValue('logger_Temperature'))
      expect(values.Pressure).toBe(engine.getLoggerValue('logger_Pressure'))
      expect(values.Speed).toBe(engine.getLoggerValue('display_Speed'))
    })

    it('should collect logger values across steps in run() callback', async () => {
      const collected: number[] = []
      engine.setInput('u0', 1.0)

      await engine.run(0.05, () => {
        collected.push(engine.getLoggerValue('Temperature') as number)
      })

      expect(collected).toHaveLength(5)
      expect(collected[4]).toBeGreaterThan(collected[0])
    })

    it('should throw error for unknown logger name', () => {
      expect(() => engine.getLoggerValue('NonExistentLogger')).toThrow('Unknown output')
    })
  })

  describe('Internal Circular Buffer getSampleData()', () => {
    it('should read unwrapped scalar, wrapped scalar, and wrapped vector buffers in chronological order', async () => {
      const engine = new WasmSimulationEngine('test-model-id')
      const bundle = buildMockCompiledBundle({
        collectors: [
          {
            name: 'logger_Unwrapped',
            elementSize: 1,
            maxSamples: 5,
            samples: [[10], [20], [30]]
          },
          {
            name: 'display_WrappedScalar',
            elementSize: 1,
            maxSamples: 3,
            // 5 writes into a 3-slot ring -> chronological last 3 are [3, 4, 5]
            samples: [[1], [2], [3], [4], [5]]
          },
          {
            name: 'logger_WrappedVec',
            elementSize: 2,
            maxSamples: 2,
            // 3 writes into a 2-slot ring -> chronological last 2 are [[20, 21], [30, 31]]
            samples: [[10, 11], [20, 21], [30, 31]]
          }
        ]
      })

      await engine.loadCompiledModule(bundle.wasmDataBase64, bundle.jsDataBase64, bundle.metadata)
      await engine.initialize(0.01)

      const data = engine.getSampleData()
      expect(data.get('Unwrapped')).toEqual([10, 20, 30])
      expect(data.get('WrappedScalar')).toEqual([3, 4, 5])
      expect(data.get('WrappedVec')).toEqual([[20, 21], [30, 31]])

      engine.destroy()
    })
  })
})

/**
 * WASM Result Conversion & Data Collector Tests
 *
 * Tests WasmDataCollector and both convertWasmToUIFormat overloads:
 * - Internal circular-buffer Map API (primary)
 * - Legacy external collection API
 */

import { convertWasmToUIFormat, WasmDataCollector } from '@/lib/simulation/WasmResultConverter'
import type { Sheet } from '@/components/SheetTabs'
import type { SignalValue } from '@/lib/modelSchema'

describe('WASM Result Conversion & Data Collection', () => {
  it('should collect logger data over time with WasmDataCollector', () => {
    const collector = new WasmDataCollector()

    for (let i = 0; i < 5; i++) {
      const time = i * 0.01
      collector.collect(time, {
        Temperature: 20 + i,
        Pressure: 100 + i * 0.5
      })
    }

    const history = collector.getHistory()
    const timePoints = collector.getTimePoints()

    expect(timePoints).toEqual([0, 0.01, 0.02, 0.03, 0.04])
    expect(history.get('Temperature')).toEqual([20, 21, 22, 23, 24])
    expect(history.get('Pressure')).toEqual([100, 100.5, 101, 101.5, 102])
  })

  it('should convert internal Map sample data to UI format (primary overload)', () => {
    const sheets: Sheet[] = [
      {
        id: 'sheet-1',
        name: 'Main',
        blocks: [
          {
            id: 'block-1',
            name: 'Constant',
            type: 'source',
            position: { x: 100, y: 100 },
            parameters: { signalType: 'constant', value: 5.0 }
          },
          {
            id: 'display-1',
            name: 'SignalDisplay',
            type: 'signal_display',
            position: { x: 200, y: 100 },
            parameters: { maxSamples: 1000 }
          },
          {
            id: 'logger-1',
            name: 'TempLogger',
            type: 'signal_logger',
            position: { x: 200, y: 200 },
            parameters: {}
          }
        ],
        connections: [
          {
            id: 'conn-1',
            sourceBlockId: 'block-1',
            targetBlockId: 'display-1',
            sourcePortIndex: 0,
            targetPortIndex: 0
          },
          {
            id: 'conn-2',
            sourceBlockId: 'block-1',
            targetBlockId: 'logger-1',
            sourcePortIndex: 0,
            targetPortIndex: 0
          }
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const sampleData = new Map<string, SignalValue[]>([
      ['SignalDisplay', [1.0, 2.0, 3.0, 4.0]],
      ['TempLogger', [5.0, 5.0, 5.0, 5.0]]
    ])

    const results = convertWasmToUIFormat(sampleData, sheets, 0.01, 0.04)

    expect(results.has('sheet-1')).toBe(true)
    const sheetResults = results.get('sheet-1')!
    expect(sheetResults.timePoints).toHaveLength(4)
    expect(sheetResults.timePoints[0]).toBeCloseTo(0.0, 10)
    expect(sheetResults.timePoints[3]).toBeCloseTo(0.03, 10)
    expect(sheetResults.finalTime).toBe(0.04)
    expect(sheetResults.signalData.get('display-1')).toEqual([1.0, 2.0, 3.0, 4.0])
    expect(sheetResults.signalData.get('logger-1')).toEqual([5.0, 5.0, 5.0, 5.0])
  })

  it('should compute trailing window timePoints when circular buffer has wrapped', () => {
    const sheets: Sheet[] = [
      {
        id: 'sheet-1',
        name: 'Main',
        blocks: [
          {
            id: 'display-1',
            name: 'Ring',
            type: 'signal_display',
            position: { x: 100, y: 100 },
            parameters: { maxSamples: 3 }
          }
        ],
        connections: [],
        extents: { width: 1000, height: 800 }
      }
    ]

    // Duration 0.10s at dt=0.01s, but only the last 3 samples fit in the ring buffer
    const sampleData = new Map<string, SignalValue[]>([['Ring', [7, 8, 9]]])
    const results = convertWasmToUIFormat(sampleData, sheets, 0.01, 0.1)

    const sheetResults = results.get('sheet-1')!
    expect(sheetResults.timePoints).toHaveLength(3)
    expect(sheetResults.timePoints[0]).toBeCloseTo(0.07, 10)
    expect(sheetResults.timePoints[1]).toBeCloseTo(0.08, 10)
    expect(sheetResults.timePoints[2]).toBeCloseTo(0.09, 10)
    expect(sheetResults.signalData.get('display-1')).toEqual([7, 8, 9])
  })

  it('should convert legacy WASM results to UI format', () => {
    const sheets: Sheet[] = [
      {
        id: 'sheet-1',
        name: 'Main',
        blocks: [
          {
            id: 'block-1',
            name: 'Constant',
            type: 'source',
            position: { x: 100, y: 100 },
            parameters: { signalType: 'constant', value: 5.0 }
          },
          {
            id: 'logger-1',
            name: 'TempLogger',
            type: 'signal_logger',
            position: { x: 200, y: 100 },
            parameters: {}
          }
        ],
        connections: [
          {
            id: 'conn-1',
            sourceBlockId: 'block-1',
            targetBlockId: 'logger-1',
            sourcePortIndex: 0,
            targetPortIndex: 0
          }
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const loggerNames = ['logger_TempLogger']
    const loggerValues = { TempLogger: 5.0 }
    const history = new Map<string, number[]>([['TempLogger', [5.0, 5.0, 5.0, 5.0, 5.0]]])
    const timePoints = [0, 0.01, 0.02, 0.03, 0.04]

    const results = convertWasmToUIFormat(
      loggerNames,
      loggerValues,
      sheets,
      0.01,
      0.04,
      timePoints,
      history
    )

    expect(results.has('sheet-1')).toBe(true)
    const sheetResults = results.get('sheet-1')!
    expect(sheetResults.timePoints).toEqual(timePoints)
    expect(sheetResults.finalTime).toBe(0.04)
    expect(sheetResults.signalData.get('logger-1')).toEqual([5.0, 5.0, 5.0, 5.0, 5.0])
  })

  it('should handle multiple sheets with loggers', () => {
    const sheets: Sheet[] = [
      {
        id: 'sheet-1',
        name: 'Main',
        blocks: [
          {
            id: 'logger-1',
            name: 'Logger1',
            type: 'signal_logger',
            position: { x: 100, y: 100 },
            parameters: {}
          }
        ],
        connections: [],
        extents: { width: 1000, height: 800 }
      },
      {
        id: 'sheet-2',
        name: 'Subsystem',
        blocks: [
          {
            id: 'logger-2',
            name: 'Logger2',
            type: 'signal_logger',
            position: { x: 100, y: 100 },
            parameters: {}
          }
        ],
        connections: [],
        extents: { width: 1000, height: 800 }
      }
    ]

    const loggerNames = ['logger_Logger1', 'logger_Logger2']
    const loggerValues = { Logger1: 1.0, Logger2: 2.0 }
    const history = new Map<string, number[]>([
      ['Logger1', [1.0, 1.0]],
      ['Logger2', [2.0, 2.0]]
    ])
    const timePoints = [0, 0.01]

    const results = convertWasmToUIFormat(
      loggerNames,
      loggerValues,
      sheets,
      0.01,
      0.01,
      timePoints,
      history
    )

    expect(results.has('sheet-1')).toBe(true)
    expect(results.has('sheet-2')).toBe(true)
    expect(results.get('sheet-1')!.signalData.get('logger-1')).toEqual([1.0, 1.0])
    expect(results.get('sheet-2')!.signalData.get('logger-2')).toEqual([2.0, 2.0])
  })
})

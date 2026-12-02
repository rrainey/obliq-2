/**
 * Native C numeric tests for `lookup_1d`, `lookup_2d`, and `units_conversion`.
 *
 * Verified against analytical interpolation, clamp/extrapolation, and linear/affine unit conversions.
 */

import { Sheet } from '@/lib/simulationTypes'
import { BlockData } from '@/components/BlockNode'
import { WireData } from '@/components/Wire'
import { cleanupNativeDir, compileAndRunNative } from '../support/nativeCgen'

jest.setTimeout(120000)

const b = (id: string, type: string, name: string, parameters: Record<string, unknown> = {}): BlockData => ({
  id,
  type,
  name,
  position: { x: 0, y: 0 },
  parameters
})

const w = (
  id: string,
  sourceBlockId: string,
  targetBlockId: string,
  sourcePortIndex = 0,
  targetPortIndex = 0
): WireData => ({
  id,
  sourceBlockId,
  sourcePortIndex,
  targetBlockId,
  targetPortIndex
})

describe('Lookup1D, Lookup2D, and UnitsConversion (native C)', () => {
  const tempDirs: string[] = []

  afterAll(() => {
    for (const dir of tempDirs) {
      cleanupNativeDir(dir)
    }
  })

  it('evaluates lookup_1d breakpoints, interior interpolation, clamping, and linear extrapolation', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
          b('lutClamp', 'lookup_1d', 'LutClamp', {
            inputValues: [0, 2, 6],
            outputValues: [10, 20, 40],
            extrapolation: 'clamp'
          }),
          b('lutExtrap', 'lookup_1d', 'LutExtrap', {
            inputValues: [0, 2, 6],
            outputValues: [10, 20, 40],
            extrapolation: 'extrapolate'
          })
        ],
        connections: [
          w('w1', 'u', 'lutClamp'),
          w('w2', 'u', 'lutExtrap')
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const samples = [-2, 0, 1, 2, 4, 6, 8]
    const smokeLines = samples
      .map(
        x => `
  model.inputs.u = ${x};
  lut1d_test_step(&model);
  printf("%.12g,%.12g\\n", model.signals.LutClamp, model.signals.LutExtrap);`
      )
      .join('\n')

    const res = compileAndRunNative({
      modelName: 'lut1d_test',
      sheets,
      smokeMainBody: `${smokeLines}\n  return 0;`
    })
    tempDirs.push(res.outDir)

    const rows = res.stdout.trim().split('\n').map(l => l.split(',').map(Number))
    // Piecewise linear function y = 10 + 5*x across [0, 6]
    expect(rows[0]).toEqual([10, 0])   // x = -2: clamp=10, extrap=10 + 5*(-2) = 0
    expect(rows[1]).toEqual([10, 10])  // x = 0
    expect(rows[2]).toEqual([15, 15])  // x = 1
    expect(rows[3]).toEqual([20, 20])  // x = 2
    expect(rows[4]).toEqual([30, 30])  // x = 4
    expect(rows[5]).toEqual([40, 40])  // x = 6
    expect(rows[6]).toEqual([40, 50])  // x = 8: clamp=40, extrap=40 + 5*(2) = 50
  })

  it('evaluates lookup_2d bilinear interpolation with clamp vs extrapolate', () => {
    // Table f(x, y) = 2*x + 3*y + x*y on x in [0, 2], y in [0, 4]:
    // f(0,0)=0, f(0,4)=12, f(2,0)=4, f(2,4)=24
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('x', 'input_port', 'x', { portName: 'x', dataType: 'double' }),
          b('y', 'input_port', 'y', { portName: 'y', dataType: 'double' }),
          b('lutClamp', 'lookup_2d', 'Lut2DClamp', {
            input1Values: [0, 2],
            input2Values: [0, 4],
            outputTable: [
              [0, 12],
              [4, 24]
            ],
            extrapolation: 'clamp'
          }),
          b('lutExtrap', 'lookup_2d', 'Lut2DExtrap', {
            input1Values: [0, 2],
            input2Values: [0, 4],
            outputTable: [
              [0, 12],
              [4, 24]
            ],
            extrapolation: 'extrapolate'
          })
        ],
        connections: [
          w('w1', 'x', 'lutClamp', 0, 0),
          w('w2', 'y', 'lutClamp', 0, 1),
          w('w3', 'x', 'lutExtrap', 0, 0),
          w('w4', 'y', 'lutExtrap', 0, 1)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const queries: Array<[number, number, number, number]> = [
      // [x, y, expectedClamp, expectedExtrap]
      [0, 0, 0, 0],
      [2, 4, 24, 24],
      [1, 2, 2 * 1 + 3 * 2 + 1 * 2, 2 * 1 + 3 * 2 + 1 * 2], // 10
      [0.5, 3, 2 * 0.5 + 3 * 3 + 0.5 * 3, 2 * 0.5 + 3 * 3 + 0.5 * 3], // 11.5
      [3, 2, 2 * 2 + 3 * 2 + 2 * 2, 2 * 3 + 3 * 2 + 3 * 2], // clamp x=2 -> 14, extrap -> 18
      [-1, 0, 0, -2] // clamp x=0 -> 0, extrap -> -2
    ]

    const smokeLines = queries
      .map(
        ([x, y]) => `
  model.inputs.x = ${x};
  model.inputs.y = ${y};
  lut2d_test_step(&model);
  printf("%.12g,%.12g\\n", model.signals.Lut2DClamp, model.signals.Lut2DExtrap);`
      )
      .join('\n')

    const res = compileAndRunNative({
      modelName: 'lut2d_test',
      sheets,
      smokeMainBody: `${smokeLines}\n  return 0;`
    })
    tempDirs.push(res.outDir)

    const rows = res.stdout.trim().split('\n').map(l => l.split(',').map(Number))
    queries.forEach(([, , expClamp, expExtrap], idx) => {
      expect(rows[idx][0]).toBeCloseTo(expClamp, 10)
      expect(rows[idx][1]).toBeCloseTo(expExtrap, 10)
    })
  })

  it('evaluates units_conversion for linear, affine temperature, and vector inputs', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('deg', 'input_port', 'deg', { portName: 'deg', dataType: 'double' }),
          b('cel', 'input_port', 'cel', { portName: 'cel', dataType: 'double' }),
          b('vec', 'input_port', 'vec', { portName: 'vec', dataType: 'double[3]' }),
          b('d2r', 'units_conversion', 'DegToRad', { conversionType: 'deg_to_rad' }),
          b('c2f', 'units_conversion', 'CToF', { conversionType: 'c_to_f' }),
          b('f2c', 'units_conversion', 'FToC', { conversionType: 'f_to_c' }),
          b('c2k', 'units_conversion', 'CToK', { conversionType: 'c_to_k' }),
          b('v2r', 'units_conversion', 'VecDegToRad', { conversionType: 'deg_to_rad' })
        ],
        connections: [
          w('w1', 'deg', 'd2r'),
          w('w2', 'cel', 'c2f'),
          w('w3', 'c2f', 'f2c'),
          w('w4', 'cel', 'c2k'),
          w('w5', 'vec', 'v2r')
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const res = compileAndRunNative({
      modelName: 'units_test',
      sheets,
      smokeMainBody: `
  model.inputs.deg = 180.0;
  model.inputs.cel = 100.0;
  model.inputs.vec[0] = 0.0;
  model.inputs.vec[1] = 90.0;
  model.inputs.vec[2] = 180.0;
  units_test_step(&model);
  printf("%.12g,%.12g,%.12g,%.12g,%.12g,%.12g,%.12g\\n",
    model.signals.DegToRad, model.signals.CToF, model.signals.FToC, model.signals.CToK,
    model.signals.VecDegToRad[0], model.signals.VecDegToRad[1], model.signals.VecDegToRad[2]);
  return 0;`
    })
    tempDirs.push(res.outDir)

    const vals = res.stdout.trim().split(',').map(Number)
    expect(vals[0]).toBeCloseTo(Math.PI, 10)
    expect(vals[1]).toBeCloseTo(212.0, 10)
    expect(vals[2]).toBeCloseTo(100.0, 10)
    expect(vals[3]).toBeCloseTo(373.15, 10)
    expect(vals[4]).toBeCloseTo(0, 10)
    expect(vals[5]).toBeCloseTo(Math.PI / 2, 10)
    expect(vals[6]).toBeCloseTo(Math.PI, 10)
  })
})

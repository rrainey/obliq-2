/**
 * Native C numeric tests for discontinuity, discrete, and integrator blocks:
 * - relay (hysteresis switching)
 * - rate_limiter (rising & falling slew clamping)
 * - quantizer (nearest-quantum rounding)
 * - edge_detect (rising / falling / either pulses)
 * - discrete_transform (first-order z-transform step response)
 * - limit (two-sided & one-sided clamping)
 * - integrator (saturation limits, external x(0), rising-edge reset)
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

describe('Discontinuities, DiscreteTransform, and Integrator (native C)', () => {
  const tempDirs: string[] = []

  afterAll(() => {
    for (const dir of tempDirs) {
      cleanupNativeDir(dir)
    }
  })

  it('evaluates relay, rate_limiter, quantizer, edge_detect, and limit accurately', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
          b('rel', 'relay', 'Rel', {
            onThreshold: 2.0,
            offThreshold: -1.0,
            onOutput: 10.0,
            offOutput: -5.0
          }),
          b('rl', 'rate_limiter', 'RateLim', {
            risingSlewLimit: 5.0,
            fallingSlewLimit: -2.0
          }),
          b('q', 'quantizer', 'Quant', { quantum: 0.5 }),
          b('er', 'edge_detect', 'EdgeRise', { edge: 'rising', threshold: 0.5 }),
          b('ef', 'edge_detect', 'EdgeFall', { edge: 'falling', threshold: 0.5 }),
          b('eb', 'edge_detect', 'EdgeBoth', { edge: 'either', threshold: 0.5 }),
          b('lim2', 'limit', 'LimBoth', { lowerLimit: -1.5, upperLimit: 2.5 }),
          b('limLo', 'limit', 'LimFloor', { lowerLimit: 0.0, upperLimit: null })
        ],
        connections: [
          w('w1', 'u', 'rel'),
          w('w2', 'u', 'rl'),
          w('w3', 'u', 'q'),
          w('w4', 'u', 'er'),
          w('w5', 'u', 'ef'),
          w('w6', 'u', 'eb'),
          w('w7', 'u', 'lim2'),
          w('w8', 'u', 'limLo')
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    // dt = 0.1s -> rising slew step max +0.5, falling slew step min -0.2
    const seq = [0.0, 1.2, 2.5, 0.0, -1.5, -0.3]
    const smokeLines = seq
      .map(
        u => `
  model.inputs.u = ${u};
  disc_test_step(&model);
  printf("%.12g,%.12g,%.12g,%.12g,%.12g,%.12g,%.12g,%.12g\\n",
    model.signals.Rel, model.signals.RateLim, model.signals.Quant,
    model.signals.EdgeRise, model.signals.EdgeFall, model.signals.EdgeBoth,
    model.signals.LimBoth, model.signals.LimFloor);`
      )
      .join('\n')

    const res = compileAndRunNative({
      modelName: 'disc_test',
      sheets,
      dt: 0.1,
      smokeMainBody: `${smokeLines}\n  return 0;`
    })
    tempDirs.push(res.outDir)

    const rows = res.stdout.trim().split('\n').map(l => l.split(',').map(Number))

    // Relay hysteresis (initially off=-5; turns on at >=2 -> 10; stays on at 0; turns off at <=-1 -> -5)
    expect(rows.map(r => r[0])).toEqual([-5, -5, 10, 10, -5, -5])

    // Rate limiter from 0: +0.5 max per step, -0.2 min per step
    // u: [0, 1.2, 2.5, 0.0, -1.5, -0.3] -> y: [0, 0.5, 1.0, 0.8, 0.6, 0.4]
    const expectedRateLim = [0.0, 0.5, 1.0, 0.8, 0.6, 0.4]
    rows.forEach((r, i) => expect(r[1]).toBeCloseTo(expectedRateLim[i], 10))

    // Quantizer (quantum=0.5): 0 -> 0, 1.2 -> 1.0, 2.5 -> 2.5, 0 -> 0, -1.5 -> -1.5, -0.3 -> -0.5
    expect(rows.map(r => r[2])).toEqual([0, 1.0, 2.5, 0, -1.5, -0.5])

    // Edge detect (threshold=0.5): high at indices 1 (1.2) and 2 (2.5), low elsewhere
    expect(rows.map(r => r[3])).toEqual([0, 1, 0, 0, 0, 0]) // rising at step 1
    expect(rows.map(r => r[4])).toEqual([0, 0, 0, 1, 0, 0]) // falling at step 3
    expect(rows.map(r => r[5])).toEqual([0, 1, 0, 1, 0, 0]) // either at steps 1 and 3

    // Limits
    expect(rows.map(r => r[6])).toEqual([0, 1.2, 2.5, 0, -1.5, -0.3])
    expect(rows.map(r => r[7])).toEqual([0, 1.2, 2.5, 0, 0, 0])
  })

  it('matches analytical first-order discrete_transform step response', () => {
    // H(z) = 0.2 / (z - 0.8)  =>  y[k] = 0.2*u[k-1] + 0.8*y[k-1]
    // For unit step u[k] = 1 (k >= 0), y[0]=0, y[k] = 1 - 0.8^k
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
          b('dtf', 'discrete_transform', 'LPF', {
            numerator: [0, 0.2],
            denominator: [1, -0.8],
            sampleInterval: 0.01
          })
        ],
        connections: [w('w1', 'u', 'dtf')],
        extents: { width: 1000, height: 800 }
      }
    ]

    const res = compileAndRunNative({
      modelName: 'dtf_test',
      sheets,
      dt: 0.01,
      smokeMainBody: `
  model.inputs.u = 1.0;
  for (int k = 0; k < 10; k++) {
    dtf_test_step(&model);
    printf("%.12g\\n", model.signals.LPF);
  }
  return 0;`
    })
    tempDirs.push(res.outDir)

    const ys = res.stdout.trim().split('\n').map(Number)
    expect(ys).toHaveLength(10)
    // Verify monotonic convergence toward steady state 1.0 with geometric decay ratio 0.8
    for (let k = 1; k < ys.length; k++) {
      const expected = 0.2 * 1.0 + 0.8 * ys[k - 1]
      expect(ys[k]).toBeCloseTo(expected, 10)
    }
    expect(ys[9]).toBeCloseTo(1 - Math.pow(0.8, 9), 8)
  })

  it('enforces integrator saturation limits, external x(0), and rising-edge reset', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('du', 'input_port', 'du', { portName: 'du', dataType: 'double' }),
          b('x0', 'input_port', 'x0', { portName: 'x0', dataType: 'double' }),
          b('rst', 'input_port', 'rst', { portName: 'rst', dataType: 'bool' }),
          b('integ', 'integrator', 'Int', {
            showInitPort: true,
            showResetInput: true,
            useLimits: true,
            lowerLimit: -2.0,
            upperLimit: 3.0
          })
        ],
        connections: [
          w('w1', 'du', 'integ', 0, 0),
          w('w2', 'x0', 'integ', 0, 1),
          w('w3', 'rst', 'integ', 0, -2)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    // dt = 0.1s, du = 10 -> +1.0 per step, starts from x0 = 0.5, saturates at 3.0,
    // then reset rising edge reloads x0 = -1.0
    const res = compileAndRunNative({
      modelName: 'int_test',
      sheets,
      dt: 0.1,
      integrationAlgorithm: 'euler',
      smokeMainBody: `
  model.inputs.du = 10.0;
  model.inputs.x0 = 0.5;
  model.inputs.rst = false;
  int_test_seed_from_inputs(&model);
  for (int k = 0; k < 5; k++) {
    int_test_step(&model);
    printf("run%d:%.12g\\n", k, model.signals.Int);
  }
  model.inputs.x0 = -1.0;
  model.inputs.rst = true;
  int_test_step(&model);
  printf("reset:%.12g\\n", model.signals.Int);
  model.inputs.rst = false;
  int_test_step(&model);
  printf("after:%.12g\\n", model.signals.Int);
  return 0;`
    })
    tempDirs.push(res.outDir)

    const out = new Map<string, number>()
    for (const line of res.stdout.trim().split('\n')) {
      const [k, v] = line.split(':')
      out.set(k, Number(v))
    }

    expect(out.get('run0')).toBeCloseTo(0.5, 10)
    expect(out.get('run1')).toBeCloseTo(1.5, 10)
    expect(out.get('run2')).toBeCloseTo(2.5, 10)
    expect(out.get('run3')).toBeCloseTo(3.0, 10) // saturated at upperLimit=3.0
    expect(out.get('run4')).toBeCloseTo(3.0, 10) // stays clamped
    expect(out.get('reset')).toBeCloseTo(-1.0, 10) // reset rising edge loaded x0 = -1.0
    expect(out.get('after')).toBeCloseTo(0.0, 10) // integrated +1.0 from -1.0
  })
})

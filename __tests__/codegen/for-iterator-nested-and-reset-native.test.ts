/**
 * @jest-environment node
 *
 * Native C verification for GitHub issue #5:
 * 1. Nested segregated subsystems inside a For Iterator Subsystem (stateless and stateful)
 * 2. Nested For Iterator Subsystem inside another For Iterator Subsystem (2D loop)
 * 3. Integrator `resetStates: 'reset'` inside a For Iterator Subsystem with
 *    non-zero scalar and vector `initialValue` (formerly ignored / only scalar `initialCondition`)
 * 4. Nested Unit Delay inside a segregated subsystem inside a For Iterator Subsystem
 */

import { execSync } from 'child_process'
import { Sheet } from '@/lib/simulationTypes'
import { BlockData } from '@/components/BlockNode'
import { WireData } from '@/components/Wire'
import { cleanupNativeDir, compileAndRunNative, parseResultLine } from '../support/nativeCgen'

jest.setTimeout(180000)

const hasToolchain = (() => {
  try {
    execSync('gcc --version && cmake --version', { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const nativeTest = hasToolchain ? test : test.skip

function sheet(id: string, name: string, blocks: BlockData[], connections: WireData[]): Sheet {
  return { id, name, blocks, connections, extents: { width: 800, height: 400 } }
}

function block(
  id: string,
  type: string,
  name: string,
  parameters: Record<string, unknown> = {}
): BlockData {
  return { id, type, name, position: { x: 0, y: 0 }, parameters }
}

function wire(
  id: string,
  sourceBlockId: string,
  sourcePortIndex: number,
  targetBlockId: string,
  targetPortIndex: number
): WireData {
  return { id, sourceBlockId, sourcePortIndex, targetBlockId, targetPortIndex }
}

const outDirs: string[] = []
afterAll(() => {
  outDirs.forEach(cleanupNativeDir)
})

describe('For Iterator Subsystem nested segregated modules & Integrator resetStates (issue #5)', () => {
  nativeTest('nested stateless segregated subsystem inside a For Iterator accumulates exact sum', () => {
    // Inner segregated subsystem: y = 2 * a + b
    const innerSheet = sheet(
      'inner_body',
      'Inner',
      [
        block('in_a', 'input_port', 'a', { portName: 'a', dataType: 'double' }),
        block('in_b', 'input_port', 'b', { portName: 'b', dataType: 'double' }),
        block('gain2', 'scale', 'Gain2', { gain: 2 }),
        block('sum', 'sum', 'Add', { numInputs: 2, signs: '++' }),
        block('out_y', 'output_port', 'y', { portName: 'y', dataType: 'double' }),
      ],
      [
        wire('wi1', 'in_a', 0, 'gain2', 0),
        wire('wi2', 'gain2', 0, 'sum', 0),
        wire('wi3', 'in_b', 0, 'sum', 1),
        wire('wi4', 'sum', 0, 'out_y', 0),
      ]
    )

    // Outer For Iterator (N=4, indexBase=1, accumulateOutputs=true):
    // calls Inner(u, i) -> sum_{i=1..4} (2*u + i) = 4*(2*3) + (1+2+3+4) = 24 + 10 = 34
    const outerBody = sheet(
      'outer_body',
      'Loop',
      [
        block('fi_u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
        block('fi_idx', 'iteration_index', 'Idx', { indexBase: 1 }),
        block('inner', 'subsystem', 'InnerSub', {
          inputPorts: ['a', 'b'],
          outputPorts: ['y'],
          codeGenStrategy: 'segregated',
          sheets: [innerSheet],
        }),
        block('fi_y', 'output_port', 'y', { portName: 'y', dataType: 'double' }),
      ],
      [
        wire('wo1', 'fi_u', 0, 'inner', 0),
        wire('wo2', 'fi_idx', 0, 'inner', 1),
        wire('wo3', 'inner', 0, 'fi_y', 0),
      ]
    )

    const sheets: Sheet[] = [
      sheet(
        'main',
        'Main',
        [
          block('src', 'source', 'U', { signalType: 'constant', value: 3, dataType: 'double' }),
          block('loop', 'for_iterator_subsystem', 'OuterLoop', {
            inputPorts: ['u'],
            outputPorts: ['y'],
            codeGenStrategy: 'segregated_atomic',
            iterationLimit: 4,
            indexBase: 1,
            resetStates: 'held',
            accumulateOutputs: true,
            sheets: [outerBody],
          }),
          block('Y', 'output_port', 'Y', { portName: 'Y', dataType: 'double' }),
        ],
        [
          wire('wm1', 'src', 0, 'loop', 0),
          wire('wm2', 'loop', 0, 'Y', 0),
        ]
      ),
    ]

    const { stdout, outDir } = compileAndRunNative({
      modelName: 'fi_nested_stateless',
      sheets,
      dt: 0.1,
      smokeMainBody: `
        for (int s = 0; s < 3; s++) fi_nested_stateless_step(&model);
        printf("y=%.12f\\n", model.outputs.Y);
        return 0;
      `,
    })
    outDirs.push(outDir)

    expect(parseResultLine(stdout, 'y')).toBeCloseTo(34.0, 10)
  })

  nativeTest('nested For Iterator inside a For Iterator (2 x 3) accumulates exact double sum', () => {
    // Inner For Iterator (M=3, indexBase=1, accumulateOutputs=true):
    // body: z = a * j -> sum_{j=1..3} a*j = 6*a
    const innerBody = sheet(
      'inner_fi_body',
      'InnerLoop',
      [
        block('in_a', 'input_port', 'a', { portName: 'a', dataType: 'double' }),
        block('j', 'iteration_index', 'J', { indexBase: 1 }),
        block('mul', 'multiply', 'Mul', { numInputs: 2 }),
        block('out_z', 'output_port', 'z', { portName: 'z', dataType: 'double' }),
      ],
      [
        wire('w1', 'in_a', 0, 'mul', 0),
        wire('w2', 'j', 0, 'mul', 1),
        wire('w3', 'mul', 0, 'out_z', 0),
      ]
    )

    // Outer For Iterator (N=2, indexBase=1, accumulateOutputs=true):
    // body: calls InnerLoop(i) -> sum_{i=1..2} 6*i = 6*1 + 6*2 = 18
    const outerBody = sheet(
      'outer_fi_body',
      'OuterLoop',
      [
        block('in_u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
        block('i', 'iteration_index', 'I', { indexBase: 1 }),
        block('inner_fi', 'for_iterator_subsystem', 'InnerLoop', {
          inputPorts: ['a'],
          outputPorts: ['z'],
          codeGenStrategy: 'segregated_atomic',
          iterationLimit: 3,
          indexBase: 1,
          resetStates: 'held',
          accumulateOutputs: true,
          sheets: [innerBody],
        }),
        block('out_y', 'output_port', 'y', { portName: 'y', dataType: 'double' }),
      ],
      [
        wire('wo1', 'i', 0, 'inner_fi', 0),
        wire('wo2', 'inner_fi', 0, 'out_y', 0),
      ]
    )

    const sheets: Sheet[] = [
      sheet(
        'main',
        'Main',
        [
          block('src', 'source', 'Dummy', { signalType: 'constant', value: 1, dataType: 'double' }),
          block('outer_fi', 'for_iterator_subsystem', 'OuterLoop', {
            inputPorts: ['u'],
            outputPorts: ['y'],
            codeGenStrategy: 'segregated_atomic',
            iterationLimit: 2,
            indexBase: 1,
            resetStates: 'held',
            accumulateOutputs: true,
            sheets: [outerBody],
          }),
          block('Y', 'output_port', 'Y', { portName: 'Y', dataType: 'double' }),
        ],
        [
          wire('wm1', 'src', 0, 'outer_fi', 0),
          wire('wm2', 'outer_fi', 0, 'Y', 0),
        ]
      ),
    ]

    const { stdout, outDir } = compileAndRunNative({
      modelName: 'fi_nested_2d',
      sheets,
      dt: 0.1,
      smokeMainBody: `
        for (int s = 0; s < 2; s++) fi_nested_2d_step(&model);
        printf("y=%.12f\\n", model.outputs.Y);
        return 0;
      `,
    })
    outDirs.push(outDir)

    expect(parseResultLine(stdout, 'y')).toBeCloseTo(18.0, 10)
  })

  nativeTest('nested stateful segregated subsystem (Integrator + UnitDelay) inside segregated subsystem integrates accurately', () => {
    // Inner segregated subsystem:
    //   x(t) = 1.5 + integral(u, 0..t)
    //   d(t) = unit_delay(u, initialValue=0)
    const innerSheet = sheet(
      'inner_state_body',
      'InnerState',
      [
        block('in_u', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
        block('integ', 'integrator', 'Int', { initialValue: 1.5 }),
        block('delay', 'unit_delay', 'Delay', { initialValue: 0.0 }),
        block('out_x', 'output_port', 'x', { portName: 'x', dataType: 'double' }),
        block('out_d', 'output_port', 'd', { portName: 'd', dataType: 'double' }),
      ],
      [
        wire('wi1', 'in_u', 0, 'integ', 0),
        wire('wi2', 'integ', 0, 'out_x', 0),
        wire('wi3', 'in_u', 0, 'delay', 0),
        wire('wi4', 'delay', 0, 'out_d', 0),
      ]
    )

    // Outer segregated subsystem wraps InnerState
    const outerSheet = sheet(
      'outer_state_body',
      'OuterState',
      [
        block('ou', 'input_port', 'u', { portName: 'u', dataType: 'double' }),
        block('inner', 'subsystem', 'InnerState', {
          inputPorts: ['u'],
          outputPorts: ['x', 'd'],
          codeGenStrategy: 'segregated',
          sheets: [innerSheet],
        }),
        block('ox', 'output_port', 'x', { portName: 'x', dataType: 'double' }),
        block('od', 'output_port', 'd', { portName: 'd', dataType: 'double' }),
      ],
      [
        wire('wo1', 'ou', 0, 'inner', 0),
        wire('wo2', 'inner', 0, 'ox', 0),
        wire('wo3', 'inner', 1, 'od', 0),
      ]
    )

    const sheets: Sheet[] = [
      sheet(
        'main',
        'Main',
        [
          block('src', 'source', 'U', { signalType: 'constant', value: 2.0, dataType: 'double' }),
          block('outer', 'subsystem', 'OuterState', {
            inputPorts: ['u'],
            outputPorts: ['x', 'd'],
            codeGenStrategy: 'segregated',
            sheets: [outerSheet],
          }),
          block('X', 'output_port', 'X', { portName: 'X', dataType: 'double' }),
          block('D', 'output_port', 'D', { portName: 'D', dataType: 'double' }),
        ],
        [
          wire('wm1', 'src', 0, 'outer', 0),
          wire('wm2', 'outer', 0, 'X', 0),
          wire('wm3', 'outer', 1, 'D', 0),
        ]
      ),
    ]

    // 10 steps * 0.05s = 0.5s -> x(0.5) = 1.5 + 2.0 * 0.5 = 2.5, d = 2.0
    const { stdout, outDir } = compileAndRunNative({
      modelName: 'nested_seg_stateful',
      sheets,
      dt: 0.05,
      smokeMainBody: `
        for (int s = 0; s < 10; s++) nested_seg_stateful_step(&model);
        nested_seg_stateful_evaluate_algebraic(&model);
        printf("x=%.12f\\nd=%.12f\\n", model.outputs.X, model.outputs.D);
        return 0;
      `,
    })
    outDirs.push(outDir)

    expect(parseResultLine(stdout, 'x')).toBeCloseTo(2.5, 9)
    expect(parseResultLine(stdout, 'd')).toBeCloseTo(2.0, 9)
  })

  nativeTest('Integrator resetStates="reset" inside For Iterator resets both scalar and vector initialValue', () => {
    // Body has a scalar integrator (initialValue: 5.0) and a vector integrator (initialValue: [1, 2, 3]),
    // both fed non-zero derivatives so they WOULD drift if resetStates didn't reset them to initialValue.
    const bodySheet = sheet(
      'reset_body',
      'ResetLoop',
      [
        block('in_s', 'input_port', 'u_s', { portName: 'u_s', dataType: 'double' }),
        block('in_v', 'input_port', 'u_v', { portName: 'u_v', dataType: 'double[3]' }),
        block('int_s', 'integrator', 'IntScalar', { initialValue: 5.0 }),
        block('int_v', 'integrator', 'IntVec', { initialValue: [1.0, 2.0, 3.0] }),
        block('out_s', 'output_port', 'y_s', { portName: 'y_s', dataType: 'double' }),
        block('out_v', 'output_port', 'y_v', { portName: 'y_v', dataType: 'double[3]' }),
      ],
      [
        wire('wb1', 'in_s', 0, 'int_s', 0),
        wire('wb2', 'int_s', 0, 'out_s', 0),
        wire('wb3', 'in_v', 0, 'int_v', 0),
        wire('wb4', 'int_v', 0, 'out_v', 0),
      ]
    )

    // 3 passes with resetStates: 'reset' and accumulateOutputs: true:
    // Each pass resets states to initialValue BEFORE computing outputs:
    //   y_s = 3 * 5.0 = 15.0
    //   y_v = 3 * [1.0, 2.0, 3.0] = [3.0, 6.0, 9.0]
    // Even after 10 simulation steps with large non-zero inputs (10 and [10,20,30]),
    // outputs remain exactly 15.0 and [3.0, 6.0, 9.0].
    const sheets: Sheet[] = [
      sheet(
        'main',
        'Main',
        [
          block('src_s', 'source', 'US', { signalType: 'constant', value: 10.0, dataType: 'double' }),
          block('src_v', 'source', 'UV', { signalType: 'constant', value: [10.0, 20.0, 30.0], dataType: 'double[3]' }),
          block('loop', 'for_iterator_subsystem', 'ResetLoop', {
            inputPorts: ['u_s', 'u_v'],
            outputPorts: ['y_s', 'y_v'],
            codeGenStrategy: 'segregated_atomic',
            iterationLimit: 3,
            indexBase: 1,
            resetStates: 'reset',
            accumulateOutputs: true,
            sheets: [bodySheet],
          }),
          block('YS', 'output_port', 'YS', { portName: 'YS', dataType: 'double' }),
          block('YV', 'output_port', 'YV', { portName: 'YV', dataType: 'double[3]' }),
        ],
        [
          wire('wm1', 'src_s', 0, 'loop', 0),
          wire('wm2', 'src_v', 0, 'loop', 1),
          wire('wm3', 'loop', 0, 'YS', 0),
          wire('wm4', 'loop', 1, 'YV', 0),
        ]
      ),
    ]

    const { stdout, outDir } = compileAndRunNative({
      modelName: 'fi_reset_scalar_vec',
      sheets,
      dt: 0.1,
      smokeMainBody: `
        for (int s = 0; s < 10; s++) fi_reset_scalar_vec_step(&model);
        printf("ys=%.12f\\nyv0=%.12f\\nyv1=%.12f\\nyv2=%.12f\\n",
               model.outputs.YS, model.outputs.YV[0], model.outputs.YV[1], model.outputs.YV[2]);
        return 0;
      `,
    })
    outDirs.push(outDir)

    expect(parseResultLine(stdout, 'ys')).toBeCloseTo(15.0, 10)
    expect(parseResultLine(stdout, 'yv0')).toBeCloseTo(3.0, 10)
    expect(parseResultLine(stdout, 'yv1')).toBeCloseTo(6.0, 10)
    expect(parseResultLine(stdout, 'yv2')).toBeCloseTo(9.0, 10)
  })
})

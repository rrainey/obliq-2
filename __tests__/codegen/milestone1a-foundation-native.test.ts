/**
 * Milestone 1A Foundation — Native C + Unit Verification Suite
 *
 * Verifies:
 * 1. Subsystem port contracts (`inputPortSpecs` / `outputPortSpecs`) and port-name wiring
 * 2. Optional unconnected subsystem input ports with scalar & vector `defaultValue` (flattened & segregated)
 * 3. Lexically scoped `dataStores` (sibling flattened isolation + encapsulated component boundary)
 * 4. Expanded `PARAM_*` support in shared `segregated_atomic` modules:
 *    TransferFunction, Integrator, Limit, RateLimiter, Quantizer, RandomNoise (distinct seeds), Lookup1D
 * 5. Runtime `Assert` blocks inside segregated subsystems (stateless, stateful under RK4, shared instances, stop_requested)
 * 6. Component-scoped error diagnostics (`componentDiagnostics.ts`)
 */

import { execFileSync, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { CodeGenerator } from '@/lib/codegen/CodeGenerator'
import { ModelFlattener } from '@/lib/codegen/ModelFlattener'
import { runModelTests } from '@/lib/testing/modelTestRunner'
import {
  attributeDiagnostic,
  buildDiagnosticSourceMap,
  formatInterfaceDiagnostic
} from '@/lib/diagnostics/componentDiagnostics'
import { inferSubsystemPortSpecs, resolveSheetPortNames } from '@/lib/portResolution'
import type { Sheet } from '@/lib/simulationTypes'

const HAS_CC = spawnSync('cc', ['--version'], { stdio: 'ignore' }).status === 0

function compileAndRun(
  modelName: string,
  sheets: Sheet[],
  driverC: string,
  opts: { asserts?: boolean; parameters?: any[]; dataStores?: any[] } = {}
): string {
  const gen = new CodeGenerator({
    modelName,
    asserts: opts.asserts ?? false,
    integrationAlgorithm: 'rk4'
  })
  const res = gen.generate(sheets, opts.parameters || [], opts.dataStores || [])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `obliq-m1a-${modelName}-`))
  try {
    fs.writeFileSync(path.join(dir, `${modelName}.h`), res.header)
    fs.writeFileSync(path.join(dir, `${modelName}.c`), res.source)
    const cFiles = [path.join(dir, `${modelName}.c`)]
    for (const sub of res.subsystemFiles || []) {
      fs.writeFileSync(path.join(dir, `${sub.subsystemName}.h`), sub.header)
      fs.writeFileSync(path.join(dir, `${sub.subsystemName}.c`), sub.source)
      cFiles.push(path.join(dir, `${sub.subsystemName}.c`))
    }
    const mainPath = path.join(dir, 'main.c')
    fs.writeFileSync(mainPath, driverC)
    cFiles.push(mainPath)
    const binPath = path.join(dir, 'run_test')
    const flags = ['-std=c99', '-Wall', '-Wextra', '-I', dir, ...cFiles, '-o', binPath, '-lm']
    if (opts.asserts) flags.unshift('-DOBLIQ_ASSERTS=1')
    execFileSync('cc', flags, { stdio: 'pipe' })
    return execFileSync(binPath, { encoding: 'utf8' }).trim()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('Milestone 1A — Core Subsystem Foundation', () => {
  test('port-name wiring and portSpec inference work cleanly', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 's1', type: 'source', name: 'SrcA', position: { x: 0, y: 0 }, parameters: { value: 3, dataType: 'double' } },
          {
            id: 'sub1',
            type: 'subsystem',
            name: 'Adder',
            position: { x: 100, y: 0 },
            parameters: {
              inputPortSpecs: [
                { name: 'a_m', dataType: 'double', unit: 'm' },
                { name: 'b_m', dataType: 'double', unit: 'm', defaultValue: '10.0' }
              ],
              outputPortSpecs: [
                { name: 'sum_m', dataType: 'double', unit: 'm' }
              ],
              sheets: [
                {
                  id: 'sub1_main',
                  name: 'Adder',
                  blocks: [
                    { id: 'inA', type: 'input_port', name: 'a_m', position: { x: 0, y: 0 }, parameters: { portName: 'a_m', dataType: 'double' } },
                    { id: 'inB', type: 'input_port', name: 'b_m', position: { x: 0, y: 80 }, parameters: { portName: 'b_m', dataType: 'double', defaultValue: '10.0' } },
                    { id: 'sum', type: 'sum', name: 'Sum', position: { x: 100, y: 40 }, parameters: { signs: '++' } },
                    { id: 'out', type: 'output_port', name: 'sum_m', position: { x: 200, y: 40 }, parameters: { portName: 'sum_m' } }
                  ],
                  connections: [
                    { id: 'sw1', sourceBlockId: 'inA', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 0 },
                    { id: 'sw2', sourceBlockId: 'inB', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 1 },
                    { id: 'sw3', sourceBlockId: 'sum', sourcePortIndex: 0, targetBlockId: 'out', targetPortIndex: 0 }
                  ],
                  extents: { width: 600, height: 400 }
                }
              ]
            }
          },
          { id: 'out1', type: 'output_port', name: 'Out', position: { x: 300, y: 0 }, parameters: { portName: 'Out' } }
        ],
        connections: [
          // Wire using port names ONLY (no numeric index on target/source)
          { id: 'w1', sourceBlockId: 's1', sourcePortIndex: 0, targetBlockId: 'sub1', targetPortName: 'a_m' } as any,
          { id: 'w2', sourceBlockId: 'sub1', sourcePortName: 'sum_m', targetBlockId: 'out1', targetPortIndex: 0 } as any
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const resolved = resolveSheetPortNames(sheets)
    expect(resolved.errors).toHaveLength(0)
    expect(resolved.sheets[0].connections[0].targetPortIndex).toBe(0)
    expect(resolved.sheets[0].connections[1].sourcePortIndex).toBe(0)

    const inferred = inferSubsystemPortSpecs(resolved.sheets[0].blocks[1])
    expect(inferred.inputPortSpecs[0].unit).toBe('m')
    expect(inferred.inputPortSpecs[1].defaultValue).toBe('10.0')

    if (!HAS_CC) return
    const out = compileAndRun(
      'port_defaults_flat',
      sheets,
      `#include "port_defaults_flat.h"
#include <stdio.h>
int main(void) {
  port_defaults_flat_t m;
  port_defaults_flat_init(&m, 0.01);
  port_defaults_flat_evaluate_algebraic(&m);
  printf("%.6f\\n", m.outputs.Out);
  return 0;
}`
    )
    expect(Number(out)).toBeCloseTo(13.0, 6)
  })

  test('segregated optional input port defaultValue (scalar + vector) runs natively', () => {
    if (!HAS_CC) return
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 's1', type: 'source', name: 'A', position: { x: 0, y: 0 }, parameters: { value: [1, 2, 3], dataType: 'double[3]' } },
          {
            id: 'sub1',
            type: 'subsystem',
            name: 'VecOffset',
            position: { x: 100, y: 0 },
            parameters: {
              codeGenStrategy: 'segregated_atomic',
              inputPortSpecs: [
                { name: 'u_m', dataType: 'double[3]', unit: 'm' },
                { name: 'bias_m', dataType: 'double[3]', unit: 'm', defaultValue: '{10.0, 20.0, 30.0}' }
              ],
              outputPortSpecs: [
                { name: 'y_m', dataType: 'double[3]', unit: 'm' }
              ],
              sheets: [
                {
                  id: 's_main',
                  name: 'VecOffset',
                  blocks: [
                    { id: 'in1', type: 'input_port', name: 'u_m', position: { x: 0, y: 0 }, parameters: { portName: 'u_m', dataType: 'double[3]' } },
                    { id: 'in2', type: 'input_port', name: 'bias_m', position: { x: 0, y: 80 }, parameters: { portName: 'bias_m', dataType: 'double[3]', defaultValue: '{10.0, 20.0, 30.0}' } },
                    { id: 'sum', type: 'sum', name: 'Sum', position: { x: 100, y: 40 }, parameters: { signs: '++' } },
                    { id: 'out', type: 'output_port', name: 'y_m', position: { x: 200, y: 40 }, parameters: { portName: 'y_m' } }
                  ],
                  connections: [
                    { id: 'c1', sourceBlockId: 'in1', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 0 },
                    { id: 'c2', sourceBlockId: 'in2', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 1 },
                    { id: 'c3', sourceBlockId: 'sum', sourcePortIndex: 0, targetBlockId: 'out', targetPortIndex: 0 }
                  ],
                  extents: { width: 600, height: 400 }
                }
              ]
            }
          },
          { id: 'out1', type: 'output_port', name: 'Y', position: { x: 300, y: 0 }, parameters: { portName: 'Y' } }
        ],
        connections: [
          // Notice bias_m is intentionally left unconnected!
          { id: 'w1', sourceBlockId: 's1', sourcePortIndex: 0, targetBlockId: 'sub1', targetPortName: 'u_m' } as any,
          { id: 'w2', sourceBlockId: 'sub1', sourcePortName: 'y_m', targetBlockId: 'out1', targetPortIndex: 0 } as any
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const out = compileAndRun(
      'seg_vec_default',
      sheets,
      `#include "seg_vec_default.h"
#include <stdio.h>
int main(void) {
  seg_vec_default_t m;
  seg_vec_default_init(&m, 0.01);
  seg_vec_default_evaluate_algebraic(&m);
  printf("%.1f,%.1f,%.1f\\n", m.outputs.Y[0], m.outputs.Y[1], m.outputs.Y[2]);
  return 0;
}`
    )
    expect(out).toBe('11.0,22.0,33.0')
  })

  test('lexically scoped data stores isolate sibling subsystems and encapsulated components', () => {
    if (!HAS_CC) return
    const makeLocalLatch = (id: string, name: string, initVal: string, encapsulated = false) => ({
      id,
      type: 'subsystem' as const,
      name,
      position: { x: 100, y: 0 },
      parameters: {
        codeGenStrategy: encapsulated ? 'segregated_atomic' : 'flatten',
        isEncapsulated: encapsulated,
        inputPorts: ['u'],
        outputPorts: ['y'],
        dataStores: [{ name: 'latch', dataType: 'double', initialValue: initVal }],
        sheets: [
          {
            id: `${id}_s`,
            name,
            blocks: [
              { id: 'in', type: 'input_port', name: 'u', position: { x: 0, y: 0 }, parameters: { portName: 'u' } },
              { id: 'rd', type: 'data_store_read', name: 'Rd', position: { x: 50, y: 80 }, parameters: { storeName: 'latch', dataType: 'double' } },
              { id: 'sum', type: 'sum', name: 'Sum', position: { x: 140, y: 40 }, parameters: { signs: '++' } },
              { id: 'wr', type: 'data_store_write', name: 'Wr', position: { x: 240, y: 80 }, parameters: { storeName: 'latch', dataType: 'double' } },
              { id: 'out', type: 'output_port', name: 'y', position: { x: 300, y: 40 }, parameters: { portName: 'y' } }
            ],
            connections: [
              { id: 'c1', sourceBlockId: 'in', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 0 },
              { id: 'c2', sourceBlockId: 'rd', sourcePortIndex: 0, targetBlockId: 'sum', targetPortIndex: 1 },
              { id: 'c3', sourceBlockId: 'sum', sourcePortIndex: 0, targetBlockId: 'wr', targetPortIndex: 0 },
              { id: 'c4', sourceBlockId: 'sum', sourcePortIndex: 0, targetBlockId: 'out', targetPortIndex: 0 }
            ],
            extents: { width: 600, height: 400 }
          }
        ]
      }
    })

    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 'one', type: 'source', name: 'One', position: { x: 0, y: 0 }, parameters: { value: 1 } },
          { id: 'two', type: 'source', name: 'Two', position: { x: 0, y: 100 }, parameters: { value: 2 } },
          { id: 'rd_root', type: 'data_store_read', name: 'RootLatch', position: { x: 0, y: 200 }, parameters: { storeName: 'latch', dataType: 'double' } },
          makeLocalLatch('subA', 'FlatA', '10.0', false),
          makeLocalLatch('subB', 'FlatB', '100.0', false),
          makeLocalLatch('subC', 'EncapC', '1000.0', true),
          { id: 'oA', type: 'output_port', name: 'OutA', position: { x: 300, y: 0 }, parameters: { portName: 'OutA' } },
          { id: 'oB', type: 'output_port', name: 'OutB', position: { x: 300, y: 100 }, parameters: { portName: 'OutB' } },
          { id: 'oC', type: 'output_port', name: 'OutC', position: { x: 300, y: 200 }, parameters: { portName: 'OutC' } },
          { id: 'oRoot', type: 'output_port', name: 'OutRoot', position: { x: 300, y: 300 }, parameters: { portName: 'OutRoot' } }
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'one', sourcePortIndex: 0, targetBlockId: 'subA', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'two', sourcePortIndex: 0, targetBlockId: 'subB', targetPortIndex: 0 },
          { id: 'w3', sourceBlockId: 'two', sourcePortIndex: 0, targetBlockId: 'subC', targetPortIndex: 0 },
          { id: 'w4', sourceBlockId: 'subA', sourcePortIndex: 0, targetBlockId: 'oA', targetPortIndex: 0 },
          { id: 'w5', sourceBlockId: 'subB', sourcePortIndex: 0, targetBlockId: 'oB', targetPortIndex: 0 },
          { id: 'w6', sourceBlockId: 'subC', sourcePortIndex: 0, targetBlockId: 'oC', targetPortIndex: 0 },
          { id: 'w7', sourceBlockId: 'rd_root', sourcePortIndex: 0, targetBlockId: 'oRoot', targetPortIndex: 0 }
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const out = compileAndRun(
      'lexical_ds',
      sheets,
      `#include "lexical_ds.h"
#include <stdio.h>
int main(void) {
  lexical_ds_t m;
  lexical_ds_init(&m, 0.01);
  lexical_ds_evaluate_algebraic(&m);
  printf("%.0f,%.0f,%.0f,%.0f\\n", m.outputs.OutA, m.outputs.OutB, m.outputs.OutC, m.outputs.OutRoot);
  return 0;
}`,
      { dataStores: [{ name: 'latch', dataType: 'double', initialValue: '7.0' }] }
    )
    // FlatA: 10+1=11, FlatB: 100+2=102, EncapC: 1000+2=1002, Root latch stays untouched at 7!
    expect(out).toBe('11,102,1002,7')
  })

  test('expanded PARAM_* works across TransferFunction, Integrator, Limit, Quantizer, RandomNoise, Lookup1D in shared segregated modules', () => {
    if (!HAS_CC) return
    const defParams = [
      { name: 'tau_s', dataType: 'double', defaultValue: '0.1' },
      { name: 'x0', dataType: 'double', defaultValue: '2.0' },
      { name: 'hi_lim', dataType: 'double', defaultValue: '5.0' },
      { name: 'q_step', dataType: 'double', defaultValue: '0.5' },
      { name: 'rng_seed', dataType: 'long', defaultValue: '101' },
      { name: 'lut_x', dataType: 'double[2]', defaultValue: '{0.0, 10.0}' },
      { name: 'lut_y', dataType: 'double[2]', defaultValue: '{0.0, 20.0}' }
    ]

    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 'cmd', type: 'source', name: 'Cmd', position: { x: 0, y: 0 }, parameters: { value: 1.0 } },
          {
            id: 'comp_a',
            type: 'subsystem',
            name: 'PlantA',
            position: { x: 150, y: 0 },
            parameters: {
              codeGenStrategy: 'segregated_atomic',
              inputPorts: ['u'],
              outputPorts: ['tf_out', 'int_out', 'lim_out', 'noise_out', 'lut_out'],
              parameters: defParams,
              sheets: [
                {
                  id: 'comp_s',
                  name: 'Plant',
                  blocks: [
                    { id: 'in_u', type: 'input_port', name: 'u', position: { x: 0, y: 0 }, parameters: { portName: 'u' } },
                    { id: 'tf', type: 'transfer_function', name: 'Lag', position: { x: 100, y: 0 }, parameters: { numerator: [1], denominator: ['tau_s', 1] } },
                    { id: 'integ', type: 'integrator', name: 'Int', position: { x: 100, y: 80 }, parameters: { initialValue: 'x0' } },
                    { id: 'lim', type: 'limit', name: 'Lim', position: { x: 200, y: 80 }, parameters: { lowerLimit: 0, upperLimit: 'hi_lim' } },
                    { id: 'quant', type: 'quantizer', name: 'Quant', position: { x: 300, y: 80 }, parameters: { quantum: 'q_step' } },
                    { id: 'rn', type: 'random_noise', name: 'Noise', position: { x: 100, y: 160 }, parameters: { seed: 'rng_seed', mean: 0, stdDev: 1 } },
                    { id: 'lut', type: 'lookup_1d', name: 'Lut', position: { x: 100, y: 240 }, parameters: { inputValuesParam: 'lut_x', outputValuesParam: 'lut_y' } },
                    { id: 'o1', type: 'output_port', name: 'tf_out', position: { x: 400, y: 0 }, parameters: { portName: 'tf_out' } },
                    { id: 'o2', type: 'output_port', name: 'int_out', position: { x: 400, y: 80 }, parameters: { portName: 'int_out' } },
                    { id: 'o3', type: 'output_port', name: 'lim_out', position: { x: 400, y: 120 }, parameters: { portName: 'lim_out' } },
                    { id: 'o4', type: 'output_port', name: 'noise_out', position: { x: 400, y: 160 }, parameters: { portName: 'noise_out' } },
                    { id: 'o5', type: 'output_port', name: 'lut_out', position: { x: 400, y: 240 }, parameters: { portName: 'lut_out' } }
                  ],
                  connections: [
                    { id: 'c1', sourceBlockId: 'in_u', sourcePortIndex: 0, targetBlockId: 'tf', targetPortIndex: 0 },
                    { id: 'c2', sourceBlockId: 'tf', sourcePortIndex: 0, targetBlockId: 'o1', targetPortIndex: 0 },
                    { id: 'c3', sourceBlockId: 'in_u', sourcePortIndex: 0, targetBlockId: 'integ', targetPortIndex: 0 },
                    { id: 'c4', sourceBlockId: 'integ', sourcePortIndex: 0, targetBlockId: 'o2', targetPortIndex: 0 },
                    { id: 'c5', sourceBlockId: 'integ', sourcePortIndex: 0, targetBlockId: 'lim', targetPortIndex: 0 },
                    { id: 'c6', sourceBlockId: 'lim', sourcePortIndex: 0, targetBlockId: 'quant', targetPortIndex: 0 },
                    { id: 'c7', sourceBlockId: 'quant', sourcePortIndex: 0, targetBlockId: 'o3', targetPortIndex: 0 },
                    { id: 'c8', sourceBlockId: 'rn', sourcePortIndex: 0, targetBlockId: 'o4', targetPortIndex: 0 },
                    { id: 'c9', sourceBlockId: 'in_u', sourcePortIndex: 0, targetBlockId: 'lut', targetPortIndex: 0 },
                    { id: 'c10', sourceBlockId: 'lut', sourcePortIndex: 0, targetBlockId: 'o5', targetPortIndex: 0 }
                  ],
                  extents: { width: 600, height: 400 }
                }
              ]
            }
          },
          {
            id: 'comp_b',
            type: 'subsystem',
            name: 'PlantB',
            position: { x: 150, y: 200 },
            parameters: {
              isReference: true,
              referencedSubsystemId: 'comp_a',
              codeGenStrategy: 'segregated_atomic',
              inputPorts: ['u'],
              outputPorts: ['tf_out', 'int_out', 'lim_out', 'noise_out', 'lut_out'],
              sheets: [],
              parameters: [
                { name: 'tau_s', dataType: 'double', defaultValue: '0.5' },
                { name: 'x0', dataType: 'double', defaultValue: '10.0' },
                { name: 'hi_lim', dataType: 'double', defaultValue: '8.0' },
                { name: 'q_step', dataType: 'double', defaultValue: '1.0' },
                { name: 'rng_seed', dataType: 'long', defaultValue: '999' },
                { name: 'lut_x', dataType: 'double[2]', defaultValue: '{0.0, 10.0}' },
                { name: 'lut_y', dataType: 'double[2]', defaultValue: '{0.0, 50.0}' }
              ]
            }
          }
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'cmd', sourcePortIndex: 0, targetBlockId: 'comp_a', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'cmd', sourcePortIndex: 0, targetBlockId: 'comp_b', targetPortIndex: 0 }
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const out = compileAndRun(
      'param_blocks',
      sheets,
      `#include "param_blocks.h"
#include <stdio.h>
int main(void) {
  static param_blocks_t m;
  param_blocks_init(&m, 0.01);
  param_blocks_seed_from_inputs(&m);
  for (int i = 0; i < 10; i++) param_blocks_step(&m);
  param_blocks_evaluate_algebraic(&m);
  printf("%.4f,%.4f,%.4f,%.4f,%.4f,%.4f,%.6f,%.6f,%.2f,%.2f\\n",
    m.PlantA_PlantA.outputs.tf_out, m.PlantB_PlantB.outputs.tf_out,
    m.PlantA_PlantA.outputs.int_out, m.PlantB_PlantB.outputs.int_out,
    m.PlantA_PlantA.outputs.lim_out, m.PlantB_PlantB.outputs.lim_out,
    m.PlantA_PlantA.outputs.noise_out, m.PlantB_PlantB.outputs.noise_out,
    m.PlantA_PlantA.outputs.lut_out, m.PlantB_PlantB.outputs.lut_out);
  return 0;
}`
    )
    const vals = out.split(',').map(Number)
    // Faster tau (0.1s) rises much closer to 1 - e^-1 ≈ 0.6321 than slower tau (0.5s) ≈ 1 - e^-0.2 ≈ 0.1813
    expect(vals[0]).toBeCloseTo(1 - Math.exp(-1.0), 3)
    expect(vals[1]).toBeCloseTo(1 - Math.exp(-0.2), 3)
    // Integrator initialValue: 2 + 0.1 = 2.1 vs 10 + 0.1 = 10.1
    expect(vals[2]).toBeCloseTo(2.1, 3)
    expect(vals[3]).toBeCloseTo(10.1, 3)
    // Limit + Quantizer: PlantA 2.1 clamped to 5, quantized by 0.5 -> 2.0; PlantB 10.1 clamped to 8.0, quantized by 1.0 -> 8.0
    expect(vals[4]).toBeCloseTo(2.0, 3)
    expect(vals[5]).toBeCloseTo(8.0, 3)
    // Distinct seeds produce distinct noise values
    expect(vals[6]).not.toBeCloseTo(vals[7], 5)
    // Lookup1D: at u=1.0, PlantA lut -> 2.0, PlantB lut -> 5.0
    expect(vals[8]).toBeCloseTo(2.0, 3)
    expect(vals[9]).toBeCloseTo(5.0, 3)
  })

  test('Assert blocks inside stateful segregated shared modules run under RK4 and report per-instance results + stop_requested', () => {
    if (!HAS_CC) return
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          { id: 'u_ok', type: 'source', name: 'RateOk', position: { x: 0, y: 0 }, parameters: { value: 1.0 } },
          { id: 'u_bad', type: 'source', name: 'RateBad', position: { x: 0, y: 120 }, parameters: { value: 20.0 } },
          {
            id: 'sub_ok',
            type: 'subsystem',
            name: 'MotorOK',
            position: { x: 150, y: 0 },
            parameters: {
              codeGenStrategy: 'segregated_atomic',
              inputPorts: ['rate'],
              outputPorts: ['pos'],
              parameters: [{ name: 'max_pos', dataType: 'double', defaultValue: '5.0' }],
              sheets: [
                {
                  id: 's_motor',
                  name: 'Motor',
                  blocks: [
                    { id: 'in', type: 'input_port', name: 'rate', position: { x: 0, y: 0 }, parameters: { portName: 'rate' } },
                    { id: 'integ', type: 'integrator', name: 'Pos', position: { x: 100, y: 0 }, parameters: { initialValue: 0 } },
                    { id: 'asrt', type: 'assert', name: 'PosInRange', position: { x: 220, y: 80 }, parameters: { mode: 'bounds', lower: 0, upper: 5.0, onFailure: 'stop' } },
                    { id: 'out', type: 'output_port', name: 'pos', position: { x: 220, y: 0 }, parameters: { portName: 'pos' } }
                  ],
                  connections: [
                    { id: 'c1', sourceBlockId: 'in', sourcePortIndex: 0, targetBlockId: 'integ', targetPortIndex: 0 },
                    { id: 'c2', sourceBlockId: 'integ', sourcePortIndex: 0, targetBlockId: 'out', targetPortIndex: 0 },
                    { id: 'c3', sourceBlockId: 'integ', sourcePortIndex: 0, targetBlockId: 'asrt', targetPortIndex: 0 }
                  ],
                  extents: { width: 600, height: 400 }
                }
              ]
            }
          },
          {
            id: 'sub_bad',
            type: 'subsystem',
            name: 'MotorBad',
            position: { x: 150, y: 120 },
            parameters: {
              isReference: true,
              referencedSubsystemId: 'sub_ok',
              codeGenStrategy: 'segregated_atomic',
              inputPorts: ['rate'],
              outputPorts: ['pos'],
              sheets: [],
              parameters: [{ name: 'max_pos', dataType: 'double', defaultValue: '5.0' }]
            }
          }
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'u_ok', sourcePortIndex: 0, targetBlockId: 'sub_ok', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'u_bad', sourcePortIndex: 0, targetBlockId: 'sub_bad', targetPortIndex: 0 }
        ],
        extents: { width: 800, height: 600 }
      }
    ]

    const report = runModelTests({
      name: 'segregated_assert_rk4',
      data: {
        sheets,
        globalSettings: { simulationTimeStep: 0.1, simulationDuration: 1.0, integrationAlgorithm: 'rk4', debugMath: false }
      }
    })

    expect(report.status).toBe('failed')
    expect(report.asserts).toHaveLength(2)
    const okAssert = report.asserts.find(a => a.qualifiedName.includes('MotorOK'))
    const badAssert = report.asserts.find(a => a.qualifiedName.includes('MotorBad'))
    expect(okAssert?.status).toBe('passed')
    expect(okAssert?.checks).toBeGreaterThan(0)
    expect(badAssert?.status).toBe('failed')
    expect(report.stoppedBy?.blockId).toContain('MotorBad')
    expect(report.stoppedBy?.name).toBe('PosInRange')
    // Stopped early before all 10 steps finished
    expect(report.stepsRun).toBeLessThan(10)
  })

  test('component-scoped diagnostics classify interface vs internal faults cleanly', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          {
            id: 'sub1',
            type: 'subsystem',
            name: 'H1_Engine_1',
            position: { x: 100, y: 0 },
            parameters: {
              codeGenStrategy: 'segregated_atomic',
              externalRef: {
                kind: 'library',
                libraryId: 'obliq-engineering-core',
                componentId: 'h1_engine_gimbaled',
                ref: 'v1.1.0',
                commit: '9f8c2a1e4b7d'
              },
              inputPorts: ['Cg_m'],
              outputPorts: ['F_N'],
              sheets: [
                {
                  id: 's1',
                  name: 'H1',
                  blocks: [
                    { id: 'in1', type: 'input_port', name: 'Cg_m', position: { x: 0, y: 0 }, parameters: { portName: 'Cg_m' } },
                    { id: 'div1', type: 'divide', name: 'ThrustDiv', position: { x: 100, y: 0 }, parameters: {} },
                    { id: 'out1', type: 'output_port', name: 'F_N', position: { x: 200, y: 0 }, parameters: { portName: 'F_N' } }
                  ],
                  connections: [],
                  extents: { width: 400, height: 300 }
                }
              ]
            }
          }
        ],
        connections: [],
        extents: { width: 600, height: 400 }
      }
    ]

    const flat = new ModelFlattener().flattenModel(sheets, 'test_diag').model
    const sourceMap = buildDiagnosticSourceMap(flat)

    const internalDiag = attributeDiagnostic('OBLIQ_DEBUG_MATH: divide by zero in div1', sourceMap)
    expect(internalDiag.scope).toBe('internal')
    expect(internalDiag.formattedMessage).toContain('H1_Engine_1')
    expect(internalDiag.formattedMessage).toContain('obliq-engineering-core/h1_engine_gimbaled@v1.1.0')
    expect(internalDiag.formattedMessage).toContain('ThrustDiv')

    const ifaceDiag = formatInterfaceDiagnostic(
      'S_IB_Stage / H1_Engine_1',
      { libraryId: 'obliq-engineering-core', componentId: 'h1_engine_gimbaled', ref: 'v1.1.0' },
      'input "Cg_m" expects double[3], got double'
    )
    expect(ifaceDiag.scope).toBe('interface')
    expect(ifaceDiag.formattedMessage).toBe(
      'S_IB_Stage / H1_Engine_1 (obliq-engineering-core/h1_engine_gimbaled@v1.1.0): input "Cg_m" expects double[3], got double'
    )
  })
})

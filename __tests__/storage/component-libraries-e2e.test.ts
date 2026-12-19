/**
 * @jest-environment node
 *
 * End-to-end validation of modular Component Subsystem Libraries using a pilot
 * `obliq-engineering-core` library (bldc_motor_prop, battery_pack, triggered_timer):
 *  - Git repo initialization, tagging, and native Assert test benches
 *  - Model Builder API handlers (listLibraries, getComponent, addComponentReference,
 *    addConnection by port name, upgradeComponentReference, swapComponentReference,
 *    hydrateComponents)
 *  - External JSON builder bare `externalRef` + port-name wiring + unconnected default input
 *  - Shared segregated C module codegen, native compilation, numerical verification,
 *    `cgen-manifest.json` provenance, and `--strict-clean` enforcement.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { execFileSync } from 'child_process'
import { openStorage, type Storage } from '@/lib/server/storage'
import {
  GitLibraryService,
  directoryComponentLoader,
} from '@/lib/server/libraries/GitLibraryService'
import {
  handleListLibraries,
  handleGetComponent,
  handleAddComponentReference,
  handleUpgradeComponentReference,
  handleSwapComponentReference,
  handleHydrateComponents,
} from '@/app/api/model-builder/handlers/block/component-reference'
import { handleAddConnection } from '@/app/api/model-builder/handlers/connection/write'
import { expandModelFileWithProvenance } from '@/lib/testing/resolveTestTargets'
import { runModelTests } from '@/lib/testing/modelTestRunner'
import { CodeGenerator } from '@/lib/codegen/CodeGenerator'
import { buildCProject } from '@/lib/codegen/cProject'
import { hydrateModelComponents } from '@/lib/externalReferences'
import type { ComponentDocument } from '@/lib/libraries/types'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Obliq Test',
      GIT_AUTHOR_EMAIL: 'test@obliq.local',
      GIT_COMMITTER_NAME: 'Obliq Test',
      GIT_COMMITTER_EMAIL: 'test@obliq.local',
    },
  }).trim()
}

function makeBldcMotorDoc(defaultThrustGain = 10.0): ComponentDocument {
  return {
    schemaVersion: '1.0',
    id: 'bldc_motor_prop',
    name: 'BLDC Motor Prop',
    version: '1.0.0',
    category: 'Propulsion',
    icon: 'M',
    description: 'Parameterized brushless motor and propeller thrust/torque model.',
    blockType: 'subsystem',
    subsystemFunction: 'actuator',
    inputPortSpecs: [
      { name: 'throttle_norm', dataType: 'double', unit: '1', description: 'Normalized throttle [0..1]' },
      { name: 'v_batt_V', dataType: 'double', unit: 'V', defaultValue: '14.8', description: 'Bus voltage' },
    ],
    outputPortSpecs: [
      { name: 'thrust_N', dataType: 'double', unit: 'N', description: 'Propeller thrust' },
      { name: 'torque_Nm', dataType: 'double', unit: 'Nm', description: 'Reaction torque' },
    ],
    parameters: [
      { name: 'k_thrust', dataType: 'double', defaultValue: String(defaultThrustGain) },
      { name: 'k_torque', dataType: 'double', defaultValue: '0.2' },
    ],
    sheets: [
      {
        id: 'motor_main',
        name: 'Main',
        extents: { width: 1000, height: 600 },
        blocks: [
          { id: 'in_thr', type: 'input_port', name: 'throttle_norm', position: { x: 40, y: 100 }, parameters: { portName: 'throttle_norm', dataType: 'double' } },
          { id: 'in_v', type: 'input_port', name: 'v_batt_V', position: { x: 40, y: 220 }, parameters: { portName: 'v_batt_V', dataType: 'double' } },
          { id: 'lim_thr', type: 'limit', name: 'ClampThrottle', position: { x: 200, y: 100 }, parameters: { lowerLimit: 0, upperLimit: 1 } },
          { id: 'eval_thrust', type: 'evaluate', name: 'ThrustEq', position: { x: 400, y: 100 }, parameters: { numInputs: 2, expression: 'in(0) * (in(1) / 14.8) * k_thrust' } },
          { id: 'scale_torque', type: 'scale', name: 'TorqueScale', position: { x: 600, y: 220 }, parameters: { gain: 'k_torque' } },
          { id: 'assert_pos', type: 'assert', name: 'ThrustNonNegative', position: { x: 600, y: 40 }, parameters: { mode: 'range', lower: 0, upper: 500, onFailure: 'record' } },
          { id: 'out_thrust', type: 'output_port', name: 'thrust_N', position: { x: 800, y: 100 }, parameters: { portName: 'thrust_N' } },
          { id: 'out_torque', type: 'output_port', name: 'torque_Nm', position: { x: 800, y: 220 }, parameters: { portName: 'torque_Nm' } },
        ],
        connections: [
          { id: 'w1', sourceBlockId: 'in_thr', sourcePortIndex: 0, targetBlockId: 'lim_thr', targetPortIndex: 0 },
          { id: 'w2', sourceBlockId: 'lim_thr', sourcePortIndex: 0, targetBlockId: 'eval_thrust', targetPortIndex: 0 },
          { id: 'w3', sourceBlockId: 'in_v', sourcePortIndex: 0, targetBlockId: 'eval_thrust', targetPortIndex: 1 },
          { id: 'w4', sourceBlockId: 'eval_thrust', sourcePortIndex: 0, targetBlockId: 'out_thrust', targetPortIndex: 0 },
          { id: 'w5', sourceBlockId: 'eval_thrust', sourcePortIndex: 0, targetBlockId: 'scale_torque', targetPortIndex: 0 },
          { id: 'w6', sourceBlockId: 'scale_torque', sourcePortIndex: 0, targetBlockId: 'out_torque', targetPortIndex: 0 },
          { id: 'w7', sourceBlockId: 'eval_thrust', sourcePortIndex: 0, targetBlockId: 'assert_pos', targetPortIndex: 0 },
        ],
      },
    ],
  }
}

function makeBatteryPackDoc(): ComponentDocument {
  return {
    schemaVersion: '1.0',
    id: 'battery_pack',
    name: 'Battery Pack',
    version: '1.0.0',
    category: 'Power',
    icon: 'B',
    description: 'Ohmic battery terminal voltage model.',
    blockType: 'subsystem',
    subsystemFunction: 'plant',
    inputPortSpecs: [
      { name: 'current_A', dataType: 'double', unit: 'A', defaultValue: '0.0', description: 'Load current' },
    ],
    outputPortSpecs: [
      { name: 'v_term_V', dataType: 'double', unit: 'V', description: 'Terminal voltage' },
    ],
    parameters: [
      { name: 'v_oc_V', dataType: 'double', defaultValue: '14.8' },
      { name: 'r_int_ohm', dataType: 'double', defaultValue: '0.04' },
    ],
    sheets: [
      {
        id: 'batt_main',
        name: 'Main',
        extents: { width: 800, height: 400 },
        blocks: [
          { id: 'in_i', type: 'input_port', name: 'current_A', position: { x: 40, y: 120 }, parameters: { portName: 'current_A', dataType: 'double' } },
          { id: 'eval_v', type: 'evaluate', name: 'TerminalV', position: { x: 300, y: 120 }, parameters: { numInputs: 1, expression: 'v_oc_V - in(0) * r_int_ohm' } },
          { id: 'out_v', type: 'output_port', name: 'v_term_V', position: { x: 560, y: 120 }, parameters: { portName: 'v_term_V' } },
        ],
        connections: [
          { id: 'bw1', sourceBlockId: 'in_i', sourcePortIndex: 0, targetBlockId: 'eval_v', targetPortIndex: 0 },
          { id: 'bw2', sourceBlockId: 'eval_v', sourcePortIndex: 0, targetBlockId: 'out_v', targetPortIndex: 0 },
        ],
      },
    ],
  }
}

function makeTriggeredTimerDoc(): ComponentDocument {
  return {
    schemaVersion: '1.0',
    id: 'triggered_timer',
    name: 'Triggered Timer',
    version: '1.0.0',
    category: 'Control',
    icon: 'T',
    description: 'Outputs 1.0 when input time plus optional bias exceeds t_trig_s, with private store.',
    blockType: 'subsystem',
    subsystemFunction: 'controller',
    inputPortSpecs: [
      { name: 'time_s', dataType: 'double', unit: 's' },
      { name: 'bias_s', dataType: 'double', unit: 's', defaultValue: '0.0' },
    ],
    outputPortSpecs: [
      { name: 'active', dataType: 'double', unit: '1' },
    ],
    parameters: [
      { name: 't_trig_s', dataType: 'double', defaultValue: '0.5' },
    ],
    dataStores: [
      { name: 'last_sum_s', dataType: 'double', initialValue: '0.0' },
    ],
    sheets: [
      {
        id: 'timer_main',
        name: 'Main',
        extents: { width: 900, height: 500 },
        blocks: [
          { id: 'in_t', type: 'input_port', name: 'time_s', position: { x: 40, y: 100 }, parameters: { portName: 'time_s', dataType: 'double' } },
          { id: 'in_b', type: 'input_port', name: 'bias_s', position: { x: 40, y: 200 }, parameters: { portName: 'bias_s', dataType: 'double' } },
          { id: 'sum_tb', type: 'sum', name: 'SumTime', position: { x: 220, y: 140 }, parameters: { numInputs: 2, signs: '++' } },
          { id: 'ds_w', type: 'data_store_write', name: 'WriteLast', position: { x: 420, y: 60 }, parameters: { storeName: 'last_sum_s' } },
          { id: 'eval_act', type: 'evaluate', name: 'CheckTrig', position: { x: 440, y: 180 }, parameters: { numInputs: 1, expression: 'in(0) >= t_trig_s ? 1.0 : 0.0' } },
          { id: 'out_act', type: 'output_port', name: 'active', position: { x: 680, y: 180 }, parameters: { portName: 'active' } },
        ],
        connections: [
          { id: 'tw1', sourceBlockId: 'in_t', sourcePortIndex: 0, targetBlockId: 'sum_tb', targetPortIndex: 0 },
          { id: 'tw2', sourceBlockId: 'in_b', sourcePortIndex: 0, targetBlockId: 'sum_tb', targetPortIndex: 1 },
          { id: 'tw3', sourceBlockId: 'sum_tb', sourcePortIndex: 0, targetBlockId: 'ds_w', targetPortIndex: 0 },
          { id: 'tw4', sourceBlockId: 'sum_tb', sourcePortIndex: 0, targetBlockId: 'eval_act', targetPortIndex: 0 },
          { id: 'tw5', sourceBlockId: 'eval_act', sourcePortIndex: 0, targetBlockId: 'out_act', targetPortIndex: 0 },
        ],
      },
    ],
  }
}

describe('Component Libraries E2E: pilot obliq-engineering-core, API, CLI, and native C', () => {
  let tmpDir: string
  let libDir: string
  let storage: Storage
  let service: GitLibraryService
  let commitV1: string
  let commitV2: string

  const ctx = (body: any, searchParams?: Record<string, string>) => ({
    storage,
    body,
    searchParams: new URLSearchParams(searchParams || {}),
    userId: 'test-user',
    token: '',
    startTime: 0,
  }) as any

  const call = async (fn: (c: any) => Promise<any>, body: any, searchParams?: Record<string, string>) => {
    const res = await fn(ctx(body, searchParams))
    return { status: res.status, json: await res.json() }
  }

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-pilot-e2e-'))
    libDir = path.join(tmpDir, 'obliq-engineering-core')
    storage = openStorage(path.join(tmpDir, 'home'), { referenceModelsDir: null, autoDiscoverLibraries: false })
    service = new GitLibraryService(storage)

    // 1. Initialize pilot library git repo (also links it into storage)
    service.initLocalLibrary({
      dirPath: libDir,
      id: 'obliq-engineering-core',
      name: 'Obliq Engineering Core',
      description: 'Pilot engineering components for propulsion, power, and timing.',
      gitInit: true,
    })

    // Configure local git identity for commits inside temp repo
    git(libDir, ['config', 'user.name', 'Obliq Test'])
    git(libDir, ['config', 'user.email', 'test@obliq.local'])

    // Save 3 pilot components
    service.saveComponent('obliq-engineering-core', makeBldcMotorDoc(10.0), '# BLDC Motor Prop\nThrust = throttle * (V/14.8) * k_thrust.\n')
    service.saveComponent('obliq-engineering-core', makeBatteryPackDoc(), '# Battery Pack\nV_term = V_oc - I * R_int.\n')
    service.saveComponent('obliq-engineering-core', makeTriggeredTimerDoc(), '# Triggered Timer\nFires when time_s + bias_s >= t_trig_s.\n')

    // Write native Assert test bench for bldc_motor_prop using port-name wiring
    const motorBenchDir = path.join(libDir, 'components', 'bldc_motor_prop', 'tests')
    fs.mkdirSync(motorBenchDir, { recursive: true })
    fs.writeFileSync(
      path.join(motorBenchDir, 'nominal_thrust.json'),
      JSON.stringify(
        {
          version: '2.3',
          metadata: { created: new Date().toISOString(), description: 'Nominal motor thrust test' },
          globalSettings: { simulationTimeStep: 0.05, simulationDuration: 0.2, integrationAlgorithm: 'rk4' },
          sheets: [
            {
              id: 'main',
              name: 'Main',
              extents: { width: 1000, height: 600 },
              blocks: [
                { id: 'thr', type: 'source', name: 'Throttle', position: { x: 40, y: 100 }, parameters: { signalType: 'constant', value: 0.5, dataType: 'double' } },
                {
                  id: 'dut',
                  type: 'subsystem',
                  name: 'MotorDUT',
                  position: { x: 300, y: 100 },
                  parameters: {
                    externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'bldc_motor_prop', ref: 'HEAD' },
                  },
                },
                { id: 'chk_t', type: 'assert', name: 'ThrustIs5N', position: { x: 600, y: 100 }, parameters: { mode: 'range', lower: 4.99, upper: 5.01, onFailure: 'record' } },
                { id: 'chk_q', type: 'assert', name: 'TorqueIs1Nm', position: { x: 600, y: 200 }, parameters: { mode: 'range', lower: 0.99, upper: 1.01, onFailure: 'record' } },
              ],
              connections: [
                { id: 'c1', sourceBlockId: 'thr', sourcePortIndex: 0, targetBlockId: 'dut', targetPortName: 'throttle_norm' },
                { id: 'c2', sourceBlockId: 'dut', sourcePortName: 'thrust_N', targetBlockId: 'chk_t', targetPortIndex: 0 },
                { id: 'c3', sourceBlockId: 'dut', sourcePortName: 'torque_Nm', targetBlockId: 'chk_q', targetPortIndex: 0 },
              ],
            },
          ],
        },
        null,
        2
      )
    )

    // Write native Assert test bench for battery_pack
    const battBenchDir = path.join(libDir, 'components', 'battery_pack', 'tests')
    fs.mkdirSync(battBenchDir, { recursive: true })
    fs.writeFileSync(
      path.join(battBenchDir, 'voltage_sag.json'),
      JSON.stringify(
        {
          version: '2.3',
          metadata: { created: new Date().toISOString(), description: 'Battery voltage sag test' },
          globalSettings: { simulationTimeStep: 0.05, simulationDuration: 0.2, integrationAlgorithm: 'rk4' },
          sheets: [
            {
              id: 'main',
              name: 'Main',
              extents: { width: 1000, height: 600 },
              blocks: [
                { id: 'load', type: 'source', name: 'LoadCurrent', position: { x: 40, y: 100 }, parameters: { signalType: 'constant', value: 20.0, dataType: 'double' } },
                {
                  id: 'dut',
                  type: 'subsystem',
                  name: 'BattDUT',
                  position: { x: 300, y: 100 },
                  parameters: {
                    externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'battery_pack', ref: 'HEAD' },
                  },
                },
                // 14.8 - 20 * 0.04 = 14.0 V
                { id: 'chk_v', type: 'assert', name: 'SagTo14V', position: { x: 600, y: 100 }, parameters: { mode: 'range', lower: 13.99, upper: 14.01, onFailure: 'record' } },
              ],
              connections: [
                { id: 'c1', sourceBlockId: 'load', sourcePortIndex: 0, targetBlockId: 'dut', targetPortName: 'current_A' },
                { id: 'c2', sourceBlockId: 'dut', sourcePortName: 'v_term_V', targetBlockId: 'chk_v', targetPortIndex: 0 },
              ],
            },
          ],
        },
        null,
        2
      )
    )

    git(libDir, ['add', '.'])
    git(libDir, ['commit', '-m', 'Add pilot engineering components and test benches'])
    git(libDir, ['tag', 'v1.0.0'])
    commitV1 = git(libDir, ['rev-parse', 'HEAD'])

    // Release v1.1.0 updating default k_thrust to 12.0
    service.saveComponent('obliq-engineering-core', makeBldcMotorDoc(12.0))
    git(libDir, ['add', '.'])
    git(libDir, ['commit', '-m', 'Bump default motor thrust gain to 12.0'])
    git(libDir, ['tag', 'v1.1.0'])
    commitV2 = git(libDir, ['rev-parse', 'HEAD'])
  })

  afterAll(() => {
    storage.db.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  test('runs native Assert test benches for pilot library components (including embedded segregated Asserts)', () => {
    const motorTests = service.listComponentTestFiles('obliq-engineering-core', 'bldc_motor_prop')
    const battTests = service.listComponentTestFiles('obliq-engineering-core', 'battery_pack')
    expect(motorTests).toHaveLength(1)
    expect(battTests).toHaveLength(1)

    // Run battery_pack test bench (14.8 - 20 * 0.04 = 14.0 V)
    const battBenchJson = JSON.parse(fs.readFileSync(battTests[0].filePath, 'utf-8'))
    const battExpanded = expandModelFileWithProvenance(battBenchJson, battTests[0].filePath, 'battery_pack/voltage_sag', {
      home: path.join(tmpDir, 'home'),
      libraryPaths: [libDir],
      strictClean: true,
    })
    const battReport = runModelTests({ name: 'battery_pack/voltage_sag', data: battExpanded.data })
    if (battReport.status !== 'passed') console.error('battReport error:', battReport.error, battReport.asserts)
    expect(battReport.status).toBe('passed')
    expect(battReport.asserts).toHaveLength(1)
    expect(battReport.asserts[0].status).toBe('passed')

    // Run bldc_motor_prop test bench pinned at v1.0.0 (k_thrust=10 -> 0.5*10=5N, plus embedded ThrustNonNegative Assert!)
    const motorBenchData = JSON.parse(fs.readFileSync(motorTests[0].filePath, 'utf-8'))
    motorBenchData.sheets[0].blocks[1].parameters.externalRef.ref = 'v1.0.0'
    const motorBenchV1Path = path.join(tmpDir, 'motor_bench_v1.json')
    fs.writeFileSync(motorBenchV1Path, JSON.stringify(motorBenchData, null, 2))

    const motorExpanded = expandModelFileWithProvenance(motorBenchData, motorBenchV1Path, 'bldc_motor_prop/nominal_thrust', {
      home: path.join(tmpDir, 'home'),
      libraryPaths: [libDir],
      strictClean: true,
    })
    const motorReport = runModelTests({ name: 'bldc_motor_prop/nominal_thrust', data: motorExpanded.data })
    if (motorReport.status !== 'passed') console.error('motorReport error:', motorReport.error, motorReport.asserts)
    expect(motorReport.status).toBe('passed')
    // 2 top-level asserts (ThrustIs5N, TorqueIs1Nm) + 1 segregated assert inside bldc_motor_prop (ThrustNonNegative)
    expect(motorReport.asserts.length).toBe(3)
    expect(motorReport.asserts.every((a) => a.status === 'passed')).toBe(true)
  })

  test('Model Builder API supports listLibraries, getComponent, addComponentReference, port-name addConnection, upgrade, swap, and hydrate', async () => {
    const listRes = await call(handleListLibraries, {}, { includeComponents: '1' })
    expect(listRes.status).toBe(200)
    expect(listRes.json.data.libraries.some((l: any) => l.id === 'obliq-engineering-core')).toBe(true)

    const getRes = await call(handleGetComponent, {}, {
      libraryId: 'obliq-engineering-core',
      componentId: 'bldc_motor_prop',
      ref: 'v1.0.0',
    })
    expect(getRes.status).toBe(200)
    expect(getRes.json.data.component.commit).toBe(commitV1)

    // Create a host model
    const hostId = storage.models.create({
      name: 'APIHostModel',
      data: {
        version: '2.3',
        metadata: { created: new Date().toISOString() },
        globalSettings: { simulationTimeStep: 0.01, simulationDuration: 1.0, integrationAlgorithm: 'rk4' },
        sheets: [
          {
            id: 'main',
            name: 'Main',
            extents: { width: 1000, height: 600 },
            blocks: [
              { id: 'src_thr', type: 'source', name: 'Throttle', position: { x: 40, y: 100 }, parameters: { signalType: 'constant', value: 0.5, dataType: 'double' } },
              { id: 'out_f', type: 'output_port', name: 'ThrustOut', position: { x: 700, y: 100 }, parameters: { portName: 'ThrustOut' } },
            ],
            connections: [],
          },
        ],
      } as any,
    }).id

    // Add component pinned at v1.0.0
    const addRes = await call(handleAddComponentReference, {
      modelId: hostId,
      sheetId: 'main',
      libraryId: 'obliq-engineering-core',
      componentId: 'bldc_motor_prop',
      ref: 'v1.0.0',
      name: 'Motor_FL',
      position: { x: 300, y: 100 },
    })
    expect(addRes.status).toBe(201)
    const motorBlockId = addRes.json.data.block.id

    // Wire by port name using handleAddConnection
    const wireIn = await call(handleAddConnection, {
      modelId: hostId,
      sheetId: 'main',
      sourceBlockId: 'src_thr',
      sourcePortIndex: 0,
      targetBlockId: motorBlockId,
      targetPortName: 'throttle_norm',
    })
    expect(wireIn.status).toBe(201)
    expect(wireIn.json.data.connection.targetPortIndex).toBe(0)
    expect(wireIn.json.data.connection.targetPortName).toBe('throttle_norm')

    const wireOut = await call(handleAddConnection, {
      modelId: hostId,
      sheetId: 'main',
      sourceBlockId: motorBlockId,
      sourcePortName: 'thrust_N',
      targetBlockId: 'out_f',
      targetPortIndex: 0,
    })
    expect(wireOut.status).toBe(201)
    expect(wireOut.json.data.connection.sourcePortIndex).toBe(0)
    expect(wireOut.json.data.connection.sourcePortName).toBe('thrust_N')

    // Upgrade Motor_FL from v1.0.0 to v1.1.0
    const upgRes = await call(handleUpgradeComponentReference, {
      modelId: hostId,
      libraryId: 'obliq-engineering-core',
      componentId: 'bldc_motor_prop',
      targetRef: 'v1.1.0',
      blockId: motorBlockId,
    })
    expect(upgRes.status).toBe(200)
    expect(upgRes.json.data.upgradedBlockIds).toEqual([motorBlockId])
    expect(upgRes.json.data.commit).toBe(commitV2)

    // Hydrate components
    const hydRes = await call(handleHydrateComponents, { modelId: hostId })
    expect(hydRes.status).toBe(200)
    expect(hydRes.json.data.hydratedCount).toBeGreaterThanOrEqual(1)

    // Swap Motor_FL to battery_pack (dropping incompatible wires)
    const swapRes = await call(handleSwapComponentReference, {
      modelId: hostId,
      sheetId: 'main',
      blockId: motorBlockId,
      libraryId: 'obliq-engineering-core',
      componentId: 'battery_pack',
      ref: 'v1.1.0',
      dropMissingWires: true,
    })
    expect(swapRes.status).toBe(200)
    expect(swapRes.json.data.ports).toEqual({ inputs: ['current_A'], outputs: ['v_term_V'] })
    const savedHost = storage.models.readCurrent(hostId).data as any
    const swappedBlock = savedHost.sheets[0].blocks.find((b: any) => b.id === motorBlockId)
    expect(swappedBlock.parameters.externalRef.componentId).toBe('battery_pack')
  })

  test('External JSON builder bare externalRef quadrotor compiles to shared segregated C, records provenance, and enforces --strict-clean', () => {
    // Minimal bare JSON model as emitted by an external Python/TS model builder:
    // 4 bldc_motor_prop instances + 1 battery_pack + 1 triggered_timer, wired by port names!
    const quadModelPath = path.join(tmpDir, 'quadrotor_bare.json')
    const quadModel = {
      version: '2.3',
      metadata: { created: new Date().toISOString(), description: 'Bare externalRef quadrotor' },
      globalSettings: { simulationTimeStep: 0.1, simulationDuration: 0.5, integrationAlgorithm: 'rk4' },
      sheets: [
        {
          id: 'main',
          name: 'Main',
          extents: { width: 1200, height: 800 },
          blocks: [
            { id: 'in_thr', type: 'input_port', name: 'throttle_in', position: { x: 20, y: 100 }, parameters: { portName: 'throttle_in', dataType: 'double' } },
            { id: 'in_cur', type: 'input_port', name: 'current_in_A', position: { x: 20, y: 300 }, parameters: { portName: 'current_in_A', dataType: 'double' } },
            { id: 'in_time', type: 'input_port', name: 'time_in_s', position: { x: 20, y: 460 }, parameters: { portName: 'time_in_s', dataType: 'double' } },
            {
              id: 'batt',
              type: 'subsystem',
              name: 'Battery',
              position: { x: 220, y: 300 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'battery_pack', ref: 'v1.1.0' },
              },
            },
            {
              id: 'm_fl',
              type: 'subsystem',
              name: 'Motor_FL',
              position: { x: 500, y: 60 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'bldc_motor_prop', ref: 'v1.1.0' },
                parameters: [{ name: 'k_thrust', dataType: 'double', defaultValue: '10.0' }],
              },
            },
            {
              id: 'm_fr',
              type: 'subsystem',
              name: 'Motor_FR',
              position: { x: 500, y: 180 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'bldc_motor_prop', ref: 'v1.1.0' },
                parameters: [{ name: 'k_thrust', dataType: 'double', defaultValue: '12.0' }],
              },
            },
            {
              id: 'm_rl',
              type: 'subsystem',
              name: 'Motor_RL',
              position: { x: 500, y: 300 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'bldc_motor_prop', ref: 'v1.1.0' },
                parameters: [{ name: 'k_thrust', dataType: 'double', defaultValue: '14.0' }],
              },
            },
            {
              id: 'm_rr',
              type: 'subsystem',
              name: 'Motor_RR',
              position: { x: 500, y: 420 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'bldc_motor_prop', ref: 'v1.1.0' },
                parameters: [{ name: 'k_thrust', dataType: 'double', defaultValue: '16.0' }],
              },
            },
            {
              id: 'timer',
              type: 'subsystem',
              name: 'StageTimer',
              position: { x: 500, y: 560 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'triggered_timer', ref: 'v1.1.0' },
                parameters: [{ name: 't_trig_s', dataType: 'double', defaultValue: '0.25' }],
              },
            },
            { id: 'sum_thrust', type: 'sum', name: 'TotalThrust', position: { x: 800, y: 200 }, parameters: { numInputs: 4, signs: '++++' } },
            { id: 'out_total', type: 'output_port', name: 'total_thrust_N', position: { x: 1000, y: 200 }, parameters: { portName: 'total_thrust_N' } },
            { id: 'out_vbatt', type: 'output_port', name: 'v_batt_out_V', position: { x: 1000, y: 360 }, parameters: { portName: 'v_batt_out_V' } },
            { id: 'out_active', type: 'output_port', name: 'timer_active', position: { x: 1000, y: 560 }, parameters: { portName: 'timer_active' } },
          ],
          connections: [
            { id: 'q1', sourceBlockId: 'in_cur', sourcePortIndex: 0, targetBlockId: 'batt', targetPortName: 'current_A' },
            { id: 'q2', sourceBlockId: 'batt', sourcePortName: 'v_term_V', targetBlockId: 'out_vbatt', targetPortIndex: 0 },
            // Wire throttle + battery voltage into all 4 motors by port name
            ...['m_fl', 'm_fr', 'm_rl', 'm_rr'].flatMap((mid, idx) => [
              { id: `qt_${idx}`, sourceBlockId: 'in_thr', sourcePortIndex: 0, targetBlockId: mid, targetPortName: 'throttle_norm' },
              { id: `qv_${idx}`, sourceBlockId: 'batt', sourcePortName: 'v_term_V', targetBlockId: mid, targetPortName: 'v_batt_V' },
              { id: `qf_${idx}`, sourceBlockId: mid, sourcePortName: 'thrust_N', targetBlockId: 'sum_thrust', targetPortIndex: idx },
            ]),
            { id: 'q_sum', sourceBlockId: 'sum_thrust', sourcePortIndex: 0, targetBlockId: 'out_total', targetPortIndex: 0 },
            // Leave StageTimer.bias_s UNCONNECTED so its defaultValue (0.0) is used!
            { id: 'q_tm1', sourceBlockId: 'in_time', sourcePortIndex: 0, targetBlockId: 'timer', targetPortName: 'time_s' },
            { id: 'q_tm2', sourceBlockId: 'timer', sourcePortName: 'active', targetBlockId: 'out_active', targetPortIndex: 0 },
          ],
        },
      ],
    }

    fs.writeFileSync(quadModelPath, JSON.stringify(quadModel, null, 2))

    // Hydrate snapshots into model file and confirm componentSnapshots are deduplicated (3 snapshots for 6 blocks!)
    const hydrated = hydrateModelComponents(quadModel as any, directoryComponentLoader([libDir]))
    expect(Object.keys(hydrated.data.componentSnapshots || {})).toHaveLength(3)

    // Expand for C generation with strictClean: true
    const expanded = expandModelFileWithProvenance(quadModel as any, quadModelPath, 'quadrotor_bare', {
      home: path.join(tmpDir, 'home'),
      libraryPaths: [libDir],
      strictClean: true,
    })
    expect(expanded.hasDirtyComponents).toBe(false)
    expect(expanded.componentProvenance).toHaveLength(3)

    const motorProv = expanded.componentProvenance.find((p) => p.componentId === 'bldc_motor_prop')!
    expect(motorProv).toBeDefined()
    expect(motorProv.commit).toBe(commitV2)
    expect(motorProv.dirty).toBe(false)
    expect(motorProv.instances.sort()).toEqual(['Motor_FL', 'Motor_FR', 'Motor_RL', 'Motor_RR'])

    // Generate C project + manifest
    const gen = new CodeGenerator({ modelName: 'quadrotor_bare', asserts: true }).generate(
      expanded.data.sheets as any,
      expanded.data.parameters || [],
      expanded.data.dataStores || []
    )
    const projectFiles = buildCProject({
      displayName: 'quadrotor_bare',
      result: gen,
      dt: 0.1,
      source: 'quadrotor_bare.json',
      components: expanded.componentProvenance,
      hasDirtyComponents: expanded.hasDirtyComponents,
      generator: { version: 'test', commit: null, dirty: false },
    })

    // Check cgen-manifest.json provenance
    const manifest = JSON.parse(projectFiles['cgen-manifest.json'])
    expect(manifest.hasDirtyComponents).toBe(false)
    expect(manifest.components).toHaveLength(3)
    expect(manifest.components.find((c: any) => c.componentId === 'bldc_motor_prop').instances).toHaveLength(4)

    // Compile all generated C files natively and execute a numerical check!
    const buildDir = path.join(tmpDir, 'c_build')
    fs.mkdirSync(buildDir, { recursive: true })
    const cSources: string[] = []
    for (const [relPath, content] of Object.entries(projectFiles)) {
      if (relPath.endsWith('.h') || relPath.endsWith('.c')) {
        if (relPath === 'smoke_main.c') continue
        const full = path.join(buildDir, relPath)
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, content)
        if (relPath.endsWith('.c')) cSources.push(full)
      }
    }

    const harnessPath = path.join(buildDir, 'test_harness.c')
    fs.writeFileSync(
      harnessPath,
      `#include <stdio.h>
#include <math.h>
#include "quadrotor_bare.h"

int main(void) {
  quadrotor_bare_t m;
  quadrotor_bare_init(&m, 0.1);
  m.inputs.throttle_in = 0.5;
  m.inputs.current_in_A = 0.0;   // v_term = 14.8V -> scale = 1.0
  m.inputs.time_in_s = 0.3;      // 0.3 + 0.0 >= 0.25 -> active = 1.0
  quadrotor_bare_step(&m);
  // Total thrust = 0.5 * (10 + 12 + 14 + 16) = 26.0 N
  printf("%.4f %.4f %.4f %d\\n",
    m.outputs.total_thrust_N,
    m.outputs.v_batt_out_V,
    m.outputs.timer_active,
    quadrotor_bare_assert_count());
  if (fabs(m.outputs.total_thrust_N - 26.0) > 1e-6) return 1;
  if (fabs(m.outputs.v_batt_out_V - 14.8) > 1e-6) return 2;
  if (fabs(m.outputs.timer_active - 1.0) > 1e-6) return 3;
  // 4 segregated motor instances each contain ThrustNonNegative assert -> 4 asserts total!
  if (quadrotor_bare_assert_count() != 4) return 4;
  return 0;
}
`
    )
    const binPath = path.join(buildDir, 'test_harness')
    execFileSync(
      process.env.CC || 'cc',
      ['-std=c99', '-Wall', '-Wextra', '-I', buildDir, ...cSources, harnessPath, '-lm', '-o', binPath],
      { stdio: 'pipe' }
    )
    const out = execFileSync(binPath, { encoding: 'utf-8' }).trim()
    expect(out).toBe('26.0000 14.8000 1.0000 4')

    // Verify --strict-clean rejects uncommitted dirty edits!
    const dirtyModelPath = path.join(tmpDir, 'quadrotor_dirty.json')
    const dirtyModel = JSON.parse(JSON.stringify(quadModel))
    dirtyModel.sheets[0].blocks[4].parameters.externalRef.ref = 'HEAD'
    fs.writeFileSync(dirtyModelPath, JSON.stringify(dirtyModel, null, 2))

    // Make an uncommitted edit to bldc_motor_prop in libDir
    const motorFile = path.join(libDir, 'components', 'bldc_motor_prop', 'component.json')
    const origContent = fs.readFileSync(motorFile, 'utf-8')
    try {
      const modified = origContent.replace('"12"', '"13.5"')
      expect(modified).not.toBe(origContent)
      fs.writeFileSync(motorFile, modified)
      const dirtyLoaderModel = JSON.parse(JSON.stringify(quadModel))
      dirtyLoaderModel.sheets[0].blocks[4].parameters.externalRef.ref = 'local'
      const dirtyPath2 = path.join(tmpDir, 'quadrotor_dirty2.json')
      fs.writeFileSync(dirtyPath2, JSON.stringify(dirtyLoaderModel, null, 2))
      expect(() =>
        expandModelFileWithProvenance(dirtyLoaderModel as any, dirtyPath2, 'quadrotor_dirty', {
          home: path.join(tmpDir, 'home'),
          libraryPaths: [libDir],
          strictClean: true,
        })
      ).toThrow(/dirty|uncommitted|strict-clean/i)
    } finally {
      fs.writeFileSync(motorFile, origContent)
    }
  })
})

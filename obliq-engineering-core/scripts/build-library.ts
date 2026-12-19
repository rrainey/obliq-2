// scripts/build-library.ts
//
// Reproducible generator for the `obliq-engineering-core` component library.
// Builds all 5 ANSI/AIAA R-004-1992 components, their READMEs, native Assert
// test benches, and an integrated 5-component example model.
//
// Run from the obliq-2 directory (so tsx resolves cleanly):
//   npx tsx obliq-engineering-core/scripts/build-library.ts

import * as fs from 'fs'
import * as path from 'path'

const LIB_ROOT = path.resolve(__dirname, '..')
const LIB_ID = 'obliq-engineering-core'
const RAD_TO_DEG = 180 / Math.PI
const DEG_TO_RAD = Math.PI / 180

// ---------------------------------------------------------------------------
// Minimal pure-JS sheet builder for crisp, valid obliq-2 JSON
// ---------------------------------------------------------------------------

interface BlockSpec {
  id: string
  type: string
  name: string
  position: { x: number; y: number }
  parameters: Record<string, any>
  inputs?: string[]
  outputs?: string[]
}

interface WireSpec {
  id: string
  sourceBlockId: string
  sourcePortIndex?: number
  sourcePortName?: string
  targetBlockId: string
  targetPortIndex?: number
  targetPortName?: string
}

interface SheetSpec {
  id: string
  name: string
  blocks: BlockSpec[]
  connections: WireSpec[]
  extents: { width: number; height: number }
}

class SheetBuilder {
  blocks: BlockSpec[] = []
  connections: WireSpec[] = []
  private nextWire = 1
  private nextX = 80
  private nextY = 80

  constructor(public id: string, public name: string) {}

  add(type: string, name: string, parameters: Record<string, any> = {}, id?: string): BlockSpec {
    const blk: BlockSpec = {
      id: id || `${this.id}_${name.replace(/[^a-zA-Z0-9_]/g, '_')}_${this.blocks.length + 1}`,
      type,
      name,
      position: { x: this.nextX, y: this.nextY },
      parameters,
    }
    this.nextX += 160
    if (this.nextX > 1100) {
      this.nextX = 80
      this.nextY += 120
    }
    this.blocks.push(blk)
    return blk
  }

  input(portName: string, dataType: string, defaultValue?: string): BlockSpec {
    return this.add('input_port', portName, {
      portName,
      dataType,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    })
  }

  output(portName: string, source: BlockSpec, srcPort = 0): BlockSpec {
    const out = this.add('output_port', portName, { portName })
    this.wire(source, out, 0, srcPort)
    return out
  }

  constant(name: string, value: any, dataType = 'double'): BlockSpec {
    return this.add('source', name, { signalType: 'constant', value, dataType })
  }

  paramSource(name: string, parameterName: string, dataType = 'double'): BlockSpec {
    return this.add('source', name, {
      signalType: 'constant',
      useParameter: true,
      parameterName,
      dataType,
    })
  }

  componentRef(
    name: string,
    componentId: string,
    ref = 'local',
    instanceParams: Array<{ name: string; dataType: string; defaultValue: string }> = []
  ): BlockSpec {
    return this.add('subsystem', name, {
      codeGenStrategy: 'segregated_atomic',
      showPortNames: true,
      externalRef: {
        kind: 'library',
        libraryId: LIB_ID,
        componentId,
        ref,
      },
      ...(instanceParams.length > 0 ? { parameters: instanceParams } : {}),
    })
  }

  wire(
    src: BlockSpec,
    tgt: BlockSpec,
    tgtPort: number | string = 0,
    srcPort: number | string = 0
  ): WireSpec {
    const w: WireSpec = {
      id: `w_${this.id}_${this.nextWire++}`,
      sourceBlockId: src.id,
      ...(typeof srcPort === 'string' ? { sourcePortName: srcPort } : { sourcePortIndex: srcPort }),
      targetBlockId: tgt.id,
      ...(typeof tgtPort === 'string' ? { targetPortName: tgtPort } : { targetPortIndex: tgtPort }),
    }
    this.connections.push(w)
    return w
  }

  assertRange(name: string, source: BlockSpec, lower: number, upper: number, srcPort: number | string = 0): BlockSpec {
    const a = this.add('assert', name, { mode: 'range', lower, upper, onFailure: 'record' })
    this.wire(source, a, 0, srcPort)
    return a
  }

  build(): SheetSpec {
    return {
      id: this.id,
      name: this.name,
      blocks: this.blocks,
      connections: this.connections,
      extents: { width: 1400, height: 900 },
    }
  }
}

// ---------------------------------------------------------------------------
// Independent analytical reference math (ANSI/AIAA R-004-1992 ZYX passive)
// ---------------------------------------------------------------------------

function eulerToQuatRef(phi: number, theta: number, psi: number): [number, number, number, number] {
  const cp = Math.cos(phi * 0.5), sp = Math.sin(phi * 0.5)
  const ct = Math.cos(theta * 0.5), st = Math.sin(theta * 0.5)
  const cy = Math.cos(psi * 0.5), sy = Math.sin(psi * 0.5)
  return [
    cp * ct * cy + sp * st * sy,
    sp * ct * cy - cp * st * sy,
    cp * st * cy + sp * ct * sy,
    cp * ct * sy - sp * st * cy,
  ]
}

function eulerToDcmRef(phi: number, theta: number, psi: number): number[][] {
  const cp = Math.cos(phi), sp = Math.sin(phi)
  const ct = Math.cos(theta), st = Math.sin(theta)
  const cy = Math.cos(psi), sy = Math.sin(psi)
  return [
    [ct * cy, ct * sy, -st],
    [sp * st * cy - cp * sy, sp * st * sy + cp * cy, sp * ct],
    [cp * st * cy + sp * sy, cp * st * sy - sp * cy, cp * ct],
  ]
}

function matVec3(M: number[][], v: number[]): [number, number, number] {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ]
}

function addSafeQuatNormalize(s: SheetBuilder, qIn: BlockSpec, prefix = 'Quat'): BlockSpec {
  const qNorm = s.add('mag', `${prefix}Norm`)
  s.wire(qIn, qNorm)
  const safeNorm = s.add('evaluate', `${prefix}SafeNorm`, {
    numInputs: 1,
    expression: 'in(0) > 1.0e-12 ? in(0) : 1.0',
  })
  s.wire(qNorm, safeNorm)
  const qUnit = s.add('divide', `${prefix}Unit`)
  s.wire(qIn, qUnit, 0)
  s.wire(safeNorm, qUnit, 1)
  return qUnit
}

// ---------------------------------------------------------------------------
// Component 1: ned_quat_to_dcm
// ---------------------------------------------------------------------------

function buildNedQuatToDcm() {
  const s = new SheetBuilder('ned_quat_to_dcm_main', 'NED Quat to DCM')
  const qIn = s.input('quat_nb', 'double[4][1]')
  const qUnit = addSafeQuatNormalize(s, qIn)
  const dcm = s.add('orientation_conversion', 'QuatToDCM', { conversionType: 'quat_to_dcm' })
  s.wire(qUnit, dcm)
  s.output('dcm_nb', dcm)

  const doc = {
    schemaVersion: '1.0',
    id: 'ned_quat_to_dcm',
    name: 'NED Quat to DCM',
    version: '0.1.0',
    category: 'Transforms',
    icon: 'q→C',
    description:
      'Normalizes a scalar-first NED-to-Body quaternion and converts it to the ANSI/AIAA R-004-1992 direction cosine matrix C_{B/N}.',
    blockType: 'subsystem',
    subsystemFunction: 'other',
    inputPortSpecs: [
      {
        name: 'quat_nb',
        dataType: 'double[4][1]',
        unit: '1',
        description: 'Scalar-first NED-to-Body quaternion [q0, q1, q2, q3]^T',
      },
    ],
    outputPortSpecs: [
      {
        name: 'dcm_nb',
        dataType: 'double[3][3]',
        unit: '1',
        description: 'Passive NED-to-Body DCM C_{B/N} (v_B = C_{B/N} * v_N)',
      },
    ],
    parameters: [],
    dataStores: [],
    sheets: [s.build()],
    tests: [
      {
        id: 'orthogonality_and_vectors',
        name: 'Orthogonality, Determinant, and Physical Axis Vectors',
        path: 'tests/orthogonality_and_vectors.json',
      },
    ],
  }

  const readme = `# NED Quat to DCM (\`ned_quat_to_dcm\`)

Converts a scalar-first unit quaternion $q_{B/N} = [q_0, q_1, q_2, q_3]^T$ (\`double[4][1]\`) to the passive **ANSI/AIAA R-004-1992** NED-to-Body direction cosine matrix $C_{B/N}$ (\`double[3][3]\`).

## Behavior

1. Normalizes the input quaternion ($q_n = q / \\max(\\|q\\|, 10^{-12})$) so slightly drifted or non-unit inputs still yield an orthogonal matrix ($C_{B/N}^T C_{B/N} = I$, $\\det(C_{B/N}) = +1$).
2. Transforms NED vectors into Body axes via $\\mathbf{v}_B = C_{B/N}\\,\\mathbf{v}_N$.

## Ports

| Direction | Name | Type | Unit | Description |
|---|---|---|---|---|
| Input | \`quat_nb\` | \`double[4][1]\` | 1 | Scalar-first NED-to-Body quaternion |
| Output | \`dcm_nb\` | \`double[3][3]\` | 1 | Passive NED-to-Body DCM $C_{B/N}$ |
`

  // Test bench: orthogonality, det=+1, unnormalized input, and 3 physical cardinal vector transforms
  const ts = new SheetBuilder('main', 'Main')
  // Case A: general attitude (20 deg, -15 deg, 60 deg) scaled by 2.5 (unnormalized!)
  const qGen = eulerToQuatRef(20 * DEG_TO_RAD, -15 * DEG_TO_RAD, 60 * DEG_TO_RAD)
  const qGenScaled = ts.constant('Q_Gen_Scaled', qGen.map(v => [v * 2.5]), 'double[4][1]')
  const dutGen = ts.componentRef('DCM_Gen', 'ned_quat_to_dcm')
  ts.wire(qGenScaled, dutGen, 'quat_nb')
  const dcmT = ts.add('transpose', 'DCM_T')
  ts.wire(dutGen, dcmT, 0, 'dcm_nb')
  const prod = ts.add('matrix_multiply', 'CtC')
  ts.wire(dcmT, prod, 0)
  ts.wire(dutGen, prod, 1, 'dcm_nb')
  const prodD = ts.add('demux', 'CtC_Elems', { outputCount: 9, inputDimensions: [3, 3] })
  ts.wire(prod, prodD)
  const orthoErr = ts.add('evaluate', 'OrthoMaxErr', {
    numInputs: 9,
    expression:
      'fabs(in(0)-1.0)+fabs(in(1))+fabs(in(2))+fabs(in(3))+fabs(in(4)-1.0)+fabs(in(5))+fabs(in(6))+fabs(in(7))+fabs(in(8)-1.0)',
  })
  for (let i = 0; i < 9; i++) ts.wire(prodD, orthoErr, i, i)
  ts.assertRange('OrthogonalCtC', orthoErr, -1e-12, 1e-12)

  // Determinant of C_Gen must be +1
  const genD = ts.add('demux', 'DCM_Gen_Elems', { outputCount: 9, inputDimensions: [3, 3] })
  ts.wire(dutGen, genD, 0, 'dcm_nb')
  const detEval = ts.add('evaluate', 'DetC', {
    numInputs: 9,
    expression:
      'in(0)*(in(4)*in(8)-in(5)*in(7)) - in(1)*(in(3)*in(8)-in(5)*in(6)) + in(2)*(in(3)*in(7)-in(4)*in(6))',
  })
  for (let i = 0; i < 9; i++) ts.wire(genD, detEval, i, i)
  ts.assertRange('DetIsPlusOne', detEval, 1.0 - 1e-12, 1.0 + 1e-12)

  // Case B: Yaw +90 deg (nose East) -> NED East [0,1,0] becomes Body Forward [1,0,0]
  const qYaw90 = ts.constant('Q_Yaw90', eulerToQuatRef(0, 0, Math.PI / 2).map(v => [v]), 'double[4][1]')
  const dutYaw = ts.componentRef('DCM_Yaw90', 'ned_quat_to_dcm')
  ts.wire(qYaw90, dutYaw, 'quat_nb')
  const eastNed = ts.constant('EastNED', [0, 1, 0], 'double[3]')
  const eastBody = ts.add('matrix_multiply', 'EastInBody')
  ts.wire(dutYaw, eastBody, 0, 'dcm_nb')
  ts.wire(eastNed, eastBody, 1)
  const eastD = ts.add('demux', 'EastBodyElems', { outputCount: 3, inputDimensions: [3] })
  ts.wire(eastBody, eastD)
  ts.assertRange('Yaw90_EastIsFwdX', eastD, 0.999999, 1.000001, 0)
  ts.assertRange('Yaw90_EastYZero', eastD, -1e-9, 1e-9, 1)
  ts.assertRange('Yaw90_EastZZero', eastD, -1e-9, 1e-9, 2)

  // Case C: Pitch +30 deg (nose up) -> NED North [1,0,0] becomes [cos 30, 0, sin 30] in Body
  const qPitch30 = ts.constant('Q_Pitch30', eulerToQuatRef(0, 30 * DEG_TO_RAD, 0).map(v => [v]), 'double[4][1]')
  const dutPitch = ts.componentRef('DCM_Pitch30', 'ned_quat_to_dcm')
  ts.wire(qPitch30, dutPitch, 'quat_nb')
  const northNed = ts.constant('NorthNED', [1, 0, 0], 'double[3]')
  const northBody = ts.add('matrix_multiply', 'NorthInBody')
  ts.wire(dutPitch, northBody, 0, 'dcm_nb')
  ts.wire(northNed, northBody, 1)
  const northD = ts.add('demux', 'NorthBodyElems', { outputCount: 3, inputDimensions: [3] })
  ts.wire(northBody, northD)
  ts.assertRange('Pitch30_NorthX', northD, Math.cos(30 * DEG_TO_RAD) - 1e-9, Math.cos(30 * DEG_TO_RAD) + 1e-9, 0)
  ts.assertRange('Pitch30_NorthZ', northD, 0.5 - 1e-9, 0.5 + 1e-9, 2)

  // Case D: Roll +90 deg (right wing down) -> NED Down [0,0,1] becomes Body Right [0,1,0]
  const qRoll90 = ts.constant('Q_Roll90', eulerToQuatRef(Math.PI / 2, 0, 0).map(v => [v]), 'double[4][1]')
  const dutRoll = ts.componentRef('DCM_Roll90', 'ned_quat_to_dcm')
  ts.wire(qRoll90, dutRoll, 'quat_nb')
  const downNed = ts.constant('DownNED', [0, 0, 1], 'double[3]')
  const downBody = ts.add('matrix_multiply', 'DownInBody')
  ts.wire(dutRoll, downBody, 0, 'dcm_nb')
  ts.wire(downNed, downBody, 1)
  const downD = ts.add('demux', 'DownBodyElems', { outputCount: 3, inputDimensions: [3] })
  ts.wire(downBody, downD)
  ts.assertRange('Roll90_DownIsRightY', downD, 0.999999, 1.000001, 1)

  const testBench = makeTestModel('ned_quat_to_dcm: Orthogonality and Physical Vectors', ts.build(), 0.05, 0.1)
  return { doc, readme, tests: [{ file: 'orthogonality_and_vectors.json', data: testBench }] }
}

// ---------------------------------------------------------------------------
// Component 2: ned_quat_to_euler
// ---------------------------------------------------------------------------

function buildNedQuatToEuler() {
  const s = new SheetBuilder('ned_quat_to_euler_main', 'NED Quat to Euler')
  const qIn = s.input('quat_nb', 'double[4][1]')
  const qUnit = addSafeQuatNormalize(s, qIn)
  const euler = s.add('orientation_conversion', 'QuatToEuler', { conversionType: 'quat_to_euler' })
  s.wire(qUnit, euler)
  const split = s.add('demux', 'EulerSplit', { outputCount: 3, inputDimensions: [3] })
  s.wire(euler, split)

  s.output('euler_ned_rad', euler)
  s.output('phi_rad', split, 0)
  s.output('theta_rad', split, 1)
  s.output('psi_rad', split, 2)

  const doc = {
    schemaVersion: '1.0',
    id: 'ned_quat_to_euler',
    name: 'NED Quat to Euler',
    version: '0.1.0',
    category: 'Transforms',
    icon: 'q→Φ',
    description:
      'Normalizes a scalar-first NED-to-Body quaternion and extracts ANSI/AIAA R-004-1992 ZYX Euler angles in radians.',
    blockType: 'subsystem',
    subsystemFunction: 'other',
    inputPortSpecs: [
      {
        name: 'quat_nb',
        dataType: 'double[4][1]',
        unit: '1',
        description: 'Scalar-first NED-to-Body quaternion [q0, q1, q2, q3]^T',
      },
    ],
    outputPortSpecs: [
      { name: 'euler_ned_rad', dataType: 'double[3]', unit: 'rad', description: 'ZYX Euler vector [phi, theta, psi]' },
      { name: 'phi_rad', dataType: 'double', unit: 'rad', description: 'Roll angle about body X axis' },
      { name: 'theta_rad', dataType: 'double', unit: 'rad', description: 'Pitch angle about intermediate Y axis' },
      { name: 'psi_rad', dataType: 'double', unit: 'rad', description: 'Yaw/heading angle about NED Z axis' },
    ],
    parameters: [],
    dataStores: [],
    sheets: [s.build()],
    tests: [
      { id: 'cardinal_and_general', name: 'Cardinal and General Attitudes (rad)', path: 'tests/cardinal_and_general.json' },
      { id: 'gimbal_lock', name: 'Gimbal Lock (+90 deg and -90 deg Pitch)', path: 'tests/gimbal_lock.json' },
    ],
  }

  const readme = `# NED Quat to Euler (\`ned_quat_to_euler\`)

Extracts **ANSI/AIAA R-004-1992** intrinsic ZYX (3-2-1) Euler angles $[\\phi, \\theta, \\psi]^T$ in **radians** from a scalar-first NED-to-Body quaternion $q_{B/N}$ (\`double[4][1]\`).

## Behavior

- Normalizes \`quat_nb\` before extraction so unnormalized inputs yield exact angles.
- At gimbal lock ($\\theta = \\pm \\pi/2$), sets $\\psi = 0$ and solves $\\phi$ consistently so the reconstructed DCM matches the input attitude.
- All outputs are in **radians**; use a radian-to-degree conversion downstream when degrees are needed.
`

  // Test 1: Cardinal + General unnormalized attitude
  const t1 = new SheetBuilder('main', 'Main')
  const phiG = 20 * DEG_TO_RAD
  const thetaG = -15 * DEG_TO_RAD
  const psiG = 60 * DEG_TO_RAD
  // Multiply quaternion by 3.0 to verify normalization
  const qG = t1.constant('Q_General_3x', eulerToQuatRef(phiG, thetaG, psiG).map(v => [v * 3.0]), 'double[4][1]')
  const dutG = t1.componentRef('QuatToEuler_Gen', 'ned_quat_to_euler')
  t1.wire(qG, dutG, 'quat_nb')
  t1.assertRange('Gen_PhiRad', dutG, phiG - 1e-9, phiG + 1e-9, 'phi_rad')
  t1.assertRange('Gen_ThetaRad', dutG, thetaG - 1e-9, thetaG + 1e-9, 'theta_rad')
  t1.assertRange('Gen_PsiRad', dutG, psiG - 1e-9, psiG + 1e-9, 'psi_rad')

  const qR = t1.constant('Q_Roll90', eulerToQuatRef(Math.PI / 2, 0, 0).map(v => [v]), 'double[4][1]')
  const dutR = t1.componentRef('QuatToEuler_Roll90', 'ned_quat_to_euler')
  t1.wire(qR, dutR, 'quat_nb')
  t1.assertRange('Roll90_Phi', dutR, Math.PI / 2 - 1e-9, Math.PI / 2 + 1e-9, 'phi_rad')
  t1.assertRange('Roll90_Theta', dutR, -1e-9, 1e-9, 'theta_rad')
  t1.assertRange('Roll90_Psi', dutR, -1e-9, 1e-9, 'psi_rad')

  // Test 2: Gimbal lock (+pi/2 and -pi/2)
  const t2 = new SheetBuilder('main', 'Main')
  const qUp = t2.constant('Q_PitchPos90', eulerToQuatRef(0.3, Math.PI / 2, 0.5).map(v => [v]), 'double[4][1]')
  const dutUp = t2.componentRef('Q2E_Pos90', 'ned_quat_to_euler')
  t2.wire(qUp, dutUp, 'quat_nb')
  t2.assertRange('Pos90_Theta', dutUp, Math.PI / 2 - 1e-9, Math.PI / 2 + 1e-9, 'theta_rad')

  // Reconstruct DCM from extracted Euler and compare against DCM directly from qUp
  const reconUp = t2.add('orientation_conversion', 'ReconDCM_Pos90', { conversionType: 'euler_to_dcm' })
  t2.wire(dutUp, reconUp, 0, 'phi_rad')
  t2.wire(dutUp, reconUp, 1, 'theta_rad')
  t2.wire(dutUp, reconUp, 2, 'psi_rad')
  const refUp = t2.componentRef('RefDCM_Pos90', 'ned_quat_to_dcm')
  t2.wire(qUp, refUp, 'quat_nb')
  const diffUp = t2.add('sum', 'DiffDCM_Pos90', { numInputs: 2, signs: '+-' })
  t2.wire(reconUp, diffUp, 0)
  t2.wire(refUp, diffUp, 1, 'dcm_nb')
  const diffUpD = t2.add('demux', 'DiffPos90_Elems', { outputCount: 9, inputDimensions: [3, 3] })
  t2.wire(diffUp, diffUpD)
  const errUp = t2.add('evaluate', 'GimbalPos90Err', {
    numInputs: 9,
    expression: 'fabs(in(0))+fabs(in(1))+fabs(in(2))+fabs(in(3))+fabs(in(4))+fabs(in(5))+fabs(in(6))+fabs(in(7))+fabs(in(8))',
  })
  for (let i = 0; i < 9; i++) t2.wire(diffUpD, errUp, i, i)
  t2.assertRange('GimbalPos90_DCMMatch', errUp, -1e-9, 1e-9)

  const qDn = t2.constant('Q_PitchNeg90', eulerToQuatRef(-0.4, -Math.PI / 2, 0.2).map(v => [v]), 'double[4][1]')
  const dutDn = t2.componentRef('Q2E_Neg90', 'ned_quat_to_euler')
  t2.wire(qDn, dutDn, 'quat_nb')
  t2.assertRange('Neg90_Theta', dutDn, -Math.PI / 2 - 1e-9, -Math.PI / 2 + 1e-9, 'theta_rad')

  return {
    doc,
    readme,
    tests: [
      { file: 'cardinal_and_general.json', data: makeTestModel('ned_quat_to_euler: Cardinal and General', t1.build(), 0.05, 0.1) },
      { file: 'gimbal_lock.json', data: makeTestModel('ned_quat_to_euler: Gimbal Lock', t2.build(), 0.05, 0.1) },
    ],
  }
}

// ---------------------------------------------------------------------------
// Component 3: ned_euler_to_quat
// ---------------------------------------------------------------------------

function buildNedEulerToQuat() {
  const s = new SheetBuilder('ned_euler_to_quat_main', 'NED Euler to Quat')
  const phi = s.input('phi_rad', 'double', '0.0')
  const theta = s.input('theta_rad', 'double', '0.0')
  const psi = s.input('psi_rad', 'double', '0.0')

  const e2q = s.add('orientation_conversion', 'EulerToQuat', { conversionType: 'euler_to_quat' })
  s.wire(phi, e2q, 0)
  s.wire(theta, e2q, 1)
  s.wire(psi, e2q, 2)

  const qUnit = addSafeQuatNormalize(s, e2q)
  s.output('quat_nb', qUnit)

  const doc = {
    schemaVersion: '1.0',
    id: 'ned_euler_to_quat',
    name: 'NED Euler to Quat',
    version: '0.1.0',
    category: 'Transforms',
    icon: 'Φ→q',
    description:
      'Converts ANSI/AIAA R-004-1992 intrinsic ZYX Euler angles (radians) to a normalized scalar-first NED-to-Body quaternion.',
    blockType: 'subsystem',
    subsystemFunction: 'other',
    inputPortSpecs: [
      { name: 'phi_rad', dataType: 'double', unit: 'rad', defaultValue: '0.0', description: 'Roll angle about body X axis' },
      { name: 'theta_rad', dataType: 'double', unit: 'rad', defaultValue: '0.0', description: 'Pitch angle about intermediate Y axis' },
      { name: 'psi_rad', dataType: 'double', unit: 'rad', defaultValue: '0.0', description: 'Yaw/heading angle about NED Z axis' },
    ],
    outputPortSpecs: [
      {
        name: 'quat_nb',
        dataType: 'double[4][1]',
        unit: '1',
        description: 'Normalized scalar-first NED-to-Body quaternion [q0, q1, q2, q3]^T',
      },
    ],
    parameters: [],
    dataStores: [],
    sheets: [s.build()],
    tests: [
      {
        id: 'round_trip_and_cardinal',
        name: 'Cardinal Half-Angles and Euler-Quat-Euler Round Trip',
        path: 'tests/round_trip_and_cardinal.json',
      },
    ],
  }

  const readme = `# NED Euler to Quat (\`ned_euler_to_quat\`)

Converts **ANSI/AIAA R-004-1992** intrinsic ZYX Euler angles $(\\phi, \\theta, \\psi)$ in **radians** into a normalized scalar-first NED-to-Body quaternion $q_{B/N} = [q_0, q_1, q_2, q_3]^T$ (\`double[4][1]\`).

## Ports

| Direction | Name | Type | Unit | Default | Description |
|---|---|---|---|---|---|
| Input | \`phi_rad\` | \`double\` | rad | \`0.0\` | Roll angle |
| Input | \`theta_rad\` | \`double\` | rad | \`0.0\` | Pitch angle |
| Input | \`psi_rad\` | \`double\` | rad | \`0.0\` | Yaw/heading angle |
| Output | \`quat_nb\` | \`double[4][1]\` | 1 | — | Unit NED-to-Body quaternion |
`

  // Test: Cardinal half-angle values + full round-trip through ned_quat_to_euler
  const ts = new SheetBuilder('main', 'Main')
  // Pure pitch = 60 deg -> q = [cos(30), 0, sin(30), 0] = [0.8660254..., 0, 0.5, 0]
  const th60 = ts.constant('Theta60', 60 * DEG_TO_RAD, 'double')
  const dutCard = ts.componentRef('E2Q_Pitch60', 'ned_euler_to_quat')
  ts.wire(th60, dutCard, 'theta_rad') // phi_rad and psi_rad use default 0.0
  const cardD = ts.add('demux', 'QCard_Elems', { outputCount: 4, inputDimensions: [4, 1] })
  ts.wire(dutCard, cardD, 0, 'quat_nb')
  ts.assertRange('Pitch60_q0', cardD, Math.cos(30 * DEG_TO_RAD) - 1e-9, Math.cos(30 * DEG_TO_RAD) + 1e-9, 0)
  ts.assertRange('Pitch60_q1', cardD, -1e-9, 1e-9, 1)
  ts.assertRange('Pitch60_q2', cardD, 0.5 - 1e-9, 0.5 + 1e-9, 2)
  ts.assertRange('Pitch60_q3', cardD, -1e-9, 1e-9, 3)

  // General 3-axis round trip: Euler -> Quat -> Euler
  const phiT = -35 * DEG_TO_RAD
  const thetaT = 22 * DEG_TO_RAD
  const psiT = -110 * DEG_TO_RAD
  const cPhi = ts.constant('PhiIn', phiT, 'double')
  const cTheta = ts.constant('ThetaIn', thetaT, 'double')
  const cPsi = ts.constant('PsiIn', psiT, 'double')
  const dutRT = ts.componentRef('E2Q_RT', 'ned_euler_to_quat')
  ts.wire(cPhi, dutRT, 'phi_rad')
  ts.wire(cTheta, dutRT, 'theta_rad')
  ts.wire(cPsi, dutRT, 'psi_rad')

  const qNorm = ts.add('mag', 'QRT_Norm')
  ts.wire(dutRT, qNorm, 0, 'quat_nb')
  ts.assertRange('QRT_UnitNorm', qNorm, 1.0 - 1e-12, 1.0 + 1e-12)

  const back = ts.componentRef('Q2E_RT', 'ned_quat_to_euler')
  ts.wire(dutRT, back, 'quat_nb', 'quat_nb')
  ts.assertRange('RT_Phi', back, phiT - 1e-9, phiT + 1e-9, 'phi_rad')
  ts.assertRange('RT_Theta', back, thetaT - 1e-9, thetaT + 1e-9, 'theta_rad')
  ts.assertRange('RT_Psi', back, psiT - 1e-9, psiT + 1e-9, 'psi_rad')

  return {
    doc,
    readme,
    tests: [{ file: 'round_trip_and_cardinal.json', data: makeTestModel('ned_euler_to_quat: Round Trip and Cardinal', ts.build(), 0.05, 0.1) }],
  }
}

// ---------------------------------------------------------------------------
// Component 4: wind_angles
// ---------------------------------------------------------------------------

function buildWindAngles() {
  const s = new SheetBuilder('wind_angles_main', 'Wind Angles')
  const dcm = s.input('dcm_nb', 'double[3][3]')
  const velNed = s.input('vel_ned_mps', 'double[3]')
  const windNed = s.input('wind_ned_mps', 'double[3]', '{0.0, 0.0, 0.0}')

  const vAirNed = s.add('sum', 'VelAirNED', { numInputs: 2, signs: '+-' })
  s.wire(velNed, vAirNed, 0)
  s.wire(windNed, vAirNed, 1)

  const vBody = s.add('matrix_multiply', 'VelBody')
  s.wire(dcm, vBody, 0)
  s.wire(vAirNed, vBody, 1)

  const airspeed = s.add('mag', 'Airspeed')
  s.wire(vBody, airspeed)

  const uvw = s.add('demux', 'UVW', { outputCount: 3, inputDimensions: [3] })
  s.wire(vBody, uvw)

  const alphaRad = s.add('evaluate', 'AlphaRad', {
    numInputs: 3,
    expression: 'in(2) >= v_min_mps ? atan2(in(1), in(0)) : 0.0',
  })
  s.wire(uvw, alphaRad, 0, 0) // u
  s.wire(uvw, alphaRad, 1, 2) // w
  s.wire(airspeed, alphaRad, 2)

  const betaRad = s.add('evaluate', 'BetaRad', {
    numInputs: 2,
    expression: 'in(1) >= v_min_mps ? asin(fmax(-1.0, fmin(1.0, in(0) / in(1)))) : 0.0',
  })
  s.wire(uvw, betaRad, 0, 1) // v
  s.wire(airspeed, betaRad, 1)

  const alphaDeg = s.add('scale', 'AlphaDeg', { gain: RAD_TO_DEG })
  s.wire(alphaRad, alphaDeg)
  const betaDeg = s.add('scale', 'BetaDeg', { gain: RAD_TO_DEG })
  s.wire(betaRad, betaDeg)

  s.output('alpha_deg', alphaDeg)
  s.output('beta_deg', betaDeg)
  s.output('alpha_rad', alphaRad)
  s.output('beta_rad', betaRad)
  s.output('airspeed_mps', airspeed)
  s.output('vel_body_mps', vBody)

  const doc = {
    schemaVersion: '1.0',
    id: 'wind_angles',
    name: 'Wind Angles',
    version: '0.1.0',
    category: 'Aerodynamics',
    icon: 'α,β',
    description:
      'Computes ANSI/AIAA R-004-1992 angle of attack (alpha), sideslip (beta), true airspeed, and body air-relative velocity from NED DCM and NED velocity.',
    blockType: 'subsystem',
    subsystemFunction: 'sensor',
    inputPortSpecs: [
      { name: 'dcm_nb', dataType: 'double[3][3]', unit: '1', description: 'AIAA NED-to-Body DCM C_{B/N}' },
      { name: 'vel_ned_mps', dataType: 'double[3]', unit: 'm/s', description: 'Vehicle inertial/ground velocity in NED' },
      {
        name: 'wind_ned_mps',
        dataType: 'double[3]',
        unit: 'm/s',
        defaultValue: '{0.0, 0.0, 0.0}',
        description: 'Optional ambient air-mass velocity in NED (defaults to zero wind)',
      },
    ],
    outputPortSpecs: [
      { name: 'alpha_deg', dataType: 'double', unit: 'deg', description: 'AIAA angle of attack in degrees' },
      { name: 'beta_deg', dataType: 'double', unit: 'deg', description: 'AIAA sideslip angle in degrees' },
      { name: 'alpha_rad', dataType: 'double', unit: 'rad', description: 'AIAA angle of attack in radians' },
      { name: 'beta_rad', dataType: 'double', unit: 'rad', description: 'AIAA sideslip angle in radians' },
      { name: 'airspeed_mps', dataType: 'double', unit: 'm/s', description: 'True airspeed magnitude V' },
      { name: 'vel_body_mps', dataType: 'double[3]', unit: 'm/s', description: 'Air-relative velocity [u, v, w]^T in body axes' },
    ],
    parameters: [
      { name: 'v_min_mps', dataType: 'double', defaultValue: '1e-6' },
    ],
    dataStores: [],
    sheets: [s.build()],
    tests: [
      { id: 'alpha_beta_cases', name: 'Pure Pitch Alpha and Pure Yaw Beta', path: 'tests/alpha_beta_cases.json' },
      { id: 'crosswind_and_zero_airspeed', name: '3D Attitude with Crosswind and Zero-Airspeed Guard', path: 'tests/crosswind_and_zero_airspeed.json' },
    ],
  }

  const readme = `# Wind Angles (\`wind_angles\`)

Computes **ANSI/AIAA R-004-1992** aerodynamic wind angles from the passive NED-to-Body DCM $C_{B/N}$ and NED velocity $\\mathbf{v}_N$ (with optional ambient wind $\\mathbf{w}_N$):

$$\\mathbf{v}_{a,B} = \\begin{bmatrix}u\\\\v\\\\w\\end{bmatrix} = C_{B/N}(\\mathbf{v}_N - \\mathbf{w}_N), \\qquad V = \\|\\mathbf{v}_{a,B}\\|$$
$$\\alpha = \\operatorname{atan2}(w, u), \\qquad \\beta = \\operatorname{asin}\\!\\left(\\operatorname{clamp}\\!\\left(\\frac{v}{V}, -1, 1\\right)\\right)$$

When $V < \\text{v\\_min\\_mps}$ (default $10^{-6}\\text{ m/s}$), $\\alpha$ and $\\beta$ output \`0.0\`.
`

  // Test 1: Pure level, pure pitch (+10 deg), pure yaw (+15 deg) with zero wind (unconnected wind_ned_mps!)
  const t1 = new SheetBuilder('main', 'Main')
  const vNorth100 = t1.constant('V_North100', [100, 0, 0], 'double[3]')

  // Case 1: Level flight -> alpha=0, beta=0, V=100
  const dcmLvl = t1.constant('DCM_Level', eulerToDcmRef(0, 0, 0), 'double[3][3]')
  const dutLvl = t1.componentRef('Wind_Level', 'wind_angles')
  t1.wire(dcmLvl, dutLvl, 'dcm_nb')
  t1.wire(vNorth100, dutLvl, 'vel_ned_mps')
  t1.assertRange('Level_AlphaDeg', dutLvl, -1e-9, 1e-9, 'alpha_deg')
  t1.assertRange('Level_BetaDeg', dutLvl, -1e-9, 1e-9, 'beta_deg')
  t1.assertRange('Level_Airspeed', dutLvl, 100 - 1e-9, 100 + 1e-9, 'airspeed_mps')

  // Case 2: Nose pitched +10 deg while moving horizontally North -> alpha=+10 deg, beta=0
  const dcmP10 = t1.constant('DCM_Pitch10', eulerToDcmRef(0, 10 * DEG_TO_RAD, 0), 'double[3][3]')
  const dutP10 = t1.componentRef('Wind_Pitch10', 'wind_angles')
  t1.wire(dcmP10, dutP10, 'dcm_nb')
  t1.wire(vNorth100, dutP10, 'vel_ned_mps')
  t1.assertRange('Pitch10_AlphaDeg', dutP10, 10.0 - 1e-6, 10.0 + 1e-6, 'alpha_deg')
  t1.assertRange('Pitch10_AlphaRad', dutP10, 10 * DEG_TO_RAD - 1e-9, 10 * DEG_TO_RAD + 1e-9, 'alpha_rad')
  t1.assertRange('Pitch10_BetaDeg', dutP10, -1e-6, 1e-6, 'beta_deg')

  // Case 3: Nose yawed +15 deg (toward East) while moving North -> air hits port side -> beta = -15 deg
  const dcmY15 = t1.constant('DCM_Yaw15', eulerToDcmRef(0, 0, 15 * DEG_TO_RAD), 'double[3][3]')
  const dutY15 = t1.componentRef('Wind_Yaw15', 'wind_angles')
  t1.wire(dcmY15, dutY15, 'dcm_nb')
  t1.wire(vNorth100, dutY15, 'vel_ned_mps')
  t1.assertRange('Yaw15_AlphaDeg', dutY15, -1e-6, 1e-6, 'alpha_deg')
  t1.assertRange('Yaw15_BetaDeg', dutY15, -15.0 - 1e-6, -15.0 + 1e-6, 'beta_deg')

  // Test 2: 3D attitude + crosswind + zero-airspeed guard
  const t2 = new SheetBuilder('main', 'Main')
  const dcm3d = eulerToDcmRef(10 * DEG_TO_RAD, 8 * DEG_TO_RAD, 30 * DEG_TO_RAD)
  const vNed3d = [50, 20, -5]
  const wNed3d = [5, -10, 0]
  const vAir3d = [vNed3d[0] - wNed3d[0], vNed3d[1] - wNed3d[1], vNed3d[2] - wNed3d[2]]
  const [uRef, vRef, wRef] = matVec3(dcm3d, vAir3d)
  const Vref = Math.hypot(uRef, vRef, wRef)
  const alphaRefDeg = Math.atan2(wRef, uRef) * RAD_TO_DEG
  const betaRefDeg = Math.asin(vRef / Vref) * RAD_TO_DEG

  const cDcm3d = t2.constant('DCM_3D', dcm3d, 'double[3][3]')
  const cV3d = t2.constant('VelNED_3D', vNed3d, 'double[3]')
  const cW3d = t2.constant('WindNED_3D', wNed3d, 'double[3]')
  const dut3d = t2.componentRef('Wind_3D', 'wind_angles')
  t2.wire(cDcm3d, dut3d, 'dcm_nb')
  t2.wire(cV3d, dut3d, 'vel_ned_mps')
  t2.wire(cW3d, dut3d, 'wind_ned_mps')
  t2.assertRange('Wind3D_AlphaDeg', dut3d, alphaRefDeg - 1e-6, alphaRefDeg + 1e-6, 'alpha_deg')
  t2.assertRange('Wind3D_BetaDeg', dut3d, betaRefDeg - 1e-6, betaRefDeg + 1e-6, 'beta_deg')
  t2.assertRange('Wind3D_Airspeed', dut3d, Vref - 1e-6, Vref + 1e-6, 'airspeed_mps')

  // Zero airspeed guard
  const cVZero = t2.constant('VelZero', [0, 0, 0], 'double[3]')
  const dutZero = t2.componentRef('Wind_Zero', 'wind_angles')
  t2.wire(cDcm3d, dutZero, 'dcm_nb')
  t2.wire(cVZero, dutZero, 'vel_ned_mps')
  t2.assertRange('ZeroV_AlphaDeg', dutZero, -1e-12, 1e-12, 'alpha_deg')
  t2.assertRange('ZeroV_BetaDeg', dutZero, -1e-12, 1e-12, 'beta_deg')
  t2.assertRange('ZeroV_Airspeed', dutZero, -1e-12, 1e-12, 'airspeed_mps')

  return {
    doc,
    readme,
    tests: [
      { file: 'alpha_beta_cases.json', data: makeTestModel('wind_angles: Alpha and Beta Cases', t1.build(), 0.05, 0.1) },
      { file: 'crosswind_and_zero_airspeed.json', data: makeTestModel('wind_angles: Crosswind and Zero Airspeed', t2.build(), 0.05, 0.1) },
    ],
  }
}

// ---------------------------------------------------------------------------
// Component 5: rigid_body_6dof_fixed
// ---------------------------------------------------------------------------

function buildInvertInertia3x3Subsystem(): BlockSpec {
  const s = new SheetBuilder('invert_inertia_3x3_sheet', 'Invert Inertia 3x3')
  const jIn = s.input('J_kgm2', 'double[3][3]')
  const d = s.add('demux', 'J_Elems', { outputCount: 9, inputDimensions: [3, 3] })
  s.wire(jIn, d)

  // Row-major: 0=00, 1=01, 2=02, 3=10, 4=11, 5=12, 6=20, 7=21, 8=22
  const det = s.add('evaluate', 'DetJ', {
    numInputs: 9,
    expression:
      'in(0)*(in(4)*in(8)-in(5)*in(7)) - in(1)*(in(3)*in(8)-in(5)*in(6)) + in(2)*(in(3)*in(7)-in(4)*in(6))',
  })
  for (let i = 0; i < 9; i++) s.wire(d, det, i, i)

  const cofactors: Array<{ name: string; idx: [number, number, number, number]; expr: string }> = [
    { name: 'Jinv_00', idx: [4, 8, 5, 7], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_01', idx: [2, 7, 1, 8], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_02', idx: [1, 5, 2, 4], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_10', idx: [5, 6, 3, 8], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_11', idx: [0, 8, 2, 6], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_12', idx: [2, 3, 0, 5], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_20', idx: [3, 7, 4, 6], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_21', idx: [1, 6, 0, 7], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
    { name: 'Jinv_22', idx: [0, 4, 1, 3], expr: '(in(0)*in(1) - in(2)*in(3)) / in(4)' },
  ]

  const jInvMux = s.add('mux', 'J_inv_mux', {
    rows: 3,
    cols: 3,
    baseType: 'double',
    outputType: 'double[3][3]',
  })

  cofactors.forEach((c, slot) => {
    const ev = s.add('evaluate', c.name, { numInputs: 5, expression: c.expr })
    s.wire(d, ev, 0, c.idx[0])
    s.wire(d, ev, 1, c.idx[1])
    s.wire(d, ev, 2, c.idx[2])
    s.wire(d, ev, 3, c.idx[3])
    s.wire(det, ev, 4)
    s.wire(ev, jInvMux, slot)
  })

  s.output('J_inv', jInvMux)

  return {
    id: 'rb_invert_inertia',
    type: 'subsystem',
    name: 'InvertInertia3x3',
    position: { x: 400, y: 400 },
    inputs: ['J_kgm2'],
    outputs: ['J_inv'],
    parameters: {
      codeGenStrategy: 'flatten',
      showPortNames: true,
      inputPorts: ['J_kgm2'],
      outputPorts: ['J_inv'],
      inputPortSpecs: [{ name: 'J_kgm2', dataType: 'double[3][3]', unit: 'kg*m^2' }],
      outputPortSpecs: [{ name: 'J_inv', dataType: 'double[3][3]', unit: '1/(kg*m^2)' }],
      sheets: [s.build()],
    },
  }
}

function buildRigidBody6DofFixed() {
  const s = new SheetBuilder('rigid_body_6dof_main', 'Rigid Body 6-DOF')

  // Required inputs (gravity_ned_mps2 is required per design)
  const fBody = s.input('force_body_N', 'double[3]')
  const mBody = s.input('moment_body_Nm', 'double[3]')
  const gNed = s.input('gravity_ned_mps2', 'double[3]')

  // Attitude state + normalization + DCM
  const qState = s.add('integrator', 'q_state', { dataType: 'double[4][1]', initialValue: 'quat0_nb' })
  const qUnit = addSafeQuatNormalize(s, qState, 'Quat')
  const qUnitMag = s.add('mag', 'QuatUnitMag')
  s.wire(qUnit, qUnitMag)
  s.assertRange('UnitQuatNorm', qUnitMag, 0.999999, 1.000001)

  const dcmNb = s.add('orientation_conversion', 'C_bn', { conversionType: 'quat_to_dcm' })
  s.wire(qUnit, dcmNb)
  const dcmBn = s.add('transpose', 'C_nb')
  s.wire(dcmNb, dcmBn)

  // Translation: a_body = F_body / m, a_ned = C_nb * a_body + g_ned
  const massSrc = s.paramSource('Mass_kg', 'mass_kg', 'double')
  const accelBody = s.add('divide', 'AccelBody_mps2')
  s.wire(fBody, accelBody, 0)
  s.wire(massSrc, accelBody, 1)

  const accelForceNed = s.add('matrix_multiply', 'AccelForceNED_mps2')
  s.wire(dcmBn, accelForceNed, 0)
  s.wire(accelBody, accelForceNed, 1)

  const accelNed = s.add('sum', 'AccelNED_mps2', { numInputs: 2, signs: '++' })
  s.wire(accelForceNed, accelNed, 0)
  s.wire(gNed, accelNed, 1)

  const velNed = s.add('integrator', 'vel_ned_mps', { dataType: 'double[3]', initialValue: 'vel0_ned_mps' })
  s.wire(accelNed, velNed)

  const posNed = s.add('integrator', 'pos_ned_m', { dataType: 'double[3]', initialValue: 'pos0_ned_m' })
  s.wire(velNed, posNed)

  const velBody = s.add('matrix_multiply', 'VelBody_mps')
  s.wire(dcmNb, velBody, 0)
  s.wire(velNed, velBody, 1)

  // Rotation: omega_dot = J^-1 * (M_body - omega x (J * omega))
  const omega = s.add('integrator', 'omega_body_radps', { dataType: 'double[3]', initialValue: 'omega0_body_radps' })
  const jSrc = s.paramSource('Inertia_kgm2', 'J_kgm2', 'double[3][3]')
  const hBody = s.add('matrix_multiply', 'H_body_Nms')
  s.wire(jSrc, hBody, 0)
  s.wire(omega, hBody, 1)

  const gyro = s.add('cross', 'GyroTorque_Nm')
  s.wire(omega, gyro, 0)
  s.wire(hBody, gyro, 1)

  const mNet = s.add('sum', 'M_net_Nm', { numInputs: 2, signs: '+-' })
  s.wire(mBody, mNet, 0)
  s.wire(gyro, mNet, 1)

  const invSub = buildInvertInertia3x3Subsystem()
  s.blocks.push(invSub)
  s.wire(jSrc, invSub, 0)

  const omegaDot = s.add('matrix_multiply', 'OmegaDot_radps2')
  s.wire(invSub, omegaDot, 0, 0)
  s.wire(mNet, omegaDot, 1)
  s.wire(omegaDot, omega)

  // Quaternion kinematics + Baumgarte norm restoration
  const pqr = s.add('demux', 'PQR_radps', { outputCount: 3, inputDimensions: [3] })
  s.wire(omega, pqr)
  const qDotKin = s.add('body2quaternion_rates', 'q_dot_kin')
  s.wire(qUnit, qDotKin, 0)
  s.wire(pqr, qDotKin, 1, 0)
  s.wire(pqr, qDotKin, 2, 1)
  s.wire(pqr, qDotKin, 3, 2)

  const qErr = s.add('sum', 'q_norm_err', { numInputs: 2, signs: '+-' })
  s.wire(qUnit, qErr, 0)
  s.wire(qState, qErr, 1)
  const qCorr = s.add('scale', 'q_norm_corr', { gain: 'q_norm_gain' })
  s.wire(qErr, qCorr)
  const qDotTotal = s.add('sum', 'q_dot_total', { numInputs: 2, signs: '++' })
  s.wire(qDotKin, qDotTotal, 0)
  s.wire(qCorr, qDotTotal, 1)
  s.wire(qDotTotal, qState)

  // Outputs
  s.output('pos_ned_m', posNed)
  s.output('vel_ned_mps', velNed)
  s.output('vel_body_mps', velBody)
  s.output('accel_body_mps2', accelBody)
  s.output('quat_nb', qUnit)
  s.output('dcm_nb', dcmNb)
  s.output('omega_body_radps', omega)
  s.output('omega_dot_body_radps2', omegaDot)

  const doc = {
    schemaVersion: '1.0',
    id: 'rigid_body_6dof_fixed',
    name: 'Rigid Body 6-DOF (Fixed Mass)',
    version: '0.1.0',
    category: 'Kinematics',
    icon: '6DOF',
    description:
      'Fixed-mass, quaternion-based 6-DOF rigid body kinematics and Newton-Euler dynamics in ANSI/AIAA R-004-1992 NED/Body frames with general 3x3 inertia tensor and explicit NED gravity input.',
    blockType: 'subsystem',
    subsystemFunction: 'plant',
    inputPortSpecs: [
      { name: 'force_body_N', dataType: 'double[3]', unit: 'N', description: 'Total non-gravitational external force in body axes' },
      { name: 'moment_body_Nm', dataType: 'double[3]', unit: 'N*m', description: 'Total external moment about CG in body axes' },
      { name: 'gravity_ned_mps2', dataType: 'double[3]', unit: 'm/s^2', description: 'Gravitational acceleration vector in NED (required)' },
    ],
    outputPortSpecs: [
      { name: 'pos_ned_m', dataType: 'double[3]', unit: 'm', description: 'CG position in NED' },
      { name: 'vel_ned_mps', dataType: 'double[3]', unit: 'm/s', description: 'CG inertial velocity in NED' },
      { name: 'vel_body_mps', dataType: 'double[3]', unit: 'm/s', description: 'CG inertial velocity expressed in body axes' },
      { name: 'accel_body_mps2', dataType: 'double[3]', unit: 'm/s^2', description: 'Specific force F_body / mass in body axes' },
      { name: 'quat_nb', dataType: 'double[4][1]', unit: '1', description: 'Normalized scalar-first NED-to-Body quaternion' },
      { name: 'dcm_nb', dataType: 'double[3][3]', unit: '1', description: 'AIAA NED-to-Body direction cosine matrix C_{B/N}' },
      { name: 'omega_body_radps', dataType: 'double[3]', unit: 'rad/s', description: 'Body angular rate [P, Q, R]^T' },
      { name: 'omega_dot_body_radps2', dataType: 'double[3]', unit: 'rad/s^2', description: 'Body angular acceleration' },
    ],
    parameters: [
      { name: 'mass_kg', dataType: 'double', defaultValue: '1.0' },
      { name: 'J_kgm2', dataType: 'double[3][3]', defaultValue: '{{1.0, 0.0, 0.0}, {0.0, 1.0, 0.0}, {0.0, 0.0, 1.0}}' },
      { name: 'pos0_ned_m', dataType: 'double[3]', defaultValue: '{0.0, 0.0, 0.0}' },
      { name: 'vel0_ned_mps', dataType: 'double[3]', defaultValue: '{0.0, 0.0, 0.0}' },
      { name: 'quat0_nb', dataType: 'double[4][1]', defaultValue: '{{1.0}, {0.0}, {0.0}, {0.0}}' },
      { name: 'omega0_body_radps', dataType: 'double[3]', defaultValue: '{0.0, 0.0, 0.0}' },
      { name: 'q_norm_gain', dataType: 'double', defaultValue: '10.0' },
    ],
    dataStores: [],
    sheets: [s.build()],
    tests: [
      { id: 'free_fall', name: 'Ballistic Free Fall in NED Gravity', path: 'tests/free_fall.json' },
      { id: 'rotated_thrust', name: 'Constant Body Thrust Under Rotated Attitude', path: 'tests/rotated_thrust.json' },
      { id: 'torque_free_conservation', name: 'Torque-Free Asymmetric Rigid Body (Energy & Angular Momentum)', path: 'tests/torque_free_conservation.json' },
    ],
  }

  const readme = `# Rigid Body 6-DOF (Fixed Mass) (\`rigid_body_6dof_fixed\`)

Fixed-mass, quaternion-based 6-DOF rigid-body kinematics and Newton-Euler dynamics following **ANSI/AIAA R-004-1992**.

## Equations of Motion

- **Translation (NED):**
  $$\\dot{\\mathbf{v}}_N = \\frac{1}{m}\\,C_{B/N}^T\\,\\mathbf{F}_B + \\mathbf{g}_N, \\qquad \\dot{\\mathbf{p}}_N = \\mathbf{v}_N$$
- **Rotation (Body, general 3×3 inertia tensor $J$):**
  $$\\dot{\\boldsymbol{\\omega}}_B = J^{-1}\\!\\bigl(\\mathbf{M}_B - \\boldsymbol{\\omega}_B \\times (J\\,\\boldsymbol{\\omega}_B)\\bigr)$$
- **Attitude (scalar-first quaternion with Baumgarte norm stabilization):**
  $$\\dot{q} = \\tfrac{1}{2}\\,\\Omega(\\boldsymbol{\\omega}_B)\\,q_n + k_q\\,(q_n - q), \\qquad q_n = \\frac{q}{\\|q\\|}$$

## Design Notes

- \`gravity_ned_mps2\` is a **required input** so flat-Earth gravity or future WGS84 / J2 / EGM gravity models connect explicitly.
- Supports arbitrary invertible 3×3 inertia tensors (including off-diagonal products of inertia $I_{xy}, I_{xz}, I_{yz}$).
- Includes an embedded runtime \`Assert\` confirming unit quaternion norm at every step.
`

  // --- Test 1: Free fall ballistic arc over 2.0 s ---
  const t1 = new SheetBuilder('main', 'Main')
  const clk1 = t1.add('clock', 'Time_s')
  const zero3 = t1.constant('Zero3', [0, 0, 0], 'double[3]')
  const gStd = t1.constant('GravityNED', [0, 0, 9.80665], 'double[3]')
  const dut1 = t1.componentRef('RB_FreeFall', 'rigid_body_6dof_fixed', 'local', [
    { name: 'mass_kg', dataType: 'double', defaultValue: '2.5' },
    { name: 'vel0_ned_mps', dataType: 'double[3]', defaultValue: '{10.0, -3.0, 0.0}' },
    { name: 'pos0_ned_m', dataType: 'double[3]', defaultValue: '{1.0, 2.0, -50.0}' },
  ])
  t1.wire(zero3, dut1, 'force_body_N')
  t1.wire(zero3, dut1, 'moment_body_Nm')
  t1.wire(gStd, dut1, 'gravity_ned_mps2')

  const p1 = t1.add('demux', 'PosElems', { outputCount: 3, inputDimensions: [3] })
  t1.wire(dut1, p1, 0, 'pos_ned_m')
  const v1 = t1.add('demux', 'VelElems', { outputCount: 3, inputDimensions: [3] })
  t1.wire(dut1, v1, 0, 'vel_ned_mps')

  // Check exact analytic trajectory at EVERY step t in [0, 2.0]:
  // p_x(t) = 1 + 10*t, p_y(t) = 2 - 3*t, p_z(t) = -50 + 0.5*9.80665*t^2, v_z(t) = 9.80665*t
  const errPx = t1.add('evaluate', 'ErrPx', { numInputs: 2, expression: 'in(0) - (1.0 + 10.0 * in(1))' })
  t1.wire(p1, errPx, 0, 0); t1.wire(clk1, errPx, 1)
  t1.assertRange('FreeFall_PosN', errPx, -1e-6, 1e-6)

  const errPy = t1.add('evaluate', 'ErrPy', { numInputs: 2, expression: 'in(0) - (2.0 - 3.0 * in(1))' })
  t1.wire(p1, errPy, 0, 1); t1.wire(clk1, errPy, 1)
  t1.assertRange('FreeFall_PosE', errPy, -1e-6, 1e-6)

  const errPz = t1.add('evaluate', 'ErrPz', { numInputs: 2, expression: 'in(0) - (-50.0 + 0.5 * 9.80665 * in(1) * in(1))' })
  t1.wire(p1, errPz, 0, 2); t1.wire(clk1, errPz, 1)
  t1.assertRange('FreeFall_PosD', errPz, -1e-5, 1e-5)

  const errVz = t1.add('evaluate', 'ErrVz', { numInputs: 2, expression: 'in(0) - (9.80665 * in(1))' })
  t1.wire(v1, errVz, 0, 2); t1.wire(clk1, errVz, 1)
  t1.assertRange('FreeFall_VelD', errVz, -1e-6, 1e-6)

  // --- Test 2: Constant body thrust under rotated attitude (yaw=+90 deg, pitch=+30 deg, zero gravity) ---
  const t2 = new SheetBuilder('main', 'Main')
  const clk2 = t2.add('clock', 'Time_s')
  const qRot = eulerToQuatRef(0, 30 * DEG_TO_RAD, 90 * DEG_TO_RAD)
  const qRotC99 = `{${qRot.map(v => `{${v}}`).join(', ')}}`
  const fThrust = t2.constant('ForceBody', [20.0, 0.0, 0.0], 'double[3]') // m=4 -> a_body = [5,0,0]
  const zeroM2 = t2.constant('ZeroMoment', [0, 0, 0], 'double[3]')
  const zeroG2 = t2.constant('ZeroGravity', [0, 0, 0], 'double[3]')
  const dut2 = t2.componentRef('RB_RotatedThrust', 'rigid_body_6dof_fixed', 'local', [
    { name: 'mass_kg', dataType: 'double', defaultValue: '4.0' },
    { name: 'quat0_nb', dataType: 'double[4][1]', defaultValue: qRotC99 },
  ])
  t2.wire(fThrust, dut2, 'force_body_N')
  t2.wire(zeroM2, dut2, 'moment_body_Nm')
  t2.wire(zeroG2, dut2, 'gravity_ned_mps2')

  // Expected a_ned = [0, 5*cos(30 deg), -5*sin(30 deg)] = [0, 4.330127018922194, -2.5]
  const aE = 5.0 * Math.cos(30 * DEG_TO_RAD)
  const aD = -5.0 * Math.sin(30 * DEG_TO_RAD)
  const p2 = t2.add('demux', 'Pos2Elems', { outputCount: 3, inputDimensions: [3] })
  t2.wire(dut2, p2, 0, 'pos_ned_m')
  const v2 = t2.add('demux', 'Vel2Elems', { outputCount: 3, inputDimensions: [3] })
  t2.wire(dut2, v2, 0, 'vel_ned_mps')

  t2.assertRange('RotThrust_PosN_Zero', p2, -1e-6, 1e-6, 0)
  const errPe = t2.add('evaluate', 'ErrPe', { numInputs: 2, expression: `in(0) - (0.5 * ${aE} * in(1) * in(1))` })
  t2.wire(p2, errPe, 0, 1); t2.wire(clk2, errPe, 1)
  t2.assertRange('RotThrust_PosE', errPe, -1e-5, 1e-5)

  const errPd = t2.add('evaluate', 'ErrPd', { numInputs: 2, expression: `in(0) - (0.5 * ${aD} * in(1) * in(1))` })
  t2.wire(p2, errPd, 0, 2); t2.wire(clk2, errPd, 1)
  t2.assertRange('RotThrust_PosD', errPd, -1e-5, 1e-5)

  const errVe = t2.add('evaluate', 'ErrVe', { numInputs: 2, expression: `in(0) - (${aE} * in(1))` })
  t2.wire(v2, errVe, 0, 1); t2.wire(clk2, errVe, 1)
  t2.assertRange('RotThrust_VelE', errVe, -1e-5, 1e-5)

  // --- Test 3: Torque-free asymmetric rigid body with off-diagonal I_xz != 0 ---
  // Verifies conservation of kinetic energy T = 0.5 * w^T J w = 8.375 J
  // AND conservation of inertial angular momentum vector H_N = C_bn^T * (J * w) = [1.85, 7.0, 1.80]
  const t3 = new SheetBuilder('main', 'Main')
  const Jmat = [
    [2.0, 0.0, -0.3],
    [0.0, 3.5, 0.0],
    [-0.3, 0.0, 4.2],
  ]
  const zero3_3 = t3.constant('ZeroVec', [0, 0, 0], 'double[3]')
  const dut3 = t3.componentRef('RB_TorqueFree', 'rigid_body_6dof_fixed', 'local', [
    { name: 'mass_kg', dataType: 'double', defaultValue: '10.0' },
    { name: 'J_kgm2', dataType: 'double[3][3]', defaultValue: '{{2.0, 0.0, -0.3}, {0.0, 3.5, 0.0}, {-0.3, 0.0, 4.2}}' },
    { name: 'omega0_body_radps', dataType: 'double[3]', defaultValue: '{1.0, 2.0, 0.5}' },
  ])
  t3.wire(zero3_3, dut3, 'force_body_N')
  t3.wire(zero3_3, dut3, 'moment_body_Nm')
  t3.wire(zero3_3, dut3, 'gravity_ned_mps2')

  const jConst = t3.constant('J_Ref', Jmat, 'double[3][3]')
  const hBodyRef = t3.add('matrix_multiply', 'H_Body')
  t3.wire(jConst, hBodyRef, 0)
  t3.wire(dut3, hBodyRef, 1, 'omega_body_radps')

  // Kinetic energy T = 0.5 * dot(omega, H_body) == 8.375 J
  const wDotH = t3.add('dot', 'OmegaDotH')
  t3.wire(dut3, wDotH, 0, 'omega_body_radps')
  t3.wire(hBodyRef, wDotH, 1)
  const kinE = t3.add('scale', 'KineticEnergy_J', { gain: 0.5 })
  t3.wire(wDotH, kinE)
  t3.assertRange('ConservedKineticEnergy', kinE, 8.375 - 1e-4, 8.375 + 1e-4)

  // Inertial angular momentum H_N = dcm_nb^T * H_body == [1.85, 7.0, 1.80]
  const cNb3 = t3.add('transpose', 'C_nb_Ref')
  t3.wire(dut3, cNb3, 0, 'dcm_nb')
  const hNed = t3.add('matrix_multiply', 'H_NED')
  t3.wire(cNb3, hNed, 0)
  t3.wire(hBodyRef, hNed, 1)
  const hNedD = t3.add('demux', 'H_NED_Elems', { outputCount: 3, inputDimensions: [3] })
  t3.wire(hNed, hNedD)
  t3.assertRange('Conserved_HN_x', hNedD, 1.85 - 1e-4, 1.85 + 1e-4, 0)
  t3.assertRange('Conserved_HN_y', hNedD, 7.0 - 1e-4, 7.0 + 1e-4, 1)
  t3.assertRange('Conserved_HN_z', hNedD, 1.80 - 1e-4, 1.80 + 1e-4, 2)

  return {
    doc,
    readme,
    tests: [
      { file: 'free_fall.json', data: makeTestModel('rigid_body_6dof_fixed: Free Fall', t1.build(), 0.01, 2.0) },
      { file: 'rotated_thrust.json', data: makeTestModel('rigid_body_6dof_fixed: Rotated Thrust', t2.build(), 0.01, 2.0) },
      { file: 'torque_free_conservation.json', data: makeTestModel('rigid_body_6dof_fixed: Torque-Free Conservation', t3.build(), 0.005, 4.0) },
    ],
  }
}

// ---------------------------------------------------------------------------
// Integrated 5-component example composing every component in the library
// ---------------------------------------------------------------------------

function buildIntegratedExample() {
  const s = new SheetBuilder('main', 'Vehicle Kinematics Integration')

  // 1. Convert initial Euler (0, +5 deg, +45 deg) via ned_euler_to_quat -> check DCM & Euler round-trip
  const phi0 = s.constant('Phi0_rad', 0.0, 'double')
  const theta0 = s.constant('Theta0_rad', 5 * DEG_TO_RAD, 'double')
  const psi0 = s.constant('Psi0_rad', 45 * DEG_TO_RAD, 'double')
  const e2q = s.componentRef('InitAttitudeQuat', 'ned_euler_to_quat', 'v0.1.0')
  s.wire(phi0, e2q, 'phi_rad')
  s.wire(theta0, e2q, 'theta_rad')
  s.wire(psi0, e2q, 'psi_rad')

  const qInit = eulerToQuatRef(0, 5 * DEG_TO_RAD, 45 * DEG_TO_RAD)
  const qInitC99 = `{${qInit.map(v => `{${v}}`).join(', ')}}`

  // 2. Drive rigid_body_6dof_fixed with trimmed lift + thrust balancing gravity
  // For pitch=5 deg, yaw=45 deg, horizontal flight along heading 45 deg at 50 m/s:
  // If F_body = C_bn * [0, 0, -m*g] -> net NED acceleration = 0 -> constant velocity!
  const mass = 12.0
  const g = 9.80665
  const dcm0 = eulerToDcmRef(0, 5 * DEG_TO_RAD, 45 * DEG_TO_RAD)
  const fTrimBody = matVec3(dcm0, [0, 0, -mass * g])
  const vTrimNed = [50 * Math.cos(45 * DEG_TO_RAD), 50 * Math.sin(45 * DEG_TO_RAD), 0]

  const fIn = s.constant('TrimForceBody_N', fTrimBody, 'double[3]')
  const mIn = s.constant('ZeroMoment_Nm', [0, 0, 0], 'double[3]')
  const gIn = s.constant('GravityNED_mps2', [0, 0, g], 'double[3]')

  const rb = s.componentRef('Vehicle6DOF', 'rigid_body_6dof_fixed', 'v0.1.0', [
    { name: 'mass_kg', dataType: 'double', defaultValue: String(mass) },
    { name: 'J_kgm2', dataType: 'double[3][3]', defaultValue: '{{1.8, 0.0, -0.1}, {0.0, 2.4, 0.0}, {-0.1, 0.0, 3.6}}' },
    { name: 'vel0_ned_mps', dataType: 'double[3]', defaultValue: `{${vTrimNed.join(', ')}}` },
    { name: 'quat0_nb', dataType: 'double[4][1]', defaultValue: qInitC99 },
  ])
  s.wire(fIn, rb, 'force_body_N')
  s.wire(mIn, rb, 'moment_body_Nm')
  s.wire(gIn, rb, 'gravity_ned_mps2')

  // 3. Transform quat -> DCM and quat -> Euler (rad)
  const q2dcm = s.componentRef('AttitudeDCM', 'ned_quat_to_dcm', 'v0.1.0')
  s.wire(rb, q2dcm, 'quat_nb', 'quat_nb')

  const q2e = s.componentRef('AttitudeEuler', 'ned_quat_to_euler', 'v0.1.0')
  s.wire(rb, q2e, 'quat_nb', 'quat_nb')

  // 4. Compute AIAA wind angles (alpha_deg should be +5.0 deg, beta_deg = 0.0 deg, V = 50 m/s!)
  const wa = s.componentRef('AirData', 'wind_angles', 'v0.1.0')
  s.wire(q2dcm, wa, 'dcm_nb', 'dcm_nb')
  s.wire(rb, wa, 'vel_ned_mps', 'vel_ned_mps')

  // 5. Verify trimmed flight + component interoperability
  s.assertRange('Trim_AlphaIs5Deg', wa, 5.0 - 1e-4, 5.0 + 1e-4, 'alpha_deg')
  s.assertRange('Trim_BetaIs0Deg', wa, -1e-4, 1e-4, 'beta_deg')
  s.assertRange('Trim_Airspeed50', wa, 50.0 - 1e-4, 50.0 + 1e-4, 'airspeed_mps')
  s.assertRange('Trim_PitchRad', q2e, 5 * DEG_TO_RAD - 1e-5, 5 * DEG_TO_RAD + 1e-5, 'theta_rad')
  s.assertRange('Trim_YawRad', q2e, 45 * DEG_TO_RAD - 1e-5, 45 * DEG_TO_RAD + 1e-5, 'psi_rad')

  // Check initial euler_to_quat matches vehicle quaternion norm
  const e2qMag = s.add('mag', 'InitQuatNorm')
  s.wire(e2q, e2qMag, 0, 'quat_nb')
  s.assertRange('InitQuat_Unit', e2qMag, 1.0 - 1e-9, 1.0 + 1e-9)

  // Output ports for external inspection / C export
  s.output('alpha_deg', wa, 'alpha_deg' as any)
  s.output('beta_deg', wa, 'beta_deg' as any)
  s.output('euler_ned_rad', q2e, 'euler_ned_rad' as any)
  s.output('pos_ned_m', rb, 'pos_ned_m' as any)

  return makeTestModel('Vehicle Kinematics 5-Component Integration', s.build(), 0.01, 2.0)
}

function makeTestModel(description: string, sheet: SheetSpec, dt: number, duration: number) {
  return {
    version: '2.3',
    metadata: {
      created: '2026-12-15T00:00:00.000Z',
      description,
    },
    libraries: [{ id: LIB_ID }],
    globalSettings: {
      simulationTimeStep: dt,
      simulationDuration: duration,
      integrationAlgorithm: 'rk4',
      debugMath: false,
    },
    parameters: [],
    dataStores: [],
    sheets: [sheet],
  }
}

// ---------------------------------------------------------------------------
// Write all files to LIB_ROOT
// ---------------------------------------------------------------------------

function main() {
  const built = [
    buildRigidBody6DofFixed(),
    buildNedQuatToEuler(),
    buildNedEulerToQuat(),
    buildNedQuatToDcm(),
    buildWindAngles(),
  ]

  const manifestComponents: Array<{ id: string; path: string; category: string; tags: string[] }> = []

  for (const item of built) {
    const cid = item.doc.id
    const compDir = path.join(LIB_ROOT, 'components', cid)
    const testDir = path.join(compDir, 'tests')
    fs.mkdirSync(testDir, { recursive: true })

    fs.writeFileSync(path.join(compDir, 'component.json'), JSON.stringify(item.doc, null, 2) + '\n')
    fs.writeFileSync(path.join(compDir, 'README.md'), item.readme)
    for (const t of item.tests) {
      fs.writeFileSync(path.join(testDir, t.file), JSON.stringify(t.data, null, 2) + '\n')
    }

    manifestComponents.push({
      id: cid,
      path: `components/${cid}/component.json`,
      category: item.doc.category,
      tags: ['aiaa', 'ned', item.doc.category.toLowerCase()],
    })
  }

  const manifest = {
    format: 'obliq-component-library',
    schemaVersion: '1.0',
    id: LIB_ID,
    name: 'Obliq Engineering Core',
    description:
      'Starter ANSI/AIAA R-004-1992 engineering component library: 6-DOF quaternion rigid body kinematics, NED orientation transforms, and wind angles.',
    version: '0.1.0',
    minObliqVersion: '3.10.0',
    license: 'MIT',
    categories: ['Kinematics', 'Transforms', 'Aerodynamics'],
    components: manifestComponents,
  }
  fs.writeFileSync(path.join(LIB_ROOT, 'obliq-library.json'), JSON.stringify(manifest, null, 2) + '\n')

  const examplesDir = path.join(LIB_ROOT, 'examples')
  fs.mkdirSync(examplesDir, { recursive: true })
  fs.writeFileSync(
    path.join(examplesDir, 'vehicle_kinematics_integration.json'),
    JSON.stringify(buildIntegratedExample(), null, 2) + '\n'
  )

  console.log(`Built ${built.length} components and 1 integrated example in ${LIB_ROOT}`)
}

main()

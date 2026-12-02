/**
 * Native C numeric tests for `orientation_conversion` (all 6 modes, gimbal lock,
 * all 4 Shepperd branches) and `body2quaternion_rates` (RK4 kinematic integration).
 *
 * Verified against independent analytical formulas in TypeScript.
 */

import * as fs from 'fs'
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

/** Independent analytical aerospace ZYX DCM: R_x(phi) * R_y(theta) * R_z(psi). */
function expectedEulerToDcm(phi: number, theta: number, psi: number): number[][] {
  const cp = Math.cos(phi), sp = Math.sin(phi)
  const ct = Math.cos(theta), st = Math.sin(theta)
  const cy = Math.cos(psi), sy = Math.sin(psi)
  return [
    [ct * cy, ct * sy, -st],
    [sp * st * cy - cp * sy, sp * st * sy + cp * cy, sp * ct],
    [cp * st * cy + sp * sy, cp * st * sy - sp * cy, cp * ct]
  ]
}

describe('OrientationConversion & Body2QuaternionRates (native C)', () => {
  const tempDirs: string[] = []

  afterAll(() => {
    for (const dir of tempDirs) {
      cleanupNativeDir(dir)
    }
  })

  it('matches analytical ZYX DCM and round-trips across all 6 orientation_conversion modes', () => {
    // Chain: (phi, theta, psi) -> euler_to_dcm -> dcm_to_euler
    //                                          -> dcm_to_quat -> quat_to_dcm
    //                                                         -> quat_to_euler
    //        (phi, theta, psi) -> euler_to_quat -> quat_to_dcm2
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('phi', 'input_port', 'phi', { portName: 'phi', dataType: 'double' }),
          b('theta', 'input_port', 'theta', { portName: 'theta', dataType: 'double' }),
          b('psi', 'input_port', 'psi', { portName: 'psi', dataType: 'double' }),
          b('e2d', 'orientation_conversion', 'E2D', { conversionType: 'euler_to_dcm' }),
          b('d2e', 'orientation_conversion', 'D2E', { conversionType: 'dcm_to_euler' }),
          b('d2q', 'orientation_conversion', 'D2Q', { conversionType: 'dcm_to_quat' }),
          b('q2e', 'orientation_conversion', 'Q2E', { conversionType: 'quat_to_euler' }),
          b('q2d', 'orientation_conversion', 'Q2D', { conversionType: 'quat_to_dcm' }),
          b('e2q', 'orientation_conversion', 'E2Q', { conversionType: 'euler_to_quat' }),
          b('e2q2d', 'orientation_conversion', 'E2Q2D', { conversionType: 'quat_to_dcm' })
        ],
        connections: [
          w('w1', 'phi', 'e2d', 0, 0),
          w('w2', 'theta', 'e2d', 0, 1),
          w('w3', 'psi', 'e2d', 0, 2),
          w('w4', 'e2d', 'd2e', 0, 0),
          w('w5', 'e2d', 'd2q', 0, 0),
          w('w6', 'd2q', 'q2e', 0, 0),
          w('w7', 'd2q', 'q2d', 0, 0),
          w('w8', 'phi', 'e2q', 0, 0),
          w('w9', 'theta', 'e2q', 0, 1),
          w('w10', 'psi', 'e2q', 0, 2),
          w('w11', 'e2q', 'e2q2d', 0, 0)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    // Test angles covering:
    // 1. General attitude (trace > 0)
    // 2. Roll near pi (R00 dominant Shepperd branch)
    // 3. Pitch near 0, yaw near pi (R22 dominant Shepperd branch)
    // 4. Roll pi, yaw pi (R11 dominant Shepperd branch)
    // 5. Gimbal lock at theta = +pi/2 and -pi/2
    const testCases: Array<[string, number, number, number]> = [
      ['general', 0.35, -0.42, 1.15],
      ['roll_pi', 3.05, 0.1, 0.05],
      ['yaw_pi', 0.05, -0.1, 3.05],
      ['roll_yaw_pi', 3.05, 0.05, 3.05],
      ['gimbal_pos', 0.4, Math.PI / 2, 0.7],
      ['gimbal_neg', -0.3, -Math.PI / 2, 0.5]
    ]

    const casesC = testCases
      .map(
        ([label, phi, theta, psi]) => `
  model.inputs.phi = ${phi};
  model.inputs.theta = ${theta};
  model.inputs.psi = ${psi};
  orient_conv_step(&model);
  printf("${label}|");
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) printf("%.12g,", model.signals.E2D[i][j]);
  printf("|");
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) printf("%.12g,", model.signals.Q2D[i][j]);
  printf("|");
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) printf("%.12g,", model.signals.E2Q2D[i][j]);
  printf("|%.12g,%.12g,%.12g|%.12g,%.12g,%.12g|%.12g,%.12g,%.12g,%.12g\\n",
    model.signals.D2E[0], model.signals.D2E[1], model.signals.D2E[2],
    model.signals.Q2E[0], model.signals.Q2E[1], model.signals.Q2E[2],
    model.signals.D2Q[0][0], model.signals.D2Q[1][0], model.signals.D2Q[2][0], model.signals.D2Q[3][0]);`
      )
      .join('\n')

    const res = compileAndRunNative({
      modelName: 'orient_conv',
      sheets,
      smokeMainBody: `${casesC}\n  return 0;`
    })
    tempDirs.push(res.outDir)

    const lines = res.stdout.trim().split('\n')
    expect(lines).toHaveLength(testCases.length)

    lines.forEach((line, idx) => {
      const [label, phi, theta, psi] = testCases[idx]
      const parts = line.split('|')
      expect(parts[0]).toBe(label)

      const parseNums = (s: string) => s.split(',').filter(Boolean).map(Number)
      const e2d = parseNums(parts[1])
      const q2d = parseNums(parts[2])
      const e2q2d = parseNums(parts[3])
      const d2e = parseNums(parts[4])
      const q2e = parseNums(parts[5])
      const d2q = parseNums(parts[6])

      // 1. E2D matches independent analytical ZYX DCM
      const expectedDcm = expectedEulerToDcm(phi, theta, psi).flat()
      for (let k = 0; k < 9; k++) {
        expect(e2d[k]).toBeCloseTo(expectedDcm[k], 10)
      }

      // 2. Unit quaternion norm from dcm_to_quat across all 4 Shepperd branches
      const qNorm = Math.hypot(d2q[0], d2q[1], d2q[2], d2q[3])
      expect(qNorm).toBeCloseTo(1.0, 10)

      // 3. Round-trip DCMs agree: E2D == (D2Q -> Q2D) == (E2Q -> Q2D)
      for (let k = 0; k < 9; k++) {
        expect(q2d[k]).toBeCloseTo(expectedDcm[k], 9)
        expect(e2q2d[k]).toBeCloseTo(expectedDcm[k], 9)
      }

      // 4. Non-gimbal-lock cases round-trip Euler angles directly; gimbal lock reconstructs identical DCM
      if (!label.startsWith('gimbal')) {
        expect(d2e[0]).toBeCloseTo(phi, 9)
        expect(d2e[1]).toBeCloseTo(theta, 9)
        expect(d2e[2]).toBeCloseTo(psi, 9)
        expect(q2e[0]).toBeCloseTo(phi, 9)
        expect(q2e[1]).toBeCloseTo(theta, 9)
        expect(q2e[2]).toBeCloseTo(psi, 9)
      } else {
        // At gimbal lock, both dcm_to_euler and quat_to_euler must reconstruct the exact original DCM (issue #15).
        const reconD2E = expectedEulerToDcm(d2e[0], d2e[1], d2e[2]).flat()
        const reconQ2E = expectedEulerToDcm(q2e[0], q2e[1], q2e[2]).flat()
        for (let k = 0; k < 9; k++) {
          expect(reconD2E[k]).toBeCloseTo(expectedDcm[k], 6)
          expect(reconQ2E[k]).toBeCloseTo(expectedDcm[k], 6)
        }
        expect(q2e[1]).toBeCloseTo(theta, 6)
      }
    })
  })

  it('integrates body2quaternion_rates with RK4 matching analytical constant-rate rotation', () => {
    // Pure roll rate P = 0.5 rad/s from identity q(0) = [1, 0, 0, 0]:
    // Analytical solution: q(t) = [cos(P*t/2), sin(P*t/2), 0, 0]
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('p', 'input_port', 'P', { portName: 'P', dataType: 'double' }),
          b('q', 'input_port', 'Q', { portName: 'Q', dataType: 'double' }),
          b('r', 'input_port', 'R', { portName: 'R', dataType: 'double' }),
          b('b2q', 'body2quaternion_rates', 'QDot', {}),
          b('intq', 'integrator', 'Quat', {
            initialValue: [[1.0], [0.0], [0.0], [0.0]]
          })
        ],
        connections: [
          w('w1', 'intq', 'b2q', 0, 0),
          w('w2', 'p', 'b2q', 0, 1),
          w('w3', 'q', 'b2q', 0, 2),
          w('w4', 'r', 'b2q', 0, 3),
          w('w5', 'b2q', 'intq', 0, 0)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const dt = 0.01
    const steps = 100 // t = 1.0s
    const P = 0.5

    // Output-before-update step convention: the k-th step outputs state at t = (k - 1) * dt.
    // Stepping `steps + 1` times outputs the RK4-integrated state at t = steps * dt = 1.0s.
    const res = compileAndRunNative({
      modelName: 'quat_kinematics',
      sheets,
      dt,
      integrationAlgorithm: 'rk4',
      smokeMainBody: `
  model.inputs.P = ${P};
  model.inputs.Q = 0.0;
  model.inputs.R = 0.0;
  quat_kinematics_seed_from_inputs(&model);
  for (int k = 0; k <= ${steps}; k++) {
    quat_kinematics_step(&model);
  }
  printf("%.12g,%.12g,%.12g,%.12g\\n",
    model.signals.Quat[0][0], model.signals.Quat[1][0],
    model.signals.Quat[2][0], model.signals.Quat[3][0]);
  return 0;`
    })
    tempDirs.push(res.outDir)

    const [q0, q1, q2, q3] = res.stdout.trim().split(',').map(Number)
    const t = dt * steps
    expect(q0).toBeCloseTo(Math.cos((P * t) / 2), 8)
    expect(q1).toBeCloseTo(Math.sin((P * t) / 2), 8)
    expect(q2).toBeCloseTo(0, 10)
    expect(q3).toBeCloseTo(0, 10)
    expect(Math.hypot(q0, q1, q2, q3)).toBeCloseTo(1.0, 8)
  })
})

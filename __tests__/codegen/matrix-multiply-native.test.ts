/**
 * Native C numeric tests for `matrix_multiply` across scalar, vector,
 * row-matrix, and 2D matrix combinations.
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

describe('MatrixMultiplyBlockModule (native C)', () => {
  const tempDirs: string[] = []

  afterAll(() => {
    for (const dir of tempDirs) {
      cleanupNativeDir(dir)
    }
  })

  it('computes scalar, vector, row-matrix, matrix-vector, and matrix-matrix products accurately', () => {
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('s', 'input_port', 's', { portName: 's', dataType: 'double' }),
          b('v1', 'input_port', 'v1', { portName: 'v1', dataType: 'double[3]' }),
          b('v2', 'input_port', 'v2', { portName: 'v2', dataType: 'double[3]' }),
          b('row', 'input_port', 'row', { portName: 'row', dataType: 'double[1][3]' }),
          b('A', 'input_port', 'A', { portName: 'A', dataType: 'double[2][3]' }),
          b('B', 'input_port', 'B', { portName: 'B', dataType: 'double[3][2]' }),

          // Scalar * vector -> double[3]
          b('sv', 'matrix_multiply', 'SV'),
          // Vector * vector (element-wise) -> double[3]
          b('vv', 'matrix_multiply', 'VV'),
          // Row [1][3] * vector [3] (dot product) -> double
          b('rv', 'matrix_multiply', 'RV'),
          // Vector [3] * Row [1][3] (outer product) -> double[3][3]
          b('vr', 'matrix_multiply', 'VR'),
          // Matrix [2][3] * Vector [3] -> double[2]
          b('mv', 'matrix_multiply', 'MV'),
          // Matrix [2][3] * Matrix [3][2] -> double[2][2]
          b('mm', 'matrix_multiply', 'MM'),
          // Scalar * Matrix [2][3] -> double[2][3]
          b('sm', 'matrix_multiply', 'SM')
        ],
        connections: [
          w('w1', 's', 'sv', 0, 0),
          w('w2', 'v1', 'sv', 0, 1),

          w('w3', 'v1', 'vv', 0, 0),
          w('w4', 'v2', 'vv', 0, 1),

          w('w5', 'row', 'rv', 0, 0),
          w('w6', 'v1', 'rv', 0, 1),

          w('w7', 'v1', 'vr', 0, 0),
          w('w8', 'row', 'vr', 0, 1),

          w('w9', 'A', 'mv', 0, 0),
          w('w10', 'v1', 'mv', 0, 1),

          w('w11', 'A', 'mm', 0, 0),
          w('w12', 'B', 'mm', 0, 1),

          w('w13', 's', 'sm', 0, 0),
          w('w14', 'A', 'sm', 0, 1)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    // Inputs:
    // s = 3
    // v1 = [1, 2, 3], v2 = [4, 5, 6]
    // row = [[10, 20, 30]]
    // A = [[1, 2, 3], [4, 5, 6]]
    // B = [[7, 8], [9, 10], [11, 12]]
    const res = compileAndRunNative({
      modelName: 'matmul_test',
      sheets,
      smokeMainBody: `
  model.inputs.s = 3.0;
  model.inputs.v1[0] = 1; model.inputs.v1[1] = 2; model.inputs.v1[2] = 3;
  model.inputs.v2[0] = 4; model.inputs.v2[1] = 5; model.inputs.v2[2] = 6;
  model.inputs.row[0][0] = 10; model.inputs.row[0][1] = 20; model.inputs.row[0][2] = 30;
  model.inputs.A[0][0] = 1; model.inputs.A[0][1] = 2; model.inputs.A[0][2] = 3;
  model.inputs.A[1][0] = 4; model.inputs.A[1][1] = 5; model.inputs.A[1][2] = 6;
  model.inputs.B[0][0] = 7;  model.inputs.B[0][1] = 8;
  model.inputs.B[1][0] = 9;  model.inputs.B[1][1] = 10;
  model.inputs.B[2][0] = 11; model.inputs.B[2][1] = 12;

  matmul_test_step(&model);

  printf("SV:%.12g,%.12g,%.12g\\n", model.signals.SV[0], model.signals.SV[1], model.signals.SV[2]);
  printf("VV:%.12g,%.12g,%.12g\\n", model.signals.VV[0], model.signals.VV[1], model.signals.VV[2]);
  printf("RV:%.12g\\n", model.signals.RV);
  printf("VR:%.12g,%.12g,%.12g,%.12g\\n", model.signals.VR[0][0], model.signals.VR[0][2], model.signals.VR[2][0], model.signals.VR[2][2]);
  printf("MV:%.12g,%.12g\\n", model.signals.MV[0], model.signals.MV[1]);
  printf("MM:%.12g,%.12g,%.12g,%.12g\\n", model.signals.MM[0][0], model.signals.MM[0][1], model.signals.MM[1][0], model.signals.MM[1][1]);
  printf("SM:%.12g,%.12g\\n", model.signals.SM[0][1], model.signals.SM[1][2]);
  return 0;`
    })
    tempDirs.push(res.outDir)

    const map = new Map<string, number[]>()
    for (const line of res.stdout.trim().split('\n')) {
      const [key, rest] = line.split(':')
      map.set(key, rest.split(',').map(Number))
    }

    expect(map.get('SV')).toEqual([3, 6, 9])
    expect(map.get('VV')).toEqual([4, 10, 18])
    expect(map.get('RV')).toEqual([140]) // 10*1 + 20*2 + 30*3
    expect(map.get('VR')).toEqual([10, 30, 30, 90]) // outer product corners
    expect(map.get('MV')).toEqual([14, 32]) // [1+4+9, 4+10+18]
    // A * B = [[1*7+2*9+3*11, 1*8+2*10+3*12], [4*7+5*9+6*11, 4*8+5*10+6*12]] = [[58, 64], [139, 154]]
    expect(map.get('MM')).toEqual([58, 64, 139, 154])
    expect(map.get('SM')).toEqual([6, 18]) // 3*A[0][1]=6, 3*A[1][2]=18
  })

  it('handles flat column-major 3x3 DCM (double[9]) in Cases 6, 7, 13, and 14 (issue #16)', () => {
    // Column-major 3x3 matrix M:
    //   [ 1  4  7 ]
    //   [ 2  5  8 ]   stored as [1, 2, 3, 4, 5, 6, 7, 8, 9]
    //   [ 3  6  9 ]
    // Column-major 3x3 matrix N:
    //   [ 2  0  1 ]
    //   [ 0  3  0 ]   stored as [2, 0, 1, 0, 3, 0, 1, 0, 4]
    //   [ 1  0  4 ]
    const sheets: Sheet[] = [
      {
        id: 'main',
        name: 'Main',
        blocks: [
          b('s', 'input_port', 's', { portName: 's', dataType: 'double' }),
          b('row', 'input_port', 'row', { portName: 'row', dataType: 'double[1][3]' }),
          b('M', 'input_port', 'M', { portName: 'M', dataType: 'double[9]' }),
          b('N', 'input_port', 'N', { portName: 'N', dataType: 'double[9]' }),
          b('P', 'input_port', 'P', { portName: 'P', dataType: 'double[3][3]' }),

          b('sM', 'matrix_multiply', 'SM'),      // Case 6: scalar * flat9
          b('Ms', 'matrix_multiply', 'MS'),      // Case 7: flat9 * scalar
          b('rM', 'matrix_multiply', 'RM'),      // Case 13: row[1][3] * flat9
          b('MN', 'matrix_multiply', 'MN'),      // Case 14: flat9 * flat9
          b('MP', 'matrix_multiply', 'MP'),      // Case 14: flat9 * 2D[3][3]
          b('PM', 'matrix_multiply', 'PM')       // Case 14: 2D[3][3] * flat9
        ],
        connections: [
          w('w1', 's', 'sM', 0, 0), w('w2', 'M', 'sM', 0, 1),
          w('w3', 'M', 'Ms', 0, 0), w('w4', 's', 'Ms', 0, 1),
          w('w5', 'row', 'rM', 0, 0), w('w6', 'M', 'rM', 0, 1),
          w('w7', 'M', 'MN', 0, 0), w('w8', 'N', 'MN', 0, 1),
          w('w9', 'M', 'MP', 0, 0), w('w10', 'P', 'MP', 0, 1),
          w('w11', 'P', 'PM', 0, 0), w('w12', 'M', 'PM', 0, 1)
        ],
        extents: { width: 1000, height: 800 }
      }
    ]

    const res = compileAndRunNative({
      modelName: 'matmul_flat9_test',
      sheets,
      smokeMainBody: `
  model.inputs.s = 2.0;
  model.inputs.row[0][0] = 1; model.inputs.row[0][1] = 2; model.inputs.row[0][2] = 3;
  for (int i = 0; i < 9; i++) model.inputs.M[i] = (double)(i + 1);
  double nvals[9] = {2, 0, 1, 0, 3, 0, 1, 0, 4};
  for (int i = 0; i < 9; i++) model.inputs.N[i] = nvals[i];
  // P = [[0, 1, 0], [0, 0, 1], [1, 0, 0]] (cyclic row permutation)
  model.inputs.P[0][0] = 0; model.inputs.P[0][1] = 1; model.inputs.P[0][2] = 0;
  model.inputs.P[1][0] = 0; model.inputs.P[1][1] = 0; model.inputs.P[1][2] = 1;
  model.inputs.P[2][0] = 1; model.inputs.P[2][1] = 0; model.inputs.P[2][2] = 0;

  matmul_flat9_test_step(&model);

  printf("SM:%.12g,%.12g,%.12g\\n", model.signals.SM[0][1], model.signals.SM[1][0], model.signals.SM[2][2]);
  printf("MS:%.12g,%.12g,%.12g\\n", model.signals.MS[0][1], model.signals.MS[1][0], model.signals.MS[2][2]);
  printf("RM:%.12g,%.12g,%.12g\\n", model.signals.RM[0][0], model.signals.RM[0][1], model.signals.RM[0][2]);
  printf("MN:%.12g,%.12g,%.12g,%.12g\\n",
    model.signals.MN[0][0], model.signals.MN[0][1], model.signals.MN[0][2], model.signals.MN[2][2]);
  printf("MP:%.12g,%.12g,%.12g\\n", model.signals.MP[0][0], model.signals.MP[0][1], model.signals.MP[0][2]);
  printf("PM:%.12g,%.12g,%.12g\\n", model.signals.PM[0][0], model.signals.PM[1][0], model.signals.PM[2][0]);
  return 0;`
    })
    tempDirs.push(res.outDir)

    const map = new Map<string, number[]>()
    for (const line of res.stdout.trim().split('\n')) {
      const [key, rest] = line.split(':')
      map.set(key, rest.split(',').map(Number))
    }

    // M[0][1]=4, M[1][0]=2, M[2][2]=9 -> *2 = [8, 4, 18]
    expect(map.get('SM')).toEqual([8, 4, 18])
    expect(map.get('MS')).toEqual([8, 4, 18])
    // [1, 2, 3] * [[1,4,7],[2,5,8],[3,6,9]] = [1+4+9, 4+10+18, 7+16+27] = [14, 32, 50]
    expect(map.get('RM')).toEqual([14, 32, 50])
    // M * N:
    // row 0: [1*2+4*0+7*1, 1*0+4*3+7*0, 1*1+4*0+7*4] = [9, 12, 29]
    // (2,2): 3*1 + 6*0 + 9*4 = 39
    expect(map.get('MN')).toEqual([9, 12, 29, 39])
    // M * P shifts columns: row 0 of M=[1,4,7] -> [7, 1, 4]
    expect(map.get('MP')).toEqual([7, 1, 4])
    // P * M shifts rows: col 0 of M=[1,2,3]^T -> [2, 3, 1]^T
    expect(map.get('PM')).toEqual([2, 3, 1])
  })
})

/**
 * Tests for minimal authoring JSON normalization (src/lib/modelNormalizer.ts)
 * and JSON Schema exports.
 */

import * as fs from 'fs'
import * as path from 'path'
import { formatC99Initializer, normalizeModelData } from '@/lib/modelNormalizer'
import { ModelDataSchema } from '@/lib/modelSchema'
import { validateMultiSheetTypeCompatibility } from '@/lib/multiSheetTypeValidator'

describe('modelNormalizer — authoring JSON & C99 initializer normalization', () => {
  test('formats numbers, booleans, 1D arrays, and 2D arrays into C99 initializers', () => {
    expect(formatC99Initializer(9.81)).toBe('9.81')
    expect(formatC99Initializer(true)).toBe('true')
    expect(formatC99Initializer([0, 0, 9.81])).toBe('{0, 0, 9.81}')
    expect(formatC99Initializer([[1, 0], [0, 1]])).toBe('{{1, 0}, {0, 1}}')
    expect(formatC99Initializer('{1.0, 2.0}')).toBe('{1.0, 2.0}')
  })

  test('normalizes minimal authoring JSON (omitted boilerplate, block/port names, JSON-array initializers)', () => {
    const minimal = {
      parameters: [
        { name: 'g_ned_mps2', dataType: 'double[3]', defaultValue: [0, 0, 9.81] },
      ],
      dataStores: [
        { name: 'state_vec', dataType: 'double[3]', initialValue: [1, 2, 3] },
      ],
      sheets: [
        {
          blocks: [
            {
              type: 'source',
              name: 'Accel_mps2',
              parameters: { signalType: 'constant', dataType: 'double[3]', value: [0, 0, 9.81] },
            },
            {
              type: 'subsystem',
              name: 'DoubleVec',
              parameters: {
                inputPortSpecs: [
                  { name: 'u_mps2', dataType: 'double[3]' },
                  { name: 'bias_mps2', dataType: 'double[3]', defaultValue: [0, 0, 0] },
                ],
                outputPortSpecs: [
                  { name: 'y_mps2', dataType: 'double[3]' },
                ],
                sheets: [
                  {
                    blocks: [
                      { type: 'input_port', name: 'u_mps2', parameters: { portName: 'u_mps2', dataType: 'double[3]' } },
                      { type: 'input_port', name: 'bias_mps2', parameters: { portName: 'bias_mps2', dataType: 'double[3]', defaultValue: [0, 0, 0] } },
                      { type: 'scale', name: 'Two', parameters: { gain: 2.0 } },
                      { type: 'output_port', name: 'y_mps2', parameters: { portName: 'y_mps2', dataType: 'double[3]' } },
                    ],
                    connections: [
                      { sourceBlock: 'u_mps2', targetBlock: 'Two' },
                      { sourceBlock: 'Two', targetBlock: 'y_mps2' },
                    ],
                  },
                ],
              },
            },
            { type: 'signal_display', name: 'OutDisplay', parameters: {} },
          ],
          connections: [
            { sourceBlock: 'Accel_mps2', targetBlock: 'DoubleVec', targetPort: 'u_mps2' },
            { sourceBlock: 'DoubleVec', sourcePort: 'y_mps2', targetBlock: 'OutDisplay' },
          ],
        },
      ],
    }

    const { data, issues, portErrors } = normalizeModelData(minimal)
    expect(issues).toEqual([])
    expect(portErrors).toEqual([])

    // Defaults populated
    expect(data.version).toBe('2.3')
    expect((data as any).metadata.created).toBeTruthy()
    expect((data as any).globalSettings.simulationTimeStep).toBe(0.01)
    expect((data as any).parameters[0].defaultValue).toBe('{0, 0, 9.81}')
    expect((data as any).dataStores[0].initialValue).toBe('{1, 2, 3}')

    const mainSheet = (data as any).sheets[0]
    expect(mainSheet.id).toBe('main')
    expect(mainSheet.extents).toEqual({ width: 1000, height: 800 })
    expect(mainSheet.blocks[0].position).toEqual({ x: 0, y: 0 })
    expect(mainSheet.blocks[1].parameters.inputPortSpecs[1].defaultValue).toBe('{0, 0, 0}')
    expect(mainSheet.connections[0].sourcePortIndex).toBe(0)
    expect(mainSheet.connections[0].targetPortIndex).toBe(0)
    expect(mainSheet.connections[1].sourcePortIndex).toBe(0)
    expect(mainSheet.connections[1].targetPortIndex).toBe(0)

    // Passes strict canonical ModelDataSchema + multi-sheet type check
    const parsed = ModelDataSchema.safeParse(data)
    expect(parsed.success).toBe(true)

    const typeCheck = validateMultiSheetTypeCompatibility([mainSheet])
    expect(typeCheck.errors).toEqual([])
    expect(typeCheck.warnings).toEqual([])
  })

  test('reports clear errors for unknown or ambiguous sourceBlock names', () => {
    const bad = {
      sheets: [
        {
          blocks: [
            { id: 'a1', type: 'source', name: 'Dup', parameters: { signalType: 'constant', value: 1 } },
            { id: 'a2', type: 'source', name: 'Dup', parameters: { signalType: 'constant', value: 2 } },
            { id: 'd1', type: 'signal_display', name: 'Disp', parameters: {} },
          ],
          connections: [
            { sourceBlock: 'Dup', targetBlock: 'Disp' },
            { sourceBlock: 'Missing', targetBlock: 'Disp' },
          ],
        },
      ],
    }
    const { issues } = normalizeModelData(bad)
    expect(issues.length).toBe(2)
    expect(issues[0].message).toMatch(/Ambiguous block name "Dup"/)
    expect(issues[1].message).toMatch(/No block named "Missing"/)
  })

  test('exported JSON Schemas exist and parse as valid Draft 2020-12 schemas', () => {
    for (const file of [
      'obliq-model.schema.json',
      'obliq-component.schema.json',
      'obliq-library.schema.json',
    ]) {
      const full = path.resolve(process.cwd(), 'schemas', file)
      expect(fs.existsSync(full)).toBe(true)
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'))
      expect(parsed.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
      expect(parsed.type).toBe('object')
    }
  })
})

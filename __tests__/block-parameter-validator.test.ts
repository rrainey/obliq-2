/**
 * @jest-environment node
 */
/**
 * Unit and API regression tests for issue #14:
 * - scale preserves `gain` (and parameter refs / legacy `factor`)
 * - source preserves `signalType` and waveform parameters
 * - input_port and output_port validate and preserve `portName`
 * - sum with `numInputs` via addBlock derives matching `signs` and port count
 * - cross, dot, and mag do not fall through into relay parameters
 * - subsystem accepts both C99 initializer and numeric parameter schemas across strategies
 * - updateBlockParameter validates `defaultValue` with isValidC99Initializer
 */

import { BlockTypes } from '@/lib/blockTypeRegistry'
import { validateBlockParameters } from '@/lib/blockParameterValidator'
import { createBlock } from '@/lib/blockFactory'
import { setupInProcessApiTest, uniqueModelName, type InProcessApiTestEnv } from './support'

describe('blockParameterValidator & block-parameter fixes (issue #14)', () => {
  describe('validateBlockParameters unit checks', () => {
    it('scale validates and preserves gain (numeric, param ref, and legacy factor alias)', () => {
      const num = validateBlockParameters(BlockTypes.SCALE, { gain: 2.5 })
      expect(num.valid).toBe(true)
      expect(num.sanitizedParameters?.gain).toBe(2.5)
      expect(num.sanitizedParameters?.factor).toBeUndefined()

      const paramRef = validateBlockParameters(BlockTypes.SCALE, {
        gain: 'K_p',
        useParameter: true,
        parameterName: 'K_p'
      })
      expect(paramRef.valid).toBe(true)
      expect(paramRef.sanitizedParameters).toMatchObject({
        gain: 'K_p',
        useParameter: true,
        parameterName: 'K_p'
      })

      const legacy = validateBlockParameters(BlockTypes.SCALE, { factor: 4 })
      expect(legacy.valid).toBe(true)
      expect(legacy.sanitizedParameters?.gain).toBe(4)

      const def = validateBlockParameters(BlockTypes.SCALE, {})
      expect(def.valid).toBe(true)
      expect(def.sanitizedParameters?.gain).toBe(1)

      const bad = validateBlockParameters(BlockTypes.SCALE, { gain: 'not a valid gain!' })
      expect(bad.valid).toBe(false)
    })

    it('source preserves signalType and all waveform parameters', () => {
      const sine = validateBlockParameters(BlockTypes.SOURCE, {
        signalType: 'sine',
        frequency: 2.5,
        amplitude: 3.0,
        phase: 0.5,
        offset: -1.0,
        dataType: 'double'
      })
      expect(sine.valid).toBe(true)
      expect(sine.sanitizedParameters).toMatchObject({
        signalType: 'sine',
        frequency: 2.5,
        amplitude: 3.0,
        phase: 0.5,
        offset: -1.0,
        dataType: 'double'
      })

      const step = validateBlockParameters(BlockTypes.SOURCE, {
        signalType: 'step',
        stepTime: 0.25,
        stepValue: 10.0
      })
      expect(step.valid).toBe(true)
      expect(step.sanitizedParameters).toMatchObject({
        signalType: 'step',
        stepTime: 0.25,
        stepValue: 10.0
      })

      const badType = validateBlockParameters(BlockTypes.SOURCE, { signalType: 'sawtooth' })
      expect(badType.valid).toBe(false)
    })

    it('input_port and output_port validate and preserve portName', () => {
      const inp = validateBlockParameters(BlockTypes.INPUT_PORT, {
        portName: 'throttle_cmd',
        dataType: 'double[4]',
        defaultValue: 0
      })
      expect(inp.valid).toBe(true)
      expect(inp.sanitizedParameters).toMatchObject({
        portName: 'throttle_cmd',
        dataType: 'double[4]',
        defaultValue: 0
      })
      expect(inp.sanitizedParameters?.signalName).toBeUndefined()

      const outp = validateBlockParameters(BlockTypes.OUTPUT_PORT, { portName: 'omega_rps' })
      expect(outp.valid).toBe(true)
      expect(outp.sanitizedParameters?.portName).toBe('omega_rps')
      expect(outp.sanitizedParameters?.signalName).toBeUndefined()

      // Invalid C identifier rejected
      expect(validateBlockParameters(BlockTypes.OUTPUT_PORT, { portName: '123bad' }).valid).toBe(false)
      expect(validateBlockParameters(BlockTypes.INPUT_PORT, { portName: 'bad name' }).valid).toBe(false)
    })

    it('sum createBlock + validateBlockParameters honors numInputs without signs', () => {
      const sum4 = createBlock(BlockTypes.SUM, { parameters: { numInputs: 4 } })
      expect(sum4.inputs).toHaveLength(4)
      expect(sum4.parameters.signs).toBe('++++')

      const validated = validateBlockParameters(BlockTypes.SUM, sum4.parameters)
      expect(validated.valid).toBe(true)
      expect(validated.sanitizedParameters?.numInputs).toBe(4)
      expect(validated.sanitizedParameters?.signs).toBe('++++')
    })

    it('cross, dot, and mag do not inherit relay parameters', () => {
      for (const type of [BlockTypes.CROSS, BlockTypes.DOT, BlockTypes.MAG]) {
        const res = validateBlockParameters(type, {})
        expect(res.valid).toBe(true)
        expect(res.sanitizedParameters?.onThreshold).toBeUndefined()
        expect(res.sanitizedParameters?.offThreshold).toBeUndefined()
        expect(res.sanitizedParameters?.onOutput).toBeUndefined()
        expect(res.sanitizedParameters?.offOutput).toBeUndefined()
        expect(res.sanitizedParameters?.initialOn).toBeUndefined()
      }
    })

    it('subsystem validates both C99 initializer and numeric parameter schemas even on flatten strategy', () => {
      const c99Res = validateBlockParameters(BlockTypes.SUBSYSTEM, {
        codeGenStrategy: 'flatten',
        parameters: [
          { name: 'gain', dataType: 'double', defaultValue: '2.5' },
          { name: 'vec', dataType: 'double[3]', defaultValue: '{1, 2, 3}' }
        ]
      })
      expect(c99Res.valid).toBe(true)
      expect(c99Res.sanitizedParameters?.parameters).toEqual([
        { name: 'gain', dataType: 'double', defaultValue: '2.5' },
        { name: 'vec', dataType: 'double[3]', defaultValue: '{1, 2, 3}' }
      ])

      const numRes = validateBlockParameters(BlockTypes.SUBSYSTEM, {
        codeGenStrategy: 'segregated',
        parameters: [{ name: 'kp', signalType: 'double', value: 1.5 }]
      })
      expect(numRes.valid).toBe(true)
      expect(numRes.sanitizedParameters?.parameters).toEqual([
        { name: 'kp', signalType: 'double', value: 1.5 }
      ])

      const badC99 = validateBlockParameters(BlockTypes.SUBSYSTEM, {
        codeGenStrategy: 'segregated',
        parameters: [{ name: 'bad', dataType: 'double[3]', defaultValue: '{1, 2}' }]
      })
      expect(badC99.valid).toBe(false)
    })
  })

  describe('Model Builder API end-to-end persistence', () => {
    let env: InProcessApiTestEnv
    let modelId: string

    beforeAll(async () => {
      env = setupInProcessApiTest('obliq-issue14-')
      const created = await env.client.createModel(uniqueModelName('Issue14'))
      modelId = created.data.id
    })

    afterAll(() => {
      env.cleanup()
    })

    it('persists scale gain, source waveform, portName, sum numInputs, and clean vector blocks', async () => {
      const scale = await env.client.addBlock(modelId, 'main', 'scale', {
        name: 'GainK',
        parameters: { gain: 3.75 }
      })
      expect(scale.success).toBe(true)
      expect(scale.data.block.parameters.gain).toBe(3.75)

      const src = await env.client.addBlock(modelId, 'main', 'source', {
        name: 'Sine1',
        parameters: { signalType: 'sine', frequency: 5, amplitude: 2 }
      })
      expect(src.success).toBe(true)
      expect(src.data.block.parameters).toMatchObject({
        signalType: 'sine',
        frequency: 5,
        amplitude: 2
      })

      const outp = await env.client.addBlock(modelId, 'main', 'output_port', {
        name: 'OutY',
        parameters: { portName: 'y_out' }
      })
      expect(outp.success).toBe(true)
      expect(outp.data.block.parameters.portName).toBe('y_out')

      const sum4 = await env.client.addBlock(modelId, 'main', 'sum', {
        name: 'SumFour',
        parameters: { numInputs: 4 }
      })
      expect(sum4.success).toBe(true)
      expect(sum4.data.block.parameters.numInputs).toBe(4)
      expect(sum4.data.block.ports.inputs).toHaveLength(4)

      const mag = await env.client.addBlock(modelId, 'main', 'mag', { name: 'Norm' })
      expect(mag.success).toBe(true)
      expect(mag.data.block.parameters.onThreshold).toBeUndefined()
    })

    it('rejects invalid C99 defaultValue in updateBlockParameter and allows subsystem updateBlockParameters after addBlockParameter', async () => {
      const sub = await env.client.addBlock(modelId, 'main', 'subsystem', { name: 'ParamSub' })
      const subId = sub.data.block.id

      const added = await env.client.addParameter(modelId, subId, {
        name: 'K',
        dataType: 'double',
        defaultValue: '1.5'
      })
      expect(added.success).toBe(true)

      // Invalid C99 initializer in updateBlockParameter must be rejected
      const badUpdate = await env.client.updateParameter(modelId, subId, 'K', {
        defaultValue: 'not_a_number'
      })
      expect(badUpdate.success).toBe(false)
      expect(badUpdate.code).toBe('INVALID_DEFAULT_VALUE')

      // Updating another parameter on the flatten subsystem must not fail on the existing C99 parameter
      const subUpdate = await env.client.updateBlockParameters(modelId, 'main', subId, {
        showEnableInput: true
      })
      expect(subUpdate.success).toBe(true)
    })
  })
})

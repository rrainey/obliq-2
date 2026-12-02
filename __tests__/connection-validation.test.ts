/**
 * Tests for src/lib/connectionValidation.ts:
 * - validateConnection (self-loop, port direction, single-input limit, out-of-range ports,
 *   enable/reset control ports with boolean check, duplicate connections)
 * - validatePortForConnection
 * - detectAlgebraicLoop (DFS cycle detection + enable port exemption)
 */

import {
  validateConnection,
  validatePortForConnection,
  detectAlgebraicLoop
} from '@/lib/connectionValidation'
import type { BlockData, PortInfo } from '@/components/BlockNode'
import type { WireData } from '@/components/Wire'

const blk = (id: string, type: string, parameters: Record<string, unknown> = {}): BlockData => ({
  id,
  type,
  name: id,
  position: { x: 0, y: 0 },
  parameters
})

const outPort = (blockId: string, portIndex = 0): PortInfo => ({
  blockId,
  portIndex,
  isOutput: true
})

const inPort = (blockId: string, portIndex = 0): PortInfo => ({
  blockId,
  portIndex,
  isOutput: false
})

describe('connectionValidation', () => {
  describe('validateConnection', () => {
    const blocks: BlockData[] = [
      blk('srcNum', 'source', { dataType: 'double' }),
      blk('srcBool', 'source', { dataType: 'bool' }),
      blk('gain', 'scale', { gain: 2 }),
      blk('integ', 'integrator', { showEnableInput: true, showResetInput: true }),
      blk('integPlain', 'integrator', {}),
      blk('sub', 'subsystem', { showEnableInput: true, inputPorts: ['In1'], outputPorts: ['Out1'] })
    ]

    it('accepts a valid output-to-input connection', () => {
      const res = validateConnection(outPort('srcNum', 0), inPort('gain', 0), blocks, [])
      expect(res.isValid).toBe(true)
    })

    it('rejects self-connections', () => {
      const res = validateConnection(outPort('gain', 0), inPort('gain', 0), blocks, [])
      expect(res.isValid).toBe(false)
      expect(res.errorMessage).toMatch(/itself/i)
    })

    it('rejects wrong port directions (input->input or output->output)', () => {
      expect(validateConnection(inPort('gain', 0), inPort('integ', 0), blocks, []).isValid).toBe(false)
      expect(validateConnection(outPort('srcNum', 0), outPort('gain', 0), blocks, []).isValid).toBe(false)
    })

    it('rejects connecting to an already occupied input port', () => {
      const existing: WireData[] = [
        { id: 'w1', sourceBlockId: 'srcNum', sourcePortIndex: 0, targetBlockId: 'gain', targetPortIndex: 0 }
      ]
      const res = validateConnection(outPort('srcBool', 0), inPort('gain', 0), blocks, existing)
      expect(res.isValid).toBe(false)
      expect(res.errorMessage).toMatch(/already has a connection/i)
    })

    it('rejects missing source or target blocks', () => {
      expect(validateConnection(outPort('missing', 0), inPort('gain', 0), blocks, []).isValid).toBe(false)
      expect(validateConnection(outPort('srcNum', 0), inPort('missing', 0), blocks, []).isValid).toBe(false)
    })

    it('rejects out-of-range source or target port indices', () => {
      const badSrc = validateConnection(outPort('srcNum', 5), inPort('gain', 0), blocks, [])
      expect(badSrc.isValid).toBe(false)
      expect(badSrc.errorMessage).toMatch(/Source port index/i)

      const badTgt = validateConnection(outPort('srcNum', 0), inPort('gain', 5), blocks, [])
      expect(badTgt.isValid).toBe(false)
      expect(badTgt.errorMessage).toMatch(/Target port index/i)
    })

    it('validates enable port (-1) requires showEnableInput and boolean signal', () => {
      // Valid: bool source -> subsystem enable
      expect(validateConnection(outPort('srcBool', 0), inPort('sub', -1), blocks, []).isValid).toBe(true)
      // Valid: bool source -> integrator enable
      expect(validateConnection(outPort('srcBool', 0), inPort('integ', -1), blocks, []).isValid).toBe(true)
      // Invalid: numeric source -> enable port
      const wrongType = validateConnection(outPort('srcNum', 0), inPort('sub', -1), blocks, [])
      expect(wrongType.isValid).toBe(false)
      expect(wrongType.errorMessage).toMatch(/boolean/i)
      // Invalid: block without showEnableInput
      const noEnable = validateConnection(outPort('srcBool', 0), inPort('integPlain', -1), blocks, [])
      expect(noEnable.isValid).toBe(false)
      expect(noEnable.errorMessage).toMatch(/enable port/i)
    })

    it('validates reset port (-2) requires integrator with showResetInput and boolean signal', () => {
      expect(validateConnection(outPort('srcBool', 0), inPort('integ', -2), blocks, []).isValid).toBe(true)

      const wrongType = validateConnection(outPort('srcNum', 0), inPort('integ', -2), blocks, [])
      expect(wrongType.isValid).toBe(false)
      expect(wrongType.errorMessage).toMatch(/boolean/i)

      const noReset = validateConnection(outPort('srcBool', 0), inPort('integPlain', -2), blocks, [])
      expect(noReset.isValid).toBe(false)
      expect(noReset.errorMessage).toMatch(/reset port/i)
    })
  })

  describe('validatePortForConnection', () => {
    const blocks = [blk('a', 'source'), blk('b', 'scale')]
    const wires: WireData[] = [
      { id: 'w1', sourceBlockId: 'a', sourcePortIndex: 0, targetBlockId: 'b', targetPortIndex: 0 }
    ]

    it('rejects unknown block and already-connected input ports, allows fan-out from output ports', () => {
      expect(validatePortForConnection(outPort('nope', 0), blocks, wires).isValid).toBe(false)
      expect(validatePortForConnection(inPort('b', 0), blocks, wires).isValid).toBe(false)
      expect(validatePortForConnection(outPort('a', 0), blocks, wires).isValid).toBe(true)
    })
  })

  describe('detectAlgebraicLoop', () => {
    it('allows acyclic chains and flags feedback cycles', () => {
      const existing: WireData[] = [
        { id: 'w1', sourceBlockId: 'A', sourcePortIndex: 0, targetBlockId: 'B', targetPortIndex: 0 },
        { id: 'w2', sourceBlockId: 'B', sourcePortIndex: 0, targetBlockId: 'C', targetPortIndex: 0 }
      ]

      // Acyclic: C -> D
      const acyclic = detectAlgebraicLoop(
        { id: 'w3', sourceBlockId: 'C', sourcePortIndex: 0, targetBlockId: 'D', targetPortIndex: 0 },
        existing
      )
      expect(acyclic.isValid).toBe(true)

      // Cycle: C -> A
      const cycle = detectAlgebraicLoop(
        { id: 'w4', sourceBlockId: 'C', sourcePortIndex: 0, targetBlockId: 'A', targetPortIndex: 0 },
        existing
      )
      expect(cycle.isValid).toBe(false)
      expect(cycle.errorMessage).toMatch(/algebraic loop/i)

      // Enable wire (-1) is exempt from loop check
      const enableLoop = detectAlgebraicLoop(
        { id: 'w5', sourceBlockId: 'C', sourcePortIndex: 0, targetBlockId: 'A', targetPortIndex: -1 },
        existing
      )
      expect(enableLoop.isValid).toBe(true)
    })
  })
})

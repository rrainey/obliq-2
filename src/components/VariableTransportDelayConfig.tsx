'use client'

import { useState } from 'react'
import { Modal, NumberInput, Button, Stack, Group, Alert, Text } from '@mantine/core'
import { IconInfoCircle } from '@tabler/icons-react'
import { BlockData } from './BlockNode'

interface VariableTransportDelayConfigProps {
  block: BlockData
  onUpdate: (parameters: Record<string, any>) => void
  onClose: () => void
}

export default function VariableTransportDelayConfig({
  block,
  onUpdate,
  onClose
}: VariableTransportDelayConfigProps) {
  const [maximumDelay, setMaximumDelay] = useState<number>(
    Number(block.parameters?.maximumDelay ?? 1)
  )
  const [maximumPoints, setMaximumPoints] = useState<number>(
    Number(block.parameters?.maximumPoints ?? 1024)
  )
  const [initialInput, setInitialInput] = useState<number>(
    Number(block.parameters?.initialInput ?? 0)
  )
  const [error, setError] = useState<string | null>(null)

  const handleSave = () => {
    if (!Number.isFinite(maximumDelay) || maximumDelay <= 0) {
      setError('Maximum delay must be a positive number')
      return
    }
    if (!Number.isInteger(maximumPoints) || maximumPoints < 2) {
      setError('Buffer length (maximum points) must be an integer of 2 or more')
      return
    }
    onUpdate({
      maximumDelay,
      maximumPoints,
      initialInput: Number.isFinite(initialInput) ? initialInput : 0
    })
    onClose()
  }

  return (
    <Modal
      opened={true}
      onClose={onClose}
      title={`Configure Variable Transport Delay: ${block.name}`}
      size="md"
      centered
    >
      <Stack gap="md">
        {error && (
          <Alert icon={<IconInfoCircle size={16} />} color="red" variant="light">
            {error}
          </Alert>
        )}

        <Text size="sm" c="dimmed">
          Delays scalar signal u (port 0) by delay_sec (port 1), clamped to [0, maximumDelay], using linear
          interpolation over a ring buffer of samples.
        </Text>

        <NumberInput
          label="Maximum Delay (s)"
          value={maximumDelay}
          onChange={(v) => setMaximumDelay(typeof v === 'number' ? v : 1)}
          decimalScale={10}
          min={0}
          description="Upper clamp on the delay input (seconds, > 0)"
        />

        <NumberInput
          label="Maximum Buffer Points"
          value={maximumPoints}
          onChange={(v) => setMaximumPoints(typeof v === 'number' ? Math.trunc(v) : 1024)}
          allowDecimal={false}
          min={2}
          description="Number of past samples kept in the ring buffer (>= 2)"
        />

        <NumberInput
          label="Initial Output"
          value={initialInput}
          onChange={(v) => setInitialInput(typeof v === 'number' ? v : 0)}
          decimalScale={10}
          description="Output value returned before delayed history is available"
        />

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

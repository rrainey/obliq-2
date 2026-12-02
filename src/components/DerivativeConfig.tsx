'use client'

import { useState } from 'react'
import { Modal, NumberInput, Button, Stack, Group, Text } from '@mantine/core'
import { BlockData } from './BlockNode'

interface DerivativeConfigProps {
  block: BlockData
  onUpdate: (parameters: Record<string, any>) => void
  onClose: () => void
}

export default function DerivativeConfig({ block, onUpdate, onClose }: DerivativeConfigProps) {
  const [initialCondition, setInitialCondition] = useState<number>(
    Number(block.parameters?.initialCondition ?? block.parameters?.initialValue ?? 0) || 0
  )

  const handleSave = () => {
    onUpdate({ initialCondition })
    onClose()
  }

  return (
    <Modal opened={true} onClose={onClose} title={`Configure Derivative: ${block.name}`} size="md" centered>
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          Computes the finite-difference time derivative du/dt = (u - u_prev) / (t - t_prev) element-wise for
          scalar, vector, and matrix signals.
        </Text>

        <NumberInput
          label="Initial Input Value"
          value={initialCondition}
          onChange={(v) => setInitialCondition(typeof v === 'number' ? v : 0)}
          decimalScale={10}
          description="Initial value of u_prev at t = 0"
        />

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave}>Save</Button>
        </Group>
      </Stack>
    </Modal>
  )
}

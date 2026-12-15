'use client'

import { useMemo, useState } from 'react'
import {
  Modal,
  Alert,
  Group,
  Button,
  Badge,
  Tabs,
  Box,
  Text,
  Stack,
} from '@mantine/core'
import { IconExternalLink, IconUnlink, IconLock } from '@tabler/icons-react'
import type { BlockData } from './BlockNode'
import CanvasReactFlow from './CanvasReactFlow'
import { useModelStore } from '@/lib/modelStore'
import { externalRefOf } from '@/lib/externalReferences'
import { makeSnapshotKey } from '@/lib/libraries/types'
import { notifications } from '@mantine/notifications'

interface ComponentPeekModalProps {
  block: BlockData
  onClose: () => void
}

export default function ComponentPeekModal({ block, onClose }: ComponentPeekModalProps) {
  const ref = externalRefOf(block)
  const libRef = ref && ref.kind === 'library' ? ref : null
  const componentSnapshots = useModelStore((s) => s.componentSnapshots)
  const detachLibraryComponent = useModelStore((s) => s.detachLibraryComponent)

  const snapshotKey = libRef
    ? libRef.snapshotKey || makeSnapshotKey(libRef.libraryId, libRef.componentId, libRef.commit || 'local-dirty')
    : ''
  const snapshot = snapshotKey ? componentSnapshots[snapshotKey] : undefined
  const sheets = useMemo(
    () =>
      ((snapshot?.sheets || []) as Array<{
        id: string
        name: string
        blocks: BlockData[]
        connections: any[]
      }>),
    [snapshot?.sheets]
  )

  const sheetSummaries = useMemo(
    () => sheets.map((s) => ({ id: s.id, name: s.name })),
    [sheets]
  )

  const propagationSheets = useMemo(
    () => sheets.map((s) => ({ blocks: s.blocks || [], connections: s.connections || [] })),
    [sheets]
  )

  const [activeSheetId, setActiveSheetId] = useState<string>(sheets[0]?.id || '')

  const currentSheet = useMemo(
    () => sheets.find((s) => s.id === activeSheetId) || sheets[0],
    [sheets, activeSheetId]
  )
  const currentBlocks = useMemo(() => currentSheet?.blocks || [], [currentSheet])
  const currentWires = useMemo(() => currentSheet?.connections || [], [currentSheet])

  if (!libRef || !snapshot) return null

  const handleDetach = () => {
    const confirmed = window.confirm(
      `Detach "${block.name}" into an editable local subsystem?\n\n` +
        'Its internal sheets will be copied into this model, and it will no longer track library updates.'
    )
    if (!confirmed) return
    const res = detachLibraryComponent(block.id)
    if (res.success) {
      notifications.show({
        title: 'Component detached',
        message: `"${block.name}" is now an editable local subsystem.`,
        color: 'blue',
      })
      onClose()
    } else {
      notifications.show({
        title: 'Detach failed',
        message: res.error || 'Could not detach component',
        color: 'red',
      })
    }
  }

  return (
    <Modal
      opened
      onClose={onClose}
      size="90%"
      title={
        <Group gap="xs">
          <Text fw={600}>Read-Only Preview: {block.name}</Text>
          <Badge color="violet" variant="light">
            {libRef.libraryId}/{libRef.componentId}
          </Badge>
          <Badge color={libRef.dirty ? 'orange' : 'blue'} size="sm">
            {libRef.ref || libRef.commit?.slice(0, 7) || 'snapshot'}
          </Badge>
        </Group>
      }
    >
      <Stack gap="sm">
        <Alert color="violet" icon={<IconLock size={16} />} py="xs">
          <Group justify="space-between" wrap="wrap">
            <Text size="xs">
              This is a read-only view of the embedded library component snapshot. Edit the source component in Authoring Mode, or detach this instance to make local changes.
            </Text>
            <Group gap="xs">
              <Button
                size="xs"
                variant="light"
                color="violet"
                leftSection={<IconExternalLink size={14} />}
                onClick={() =>
                  window.open(
                    `/libraries/${encodeURIComponent(libRef.libraryId)}/components/${encodeURIComponent(libRef.componentId)}`,
                    '_blank',
                    'noopener'
                  )
                }
              >
                Open in Authoring Mode
              </Button>
              <Button
                size="xs"
                variant="subtle"
                color="orange"
                leftSection={<IconUnlink size={14} />}
                onClick={handleDetach}
              >
                Detach to Editable Subsystem
              </Button>
            </Group>
          </Group>
        </Alert>

        {sheets.length > 1 && (
          <Tabs value={currentSheet?.id || ''} onChange={(val) => val && setActiveSheetId(val)}>
            <Tabs.List>
              {sheets.map((s) => (
                <Tabs.Tab key={s.id} value={s.id}>
                  {s.name}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs>
        )}

        <Box
          style={{
            height: '62vh',
            border: '1px solid var(--mantine-color-default-border)',
            borderRadius: 6,
            overflow: 'hidden',
          }}
        >
          {currentSheet ? (
            <CanvasReactFlow
              key={currentSheet.id}
              blocks={currentBlocks}
              wires={currentWires}
              sheets={sheetSummaries}
              propagationSheets={propagationSheets}
              insideSubsystem
              readOnly
            />
          ) : (
            <Text p="md" c="dimmed" size="sm">
              No internal sheets in snapshot.
            </Text>
          )}
        </Box>
      </Stack>
    </Modal>
  )
}

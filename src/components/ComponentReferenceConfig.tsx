'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  Modal,
  Tabs,
  Stack,
  Group,
  Text,
  Badge,
  Button,
  Table,
  TextInput,
  Alert,
  Loader,
  Center,
  Switch,
  Paper,
  Code,
  ScrollArea,
  Divider,
  Select,
  Tooltip,
  ActionIcon,
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import {
  IconSettings,
  IconFileDescription,
  IconArrowUpCircle,
  IconArrowsExchange,
  IconExternalLink,
  IconEye,
  IconUnlink,
  IconRefresh,
  IconRotate2,
  IconAlertTriangle,
  IconCheck,
} from '@tabler/icons-react'
import type { BlockData } from './BlockNode'
import { useModelStore } from '@/lib/modelStore'
import { externalRefOf, diffPortSpecs } from '@/lib/externalReferences'
import {
  makeSnapshotKey,
  toEmbeddedSnapshot,
  type ComponentUpgradeDiff,
  type ResolvedComponent,
} from '@/lib/libraries/types'
import { libraryApi, type LibraryListItem } from '@/lib/libraryApi'
import type { EmbeddedComponentSnapshot, ExternalRef, ModelParameter } from '@/lib/modelSchema'

interface ComponentReferenceConfigProps {
  block: BlockData
  onUpdate: (parameters: Record<string, any>) => void
  onClose: () => void
  onPeekInside?: (blockId: string) => void
}

function getParamDefaultString(p: ModelParameter): string {
  if (p.defaultValue !== undefined) return p.defaultValue
  if (p.value === undefined) return ''
  if (typeof p.value === 'number' || typeof p.value === 'boolean') return String(p.value)
  try {
    return JSON.stringify(p.value)
  } catch {
    return String(p.value)
  }
}

function getParamType(p: ModelParameter): string {
  return String(p.dataType || p.signalType || 'double')
}

function parseParamDraft(raw: string, schemaParam: ModelParameter): ModelParameter {
  const trimmed = raw.trim()
  const dtype = getParamType(schemaParam)

  // If schema uses C99 defaultValue format (or value contains braces/identifiers), update defaultValue and try value too
  if (schemaParam.defaultValue !== undefined && schemaParam.value === undefined) {
    return {
      ...schemaParam,
      defaultValue: trimmed,
    }
  }

  let parsedValue: any = trimmed
  if (dtype === 'bool') {
    if (trimmed === 'true' || trimmed === '1') parsedValue = true
    else if (trimmed === 'false' || trimmed === '0') parsedValue = false
  } else if (trimmed.startsWith('[')) {
    try {
      parsedValue = JSON.parse(trimmed)
    } catch {
      parsedValue = trimmed
    }
  } else if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
    parsedValue = Number(trimmed)
  }

  // If the user typed a C99 initializer (e.g. "{1, 2, 3}") or parameter expression, store it in defaultValue
  if (typeof parsedValue === 'string') {
    return {
      name: schemaParam.name,
      dataType: dtype as any,
      defaultValue: trimmed,
    }
  }

  return {
    ...schemaParam,
    value: parsedValue,
    ...(schemaParam.defaultValue !== undefined ? { defaultValue: trimmed } : {}),
  }
}

export default function ComponentReferenceConfig({
  block,
  onUpdate,
  onClose,
  onPeekInside,
}: ComponentReferenceConfigProps) {
  const ref = externalRefOf(block)
  const libRef = ref && ref.kind === 'library' ? ref : null

  const componentSnapshots = useModelStore((s) => s.componentSnapshots)
  const detachLibraryComponent = useModelStore((s) => s.detachLibraryComponent)
  const upgradeComponentInstances = useModelStore((s) => s.upgradeComponentInstances)
  const swapComponentInstance = useModelStore((s) => s.swapComponentInstance)
  const addLibraryRequirement = useModelStore((s) => s.addLibraryRequirement)

  const snapshotKey = libRef
    ? libRef.snapshotKey || makeSnapshotKey(libRef.libraryId, libRef.componentId, libRef.commit || 'local-dirty')
    : ''
  const snapshot: EmbeddedComponentSnapshot | undefined = snapshotKey
    ? componentSnapshots[snapshotKey]
    : undefined

  // Schema parameters from snapshot (or fall back to block's own parameters array)
  const schemaParams: ModelParameter[] = useMemo(() => {
    if (snapshot?.parameters?.length) return snapshot.parameters
    return ((block.parameters?.parameters || []) as ModelParameter[])
  }, [snapshot, block.parameters])

  const [paramDrafts, setParamDrafts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {}
    const instanceMap = new Map<string, ModelParameter>()
    for (const p of ((block.parameters?.parameters || []) as ModelParameter[])) {
      if (p?.name) instanceMap.set(p.name, p)
    }
    for (const p of schemaParams) {
      const override = instanceMap.get(p.name)
      initial[p.name] = getParamDefaultString(override || p)
    }
    return initial
  })

  const [showPortNames, setShowPortNames] = useState<boolean>(block.parameters?.showPortNames !== false)
  const [showEnableInput, setShowEnableInput] = useState<boolean>(block.parameters?.showEnableInput === true)

  // Live component detail (for README docs)
  const [resolvedComponent, setResolvedComponent] = useState<ResolvedComponent | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)

  // Upgrade tab state
  const [upgradeDiff, setUpgradeDiff] = useState<ComponentUpgradeDiff | null>(null)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [upgrading, setUpgrading] = useState(false)

  // Swap tab state
  const [allLibraries, setAllLibraries] = useState<LibraryListItem[]>([])
  const [loadingLibraries, setLoadingLibraries] = useState(false)
  const [swapTarget, setSwapTarget] = useState<string | null>(null)
  const [swapping, setSwapping] = useState(false)

  const libId = libRef?.libraryId
  const compId = libRef?.componentId
  const refToFetch = libRef?.commit || libRef?.ref

  useEffect(() => {
    if (!libId || !compId) return
    let cancelled = false
    setLoadingDetail(true)
    libraryApi
      .getComponent(libId, compId, refToFetch)
      .then((res) => {
        if (!cancelled) setResolvedComponent(res.component)
      })
      .catch(() => {
        // Offline / snapshot-only mode: keep snapshot docs
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false)
      })
    return () => {
      cancelled = true
    }
  }, [libId, compId, refToFetch])

  const handleCheckUpdates = async () => {
    if (!libRef) return
    setCheckingUpdates(true)
    setUpdateError(null)
    try {
      const res = await libraryApi.checkUpdates(
        libRef.libraryId,
        libRef.componentId,
        libRef.commit || libRef.ref,
        'HEAD'
      )
      setUpgradeDiff(res.diff)
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Could not check updates')
    } finally {
      setCheckingUpdates(false)
    }
  }

  const handleLoadLibrariesForSwap = async () => {
    if (allLibraries.length > 0) return
    setLoadingLibraries(true)
    try {
      const res = await libraryApi.list({ includeComponents: true })
      setAllLibraries(res.libraries || [])
    } catch (err) {
      notifications.show({
        title: 'Failed to load libraries',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setLoadingLibraries(false)
    }
  }

  const handleSave = () => {
    const nextParams = schemaParams.map((p) => {
      const draft = paramDrafts[p.name]
      return draft !== undefined ? parseParamDraft(draft, p) : p
    })
    onUpdate({
      ...(block.parameters || {}),
      parameters: nextParams,
      showPortNames,
      showEnableInput,
    })
    onClose()
  }

  const handleUpgrade = async (applyToAll: boolean) => {
    if (!libRef || !upgradeDiff) return
    setUpgrading(true)
    try {
      const targetRef = upgradeDiff.toRef || upgradeDiff.toCommit
      const resDetail = await libraryApi.getComponent(libRef.libraryId, libRef.componentId, targetRef)
      const resolved = resDetail.component
      const snap = toEmbeddedSnapshot(resolved)
      const nextExtRef: ExternalRef = {
        kind: 'library',
        libraryId: libRef.libraryId,
        componentId: libRef.componentId,
        ref: resolved.tag || resolved.ref || targetRef,
        commit: resolved.commit,
        contentHash: resolved.contentHash,
        dirty: resolved.dirty,
        snapshotKey: makeSnapshotKey(libRef.libraryId, libRef.componentId, resolved.commit),
      }
      const res = upgradeComponentInstances({
        blockId: block.id,
        libraryId: libRef.libraryId,
        componentId: libRef.componentId,
        snapshot: snap,
        externalRef: nextExtRef,
        applyToAll,
        dropMissingWires: true,
      })
      notifications.show({
        title: 'Component upgraded',
        message: `Upgraded ${res.updatedCount} instance${res.updatedCount === 1 ? '' : 's'} to ${nextExtRef.ref || nextExtRef.commit?.slice(0, 7)}${res.removedWires > 0 ? ` (${res.removedWires} obsolete wire${res.removedWires === 1 ? '' : 's'} removed)` : ''}.`,
        color: 'green',
      })
      onClose()
    } catch (err) {
      notifications.show({
        title: 'Upgrade failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setUpgrading(false)
    }
  }

  const handleSwap = async () => {
    if (!swapTarget) return
    const [targetLibId, targetCompId] = swapTarget.split('::')
    if (!targetLibId || !targetCompId) return
    setSwapping(true)
    try {
      const targetLib = allLibraries.find((l) => l.id === targetLibId)
      const targetRef =
        targetLib?.gitStatus?.tags?.[0] ||
        targetLib?.default_ref ||
        targetLib?.gitStatus?.headCommit ||
        undefined
      const resDetail = await libraryApi.getComponent(targetLibId, targetCompId, targetRef)
      const resolved = resDetail.component
      const snap = toEmbeddedSnapshot(resolved)
      const nextExtRef: ExternalRef = {
        kind: 'library',
        libraryId: targetLibId,
        componentId: targetCompId,
        ref: resolved.tag || resolved.ref || targetRef || 'HEAD',
        commit: resolved.commit,
        contentHash: resolved.contentHash,
        dirty: resolved.dirty,
        snapshotKey: makeSnapshotKey(targetLibId, targetCompId, resolved.commit),
      }
      if (targetLib) {
        addLibraryRequirement({
          id: targetLib.id,
          repoUrl: targetLib.repo_url || undefined,
          description: targetLib.description || undefined,
        })
      }
      const res = swapComponentInstance({
        blockId: block.id,
        snapshot: snap,
        externalRef: nextExtRef,
        dropMissingWires: true,
      })
      notifications.show({
        title: 'Component swapped',
        message: `Swapped to ${targetLibId}/${targetCompId}${res.removedWires > 0 ? ` (${res.removedWires} incompatible wire${res.removedWires === 1 ? '' : 's'} removed)` : ''}.`,
        color: 'green',
      })
      onClose()
    } catch (err) {
      notifications.show({
        title: 'Swap failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setSwapping(false)
    }
  }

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

  const inputSpecs = (block.parameters?.inputPortSpecs || snapshot?.inputPortSpecs || []) as any[]
  const outputSpecs = (block.parameters?.outputPortSpecs || snapshot?.outputPortSpecs || []) as any[]

  const swapOptions = allLibraries.flatMap((lib) =>
    (lib.components || []).map((c) => {
      const sameIn = c.inputPortSpecs.length === inputSpecs.length
      const sameOut = c.outputPortSpecs.length === outputSpecs.length
      const compatTag = sameIn && sameOut ? ' [compatible ports]' : ''
      return {
        value: `${lib.id}::${c.id}`,
        label: `${lib.name} / ${c.name} (${c.inputPortSpecs.length} in, ${c.outputPortSpecs.length} out)${compatTag}`,
      }
    })
  )

  const selectedSwapSummary = useMemo(() => {
    if (!swapTarget) return null
    const [libId, compId] = swapTarget.split('::')
    const lib = allLibraries.find((l) => l.id === libId)
    return lib?.components?.find((c) => c.id === compId) || null
  }, [swapTarget, allLibraries])

  const swapInputDiff = selectedSwapSummary
    ? diffPortSpecs(inputSpecs, selectedSwapSummary.inputPortSpecs)
    : null
  const swapOutputDiff = selectedSwapSummary
    ? diffPortSpecs(outputSpecs, selectedSwapSummary.outputPortSpecs)
    : null

  if (!libRef) return null

  const hasUpdate = upgradeDiff
    ? upgradeDiff.fromCommit !== upgradeDiff.toCommit || upgradeDiff.hasFunctionalChange
    : false

  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={
        <Group gap="xs">
          <Text fw={600}>{block.name}</Text>
          <Badge color="violet" variant="light">
            {libRef.libraryId}/{libRef.componentId}
          </Badge>
          <Badge color={libRef.dirty ? 'orange' : 'blue'} variant="filled" size="sm">
            {libRef.ref || (libRef.commit ? libRef.commit.slice(0, 7) : 'snapshot')}
            {libRef.dirty ? ' · dirty' : ''}
          </Badge>
        </Group>
      }
    >
      <Stack gap="md">
        <Tabs
          defaultValue="parameters"
          onChange={(tab) => {
            if (tab === 'updates' && !upgradeDiff && !checkingUpdates) {
              handleCheckUpdates()
            }
            if (tab === 'swap') {
              handleLoadLibrariesForSwap()
            }
          }}
        >
          <Tabs.List>
            <Tabs.Tab value="parameters" leftSection={<IconSettings size={15} />}>
              Parameters ({schemaParams.length})
            </Tabs.Tab>
            <Tabs.Tab value="interface" leftSection={<IconFileDescription size={15} />}>
              Interface & Docs
            </Tabs.Tab>
            <Tabs.Tab value="updates" leftSection={<IconArrowUpCircle size={15} />}>
              Version & Upgrade
            </Tabs.Tab>
            <Tabs.Tab value="swap" leftSection={<IconArrowsExchange size={15} />}>
              Swap Component
            </Tabs.Tab>
          </Tabs.List>

          {/* Parameters Tab */}
          <Tabs.Panel value="parameters" pt="md">
            <Stack gap="md">
              {schemaParams.length === 0 ? (
                <Text size="sm" c="dimmed">
                  This component defines no instance parameters.
                </Text>
              ) : (
                <ScrollArea.Autosize mah={320}>
                  <Table withTableBorder striped>
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Parameter</Table.Th>
                        <Table.Th>Type</Table.Th>
                        <Table.Th>Value (Override)</Table.Th>
                        <Table.Th w={40}></Table.Th>
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {schemaParams.map((p) => {
                        const defaultStr = getParamDefaultString(p)
                        const currentStr = paramDrafts[p.name] ?? defaultStr
                        const isOverridden = currentStr !== defaultStr
                        return (
                          <Table.Tr key={p.name}>
                            <Table.Td>
                              <Text size="sm" fw={500} ff="monospace">
                                {p.name}
                              </Text>
                            </Table.Td>
                            <Table.Td>
                              <Code>{getParamType(p)}</Code>
                            </Table.Td>
                            <Table.Td>
                              <TextInput
                                size="xs"
                                value={currentStr}
                                onChange={(e) =>
                                  setParamDrafts((prev) => ({
                                    ...prev,
                                    [p.name]: e.currentTarget.value,
                                  }))
                                }
                                placeholder={`Default: ${defaultStr}`}
                              />
                            </Table.Td>
                            <Table.Td>
                              {isOverridden && (
                                <Tooltip label={`Reset to default (${defaultStr})`}>
                                  <ActionIcon
                                    size="sm"
                                    variant="subtle"
                                    color="gray"
                                    onClick={() =>
                                      setParamDrafts((prev) => ({
                                        ...prev,
                                        [p.name]: defaultStr,
                                      }))
                                    }
                                  >
                                    <IconRotate2 size={14} />
                                  </ActionIcon>
                                </Tooltip>
                              )}
                            </Table.Td>
                          </Table.Tr>
                        )
                      })}
                    </Table.Tbody>
                  </Table>
                </ScrollArea.Autosize>
              )}

              <Divider />
              <Group gap="xl">
                <Switch
                  label="Show port names on canvas"
                  checked={showPortNames}
                  onChange={(e) => setShowPortNames(e.currentTarget.checked)}
                />
                <Switch
                  label="Show enable input port"
                  checked={showEnableInput}
                  onChange={(e) => setShowEnableInput(e.currentTarget.checked)}
                />
              </Group>
            </Stack>
          </Tabs.Panel>

          {/* Interface & Docs Tab */}
          <Tabs.Panel value="interface" pt="md">
            <ScrollArea.Autosize mah={380}>
              <Stack gap="md">
                {snapshot?.description && <Text size="sm">{snapshot.description}</Text>}

                <div>
                  <Text size="sm" fw={600} mb="xs">
                    Input Ports ({inputSpecs.length})
                  </Text>
                  {inputSpecs.length === 0 ? (
                    <Text size="xs" c="dimmed">None</Text>
                  ) : (
                    <Table withTableBorder fz="xs">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Name</Table.Th>
                          <Table.Th>Type</Table.Th>
                          <Table.Th>Unit</Table.Th>
                          <Table.Th>Default</Table.Th>
                          <Table.Th>Description</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {inputSpecs.map((spec) => (
                          <Table.Tr key={spec.name}>
                            <Table.Td ff="monospace">{spec.name}</Table.Td>
                            <Table.Td><Code>{spec.dataType}</Code></Table.Td>
                            <Table.Td>{spec.unit || '—'}</Table.Td>
                            <Table.Td ff="monospace">
                              {spec.defaultValue !== undefined ? String(spec.defaultValue) : '—'}
                            </Table.Td>
                            <Table.Td>{spec.description || '—'}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  )}
                </div>

                <div>
                  <Text size="sm" fw={600} mb="xs">
                    Output Ports ({outputSpecs.length})
                  </Text>
                  {outputSpecs.length === 0 ? (
                    <Text size="xs" c="dimmed">None</Text>
                  ) : (
                    <Table withTableBorder fz="xs">
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Name</Table.Th>
                          <Table.Th>Type</Table.Th>
                          <Table.Th>Unit</Table.Th>
                          <Table.Th>Description</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {outputSpecs.map((spec) => (
                          <Table.Tr key={spec.name}>
                            <Table.Td ff="monospace">{spec.name}</Table.Td>
                            <Table.Td><Code>{spec.dataType}</Code></Table.Td>
                            <Table.Td>{spec.unit || '—'}</Table.Td>
                            <Table.Td>{spec.description || '—'}</Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  )}
                </div>

                {loadingDetail ? (
                  <Group gap="xs">
                    <Loader size="xs" />
                    <Text size="xs" c="dimmed">Loading component documentation…</Text>
                  </Group>
                ) : resolvedComponent?.readme ? (
                  <Paper withBorder p="sm">
                    <Text size="xs" fw={600} c="dimmed" mb="xs">
                      README.md
                    </Text>
                    <Text size="xs" style={{ whiteSpace: 'pre-wrap', fontFamily: 'var(--mantine-font-family-monospace)' }}>
                      {resolvedComponent.readme}
                    </Text>
                  </Paper>
                ) : null}
              </Stack>
            </ScrollArea.Autosize>
          </Tabs.Panel>

          {/* Version & Upgrade Tab */}
          <Tabs.Panel value="updates" pt="md">
            <Stack gap="md">
              <Group justify="space-between">
                <Stack gap={2}>
                  <Text size="sm" fw={500}>
                    Pinned Commit: <Code>{libRef.commit ? libRef.commit.slice(0, 12) : 'none'}</Code>
                  </Text>
                  <Text size="xs" c="dimmed">
                    Ref: {libRef.ref || '—'} · Snapshot Key: {snapshotKey}
                  </Text>
                </Stack>
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconRefresh size={14} />}
                  loading={checkingUpdates}
                  onClick={handleCheckUpdates}
                >
                  Check Updates
                </Button>
              </Group>

              {updateError && (
                <Alert color="yellow" icon={<IconAlertTriangle size={16} />}>
                  {updateError}. This model can still build and simulate from its embedded snapshot.
                </Alert>
              )}

              {checkingUpdates && (
                <Center py="md">
                  <Loader size="sm" />
                </Center>
              )}

              {upgradeDiff && !hasUpdate && (
                <Alert color="green" icon={<IconCheck size={16} />}>
                  This component is up to date ({upgradeDiff.toRef || upgradeDiff.toCommit.slice(0, 7)}).
                </Alert>
              )}

              {upgradeDiff && hasUpdate && (
                <Stack gap="sm">
                  <Alert color="blue" title="Update available">
                    Newer version <Code>{upgradeDiff.toRef || upgradeDiff.toCommit.slice(0, 7)}</Code> is available in{' '}
                    <Code>{libRef.libraryId}</Code>.
                  </Alert>

                  {upgradeDiff.deprecated && (
                    <Alert color="yellow" title="Component deprecated">
                      {upgradeDiff.deprecated.message}
                      {upgradeDiff.deprecated.replacedBy ? ` Suggested replacement: ${upgradeDiff.deprecated.replacedBy}.` : ''}
                    </Alert>
                  )}

                  {upgradeDiff.commits.length > 0 && (
                    <Paper withBorder p="xs">
                      <Text size="xs" fw={600} mb={4}>
                        Commits since pinned version
                      </Text>
                      <Stack gap={2}>
                        {upgradeDiff.commits.slice(0, 8).map((c) => (
                          <Text key={c.commit} size="xs" ff="monospace">
                            {c.shortCommit} — {c.subject}
                          </Text>
                        ))}
                      </Stack>
                    </Paper>
                  )}

                  <Paper withBorder p="xs">
                    <Text size="xs" fw={600} mb={4}>
                      Interface & Parameter Changes
                    </Text>
                    <Stack gap={4}>
                      {upgradeDiff.inputs.removed.length > 0 && (
                        <Text size="xs" c="red">
                          Removed inputs: {upgradeDiff.inputs.removed.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.inputs.added.length > 0 && (
                        <Text size="xs" c="green">
                          Added inputs: {upgradeDiff.inputs.added.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.inputs.changed.length > 0 && (
                        <Text size="xs" c="orange">
                          Changed inputs: {upgradeDiff.inputs.changed.map((c) => `${c.name} (${c.before.dataType} → ${c.after.dataType})`).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.outputs.removed.length > 0 && (
                        <Text size="xs" c="red">
                          Removed outputs: {upgradeDiff.outputs.removed.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.outputs.added.length > 0 && (
                        <Text size="xs" c="green">
                          Added outputs: {upgradeDiff.outputs.added.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.outputs.changed.length > 0 && (
                        <Text size="xs" c="orange">
                          Changed outputs: {upgradeDiff.outputs.changed.map((c) => `${c.name} (${c.before.dataType} → ${c.after.dataType})`).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.parameters.added.length > 0 && (
                        <Text size="xs" c="blue">
                          Added parameters: {upgradeDiff.parameters.added.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.parameters.removed.length > 0 && (
                        <Text size="xs" c="orange">
                          Removed parameters: {upgradeDiff.parameters.removed.map((p) => p.name).join(', ')}
                        </Text>
                      )}
                      {upgradeDiff.inputs.removed.length === 0 &&
                        upgradeDiff.inputs.added.length === 0 &&
                        upgradeDiff.inputs.changed.length === 0 &&
                        upgradeDiff.outputs.removed.length === 0 &&
                        upgradeDiff.outputs.added.length === 0 &&
                        upgradeDiff.outputs.changed.length === 0 &&
                        upgradeDiff.parameters.added.length === 0 &&
                        upgradeDiff.parameters.removed.length === 0 && (
                          <Text size="xs" c="dimmed">
                            No port or parameter signature changes. Existing wires and overrides stay intact.
                          </Text>
                        )}
                    </Stack>
                  </Paper>

                  <Group>
                    <Button
                      size="xs"
                      loading={upgrading}
                      onClick={() => handleUpgrade(false)}
                    >
                      Upgrade This Instance
                    </Button>
                    <Button
                      size="xs"
                      variant="light"
                      loading={upgrading}
                      onClick={() => handleUpgrade(true)}
                    >
                      Upgrade All Instances in Model
                    </Button>
                  </Group>
                </Stack>
              )}
            </Stack>
          </Tabs.Panel>

          {/* Swap Component Tab */}
          <Tabs.Panel value="swap" pt="md">
            <Stack gap="md">
              <Text size="xs" c="dimmed">
                Replace this block with another library component. Existing wires reconnect automatically by port name.
              </Text>
              {loadingLibraries ? (
                <Center py="md">
                  <Loader size="sm" />
                </Center>
              ) : (
                <>
                  <Select
                    label="Target Component"
                    placeholder="Choose a library component…"
                    searchable
                    data={swapOptions}
                    value={swapTarget}
                    onChange={setSwapTarget}
                  />
                  {selectedSwapSummary && swapInputDiff && swapOutputDiff && (
                    <Paper withBorder p="xs">
                      <Text size="xs" fw={600} mb={4}>
                        Port Compatibility Preview
                      </Text>
                      <Stack gap={2}>
                        <Text size="xs">
                          Inputs: {inputSpecs.length} → {selectedSwapSummary.inputPortSpecs.length}
                          {swapInputDiff.removed.length > 0
                            ? ` (drops: ${swapInputDiff.removed.map((p) => p.name).join(', ')})`
                            : ''}
                          {swapInputDiff.added.length > 0
                            ? ` (adds: ${swapInputDiff.added.map((p) => p.name).join(', ')})`
                            : ''}
                        </Text>
                        <Text size="xs">
                          Outputs: {outputSpecs.length} → {selectedSwapSummary.outputPortSpecs.length}
                          {swapOutputDiff.removed.length > 0
                            ? ` (drops: ${swapOutputDiff.removed.map((p) => p.name).join(', ')})`
                            : ''}
                          {swapOutputDiff.added.length > 0
                            ? ` (adds: ${swapOutputDiff.added.map((p) => p.name).join(', ')})`
                            : ''}
                        </Text>
                      </Stack>
                    </Paper>
                  )}
                  <Group justify="flex-end">
                    <Button
                      size="xs"
                      color="violet"
                      disabled={!swapTarget}
                      loading={swapping}
                      onClick={handleSwap}
                    >
                      Swap Component
                    </Button>
                  </Group>
                </>
              )}
            </Stack>
          </Tabs.Panel>
        </Tabs>

        <Divider />

        {/* Footer actions */}
        <Group justify="space-between" wrap="wrap">
          <Group gap="xs">
            <Button
              size="xs"
              variant="default"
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
            {onPeekInside && snapshot && (
              <Button
                size="xs"
                variant="default"
                leftSection={<IconEye size={14} />}
                onClick={() => {
                  onClose()
                  onPeekInside(block.id)
                }}
              >
                Peek Inside
              </Button>
            )}
            {snapshot && (
              <Button
                size="xs"
                variant="subtle"
                color="orange"
                leftSection={<IconUnlink size={14} />}
                onClick={handleDetach}
              >
                Detach
              </Button>
            )}
          </Group>

          <Group gap="xs">
            <Button variant="default" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave}>
              Save Changes
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  )
}

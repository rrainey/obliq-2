'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  Modal,
  Stack,
  Group,
  Text,
  TextInput,
  Textarea,
  Select,
  Switch,
  Button,
  Alert,
  Paper,
  Badge,
  Code,
  Loader,
  Center,
  Divider,
  Anchor,
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCheck,
  IconPackageExport,
} from '@tabler/icons-react'
import type { BlockData } from './BlockNode'
import { useModelStore } from '@/lib/modelStore'
import { inferSubsystemPortSpecs } from '@/lib/portResolution'
import { libraryApi, type LibraryListItem } from '@/lib/libraryApi'
import {
  makeSnapshotKey,
  toEmbeddedSnapshot,
  type ComponentDocument,
} from '@/lib/libraries/types'
import type { DataStore, ModelParameter, Sheet } from '@/lib/modelSchema'

interface ExtractComponentModalProps {
  block: BlockData
  onClose: () => void
}

interface ExtractionAudit {
  danglingSources: string[]
  danglingSinks: string[]
  promotedParameters: ModelParameter[]
  promotedDataStores: DataStore[]
  inputPortSpecs: ReturnType<typeof inferSubsystemPortSpecs>['inputPortSpecs']
  outputPortSpecs: ReturnType<typeof inferSubsystemPortSpecs>['outputPortSpecs']
}

function collectBlocksRecursive(sheets: any[]): any[] {
  const out: any[] = []
  for (const s of sheets || []) {
    for (const b of s.blocks || []) {
      out.push(b)
      if (Array.isArray(b.parameters?.sheets)) {
        out.push(...collectBlocksRecursive(b.parameters.sheets))
      }
    }
  }
  return out
}

function auditSubsystemForExtraction(
  block: BlockData,
  hostParameters: ModelParameter[],
  hostDataStores: DataStore[]
): ExtractionAudit {
  const sheets = (block.parameters?.sheets || []) as Sheet[]
  const innerBlocks = collectBlocksRecursive(sheets)

  // 1. Check sheet labels for boundary crossings
  const sinkNames = new Set<string>()
  const sourceNames = new Set<string>()
  for (const b of innerBlocks) {
    if (b.type === 'sheet_label_sink') {
      const n = b.parameters?.signalName || b.name
      if (n) sinkNames.add(n)
    } else if (b.type === 'sheet_label_source') {
      const n = b.parameters?.signalName || b.name
      if (n) sourceNames.add(n)
    }
  }
  const danglingSources = [...sourceNames].filter((n) => !sinkNames.has(n))
  const danglingSinks = [...sinkNames].filter((n) => !sourceNames.has(n))

  // 2. Scan for host model parameter references not already declared on this subsystem
  const existingSubParamNames = new Set<string>(
    ((block.parameters?.parameters || []) as ModelParameter[]).map((p) => p.name)
  )
  const serialized = JSON.stringify(sheets)
  const promotedParameters: ModelParameter[] = []
  for (const hp of hostParameters) {
    if (existingSubParamNames.has(hp.name)) continue
    const re = new RegExp(`\\b${hp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
    if (re.test(serialized)) {
      promotedParameters.push(JSON.parse(JSON.stringify(hp)))
    }
  }

  // 3. Scan for data_store_read / data_store_write referencing host data stores
  const existingSubStoreNames = new Set<string>(
    ((block.parameters?.dataStores || []) as DataStore[]).map((ds) => ds.name)
  )
  const referencedStoreNames = new Set<string>()
  for (const b of innerBlocks) {
    if (b.type === 'data_store_read' || b.type === 'data_store_write') {
      const name = b.parameters?.dataStoreName || b.parameters?.storeName
      if (name && !existingSubStoreNames.has(name)) {
        referencedStoreNames.add(name)
      }
    }
  }
  const hostStoreMap = new Map<string, DataStore>(hostDataStores.map((ds) => [ds.name, ds]))
  const promotedDataStores: DataStore[] = [...referencedStoreNames].map((name) => {
    const existing = hostStoreMap.get(name)
    return existing
      ? JSON.parse(JSON.stringify(existing))
      : { name, dataType: 'double' as any, initialValue: '0' }
  })

  // 4. Infer port interface contracts (types + units)
  const inferred = inferSubsystemPortSpecs(sheets as any)
  const existingInMap = new Map<string, any>(
    ((block.parameters?.inputPortSpecs || []) as any[]).map((p) => [p.name, p])
  )
  const existingOutMap = new Map<string, any>(
    ((block.parameters?.outputPortSpecs || []) as any[]).map((p) => [p.name, p])
  )

  const inputPortSpecs = inferred.inputPortSpecs.map((spec) => ({
    ...spec,
    ...(existingInMap.get(spec.name) || {}),
  }))
  const outputPortSpecs = inferred.outputPortSpecs.map((spec) => ({
    ...spec,
    ...(existingOutMap.get(spec.name) || {}),
  }))

  return {
    danglingSources,
    danglingSinks,
    promotedParameters,
    promotedDataStores,
    inputPortSpecs,
    outputPortSpecs,
  }
}

export default function ExtractComponentModal({ block, onClose }: ExtractComponentModalProps) {
  const hostParameters = useModelStore((s) => s.parameters)
  const hostDataStores = useModelStore((s) => s.dataStores)
  const updateBlock = useModelStore((s) => s.updateBlock)
  const saveCurrentSheetData = useModelStore((s) => s.saveCurrentSheetData)
  const upsertComponentSnapshot = useModelStore((s) => s.upsertComponentSnapshot)
  const addLibraryRequirement = useModelStore((s) => s.addLibraryRequirement)

  const [libraries, setLibraries] = useState<LibraryListItem[]>([])
  const [loadingLibs, setLoadingLibs] = useState(true)
  const [targetLibraryId, setTargetLibraryId] = useState<string | null>(null)

  const defaultSlug = block.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'component'

  const [componentId, setComponentId] = useState(defaultSlug)
  const [displayName, setDisplayName] = useState(block.name)
  const [category, setCategory] = useState(block.parameters?.category || 'General')
  const [icon, setIcon] = useState(block.parameters?.icon || '◈')
  const [description, setDescription] = useState(block.parameters?.description || '')
  const [createStarterTest, setCreateStarterTest] = useState(true)
  const [replaceInModel, setReplaceInModel] = useState(true)
  const [extracting, setExtracting] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoadingLibs(true)
    libraryApi
      .list()
      .then((res) => {
        if (cancelled) return
        const localLibs = (res.libraries || []).filter((l) => l.source_kind === 'local')
        setLibraries(localLibs)
        if (localLibs.length > 0) setTargetLibraryId(localLibs[0].id)
      })
      .catch(() => {
        // Handled by empty libraries list
      })
      .finally(() => {
        if (!cancelled) setLoadingLibs(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const audit = useMemo(
    () => auditSubsystemForExtraction(block, hostParameters || [], (hostDataStores || []) as DataStore[]),
    [block, hostParameters, hostDataStores]
  )

  const hasBoundaryError = audit.danglingSources.length > 0 || audit.danglingSinks.length > 0

  const handleExtract = async () => {
    if (!targetLibraryId) return
    const cleanId = componentId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_')
    if (!cleanId) {
      notifications.show({
        title: 'Invalid component ID',
        message: 'Enter a valid lowercase slug for the component ID.',
        color: 'red',
      })
      return
    }

    setExtracting(true)
    try {
      const mergedParams: ModelParameter[] = [
        ...JSON.parse(JSON.stringify(block.parameters?.parameters || [])),
        ...audit.promotedParameters,
      ]
      const mergedStores: DataStore[] = [
        ...JSON.parse(JSON.stringify(block.parameters?.dataStores || [])),
        ...audit.promotedDataStores,
      ]

      const document: ComponentDocument = {
        schemaVersion: '1.0',
        id: cleanId,
        name: displayName.trim() || cleanId,
        version: '0.1.0',
        category: category.trim() || 'General',
        icon: icon.trim() || '◈',
        description: description.trim() || undefined,
        blockType: block.type === 'for_iterator_subsystem' ? 'for_iterator_subsystem' : 'subsystem',
        subsystemFunction: block.parameters?.subsystemFunction,
        showEnableInput: block.parameters?.showEnableInput === true,
        inputPortSpecs: audit.inputPortSpecs,
        outputPortSpecs: audit.outputPortSpecs,
        parameters: mergedParams,
        dataStores: mergedStores,
        ...(block.parameters?.iterationLimit !== undefined ? { iterationLimit: block.parameters.iterationLimit } : {}),
        ...(block.parameters?.indexBase !== undefined ? { indexBase: block.parameters.indexBase } : {}),
        ...(block.parameters?.resetStates !== undefined ? { resetStates: block.parameters.resetStates } : {}),
        ...(block.parameters?.accumulateOutputs !== undefined ? { accumulateOutputs: block.parameters.accumulateOutputs } : {}),
        sheets: JSON.parse(JSON.stringify(block.parameters?.sheets || [])),
      }

      const readme = `# ${document.name}\n\n${document.description || 'Extracted from subsystem.'}\n`

      const res = await libraryApi.createComponent(targetLibraryId, {
        id: cleanId,
        document,
        readme,
        createStarterTest,
      })

      if (replaceInModel) {
        const resolved = res.component
        const snapshot = toEmbeddedSnapshot(resolved)
        const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)
        const targetLib = libraries.find((l) => l.id === targetLibraryId)

        const inputPorts = audit.inputPortSpecs.map((p) => p.name)
        const outputPorts = audit.outputPortSpecs.map((p) => p.name)

        upsertComponentSnapshot(snapshotKey, snapshot)
        addLibraryRequirement({
          id: resolved.libraryId,
          ...(targetLib?.repo_url ? { repoUrl: targetLib.repo_url } : {}),
          ...(targetLib?.description ? { description: targetLib.description } : {}),
        })

        updateBlock(block.id, {
          inputs: inputPorts,
          outputs: outputPorts,
          parameters: {
            ...(block.parameters || {}),
            sheets: [],
            inputPorts,
            outputPorts,
            inputPortSpecs: audit.inputPortSpecs,
            outputPortSpecs: audit.outputPortSpecs,
            parameters: mergedParams,
            codeGenStrategy: 'segregated_atomic',
            showPortNames: true,
            externalRef: {
              kind: 'library',
              libraryId: resolved.libraryId,
              componentId: resolved.componentId,
              ref: resolved.tag || resolved.ref,
              commit: resolved.commit,
              contentHash: resolved.contentHash,
              dirty: resolved.dirty,
              snapshotKey,
            },
          },
        })
        saveCurrentSheetData()
      }

      notifications.show({
        title: 'Component extracted',
        message: `Extracted "${document.name}" into library "${targetLibraryId}"${replaceInModel ? ' and linked this block.' : '.'}`,
        color: 'green',
      })
      onClose()
    } catch (err) {
      notifications.show({
        title: 'Extraction failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setExtracting(false)
    }
  }

  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={
        <Group gap="xs">
          <IconPackageExport size={18} />
          <Text fw={600}>Extract Subsystem to Library Component</Text>
        </Group>
      }
    >
      <Stack gap="md">
        {/* Boundary Audit Summary */}
        <Paper withBorder p="sm" radius="md">
          <Text size="sm" fw={600} mb="xs">
            Boundary & Interface Audit
          </Text>
          <Stack gap="xs">
            <Group gap="xs">
              <Badge color="blue" variant="light">
                {audit.inputPortSpecs.length} Inputs
              </Badge>
              <Badge color="teal" variant="light">
                {audit.outputPortSpecs.length} Outputs
              </Badge>
              <Badge color="violet" variant="light">
                {audit.promotedParameters.length} Host Params Promoted
              </Badge>
              <Badge color="gray" variant="light">
                {audit.promotedDataStores.length} Private Data Stores
              </Badge>
            </Group>

            {hasBoundaryError ? (
              <Alert color="red" icon={<IconAlertCircle size={16} />} title="Dangling sheet labels cross the subsystem boundary">
                <Stack gap={4}>
                  {audit.danglingSources.length > 0 && (
                    <Text size="xs">
                      Unmatched sheet_label_source (reads from outside): <Code>{audit.danglingSources.join(', ')}</Code>
                    </Text>
                  )}
                  {audit.danglingSinks.length > 0 && (
                    <Text size="xs">
                      Unmatched sheet_label_sink (writes outside): <Code>{audit.danglingSinks.join(', ')}</Code>
                    </Text>
                  )}
                  <Text size="xs">
                    Replace cross-boundary sheet labels with Input/Output Port blocks before extracting.
                  </Text>
                </Stack>
              </Alert>
            ) : (
              <Alert color="green" icon={<IconCheck size={16} />} py="xs">
                <Text size="xs">
                  Subsystem boundary is clean. {audit.inputPortSpecs.length} input and {audit.outputPortSpecs.length} output port specs inferred (with unit suffixes).
                </Text>
              </Alert>
            )}

            {audit.promotedParameters.length > 0 && (
              <Alert color="blue" icon={<IconAlertTriangle size={15} />} py="xs">
                <Text size="xs">
                  Referenced host model parameters will be promoted to component parameters:{' '}
                  <Code>{audit.promotedParameters.map((p) => p.name).join(', ')}</Code>
                </Text>
              </Alert>
            )}

            {audit.promotedDataStores.length > 0 && (
              <Alert color="blue" icon={<IconAlertTriangle size={15} />} py="xs">
                <Text size="xs">
                  Referenced data stores will be encapsulated as private component data stores:{' '}
                  <Code>{audit.promotedDataStores.map((d) => d.name).join(', ')}</Code>
                </Text>
              </Alert>
            )}
          </Stack>
        </Paper>

        {/* Target Library Selection */}
        {loadingLibs ? (
          <Center py="sm">
            <Loader size="sm" />
          </Center>
        ) : libraries.length === 0 ? (
          <Alert color="yellow" title="No editable local library found">
            <Text size="xs">
              Create or link a local component library first in the{' '}
              <Anchor component={Link} href="/libraries" size="xs">
                Library Manager
              </Anchor>
              .
            </Text>
          </Alert>
        ) : (
          <Stack gap="sm">
            <Select
              label="Target Local Library"
              required
              data={libraries.map((l) => ({
                value: l.id,
                label: `${l.name} (${l.id})`,
              }))}
              value={targetLibraryId}
              onChange={setTargetLibraryId}
            />

            <Group grow>
              <TextInput
                label="Component ID"
                required
                value={componentId}
                onChange={(e) => setComponentId(e.currentTarget.value)}
              />
              <TextInput
                label="Display Name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.currentTarget.value)}
              />
            </Group>

            <Group grow>
              <TextInput
                label="Category"
                value={category}
                onChange={(e) => setCategory(e.currentTarget.value)}
              />
              <TextInput
                label="Icon"
                value={icon}
                onChange={(e) => setIcon(e.currentTarget.value)}
              />
            </Group>

            <Textarea
              label="Description"
              minRows={2}
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
            />

            <Switch
              label="Generate starter Assert test bench in library"
              checked={createStarterTest}
              onChange={(e) => setCreateStarterTest(e.currentTarget.checked)}
            />
            <Switch
              label="Replace this subsystem in the current model with the new library component"
              checked={replaceInModel}
              onChange={(e) => setReplaceInModel(e.currentTarget.checked)}
            />
          </Stack>
        )}

        <Divider />

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            color="violet"
            leftSection={<IconPackageExport size={16} />}
            disabled={hasBoundaryError || !targetLibraryId || libraries.length === 0}
            loading={extracting}
            onClick={handleExtract}
          >
            Extract Component
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}

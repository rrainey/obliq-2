'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  AppShell,
  Group,
  Stack,
  Button,
  Text,
  Badge,
  Tabs,
  Box,
  Paper,
  TextInput,
  Textarea,
  Select,
  Switch,
  Table,
  ActionIcon,
  Loader,
  Center,
  Alert,
  Code,
  ScrollArea,
  Divider,
  Tooltip,
} from '@mantine/core'
import { notifications } from '@mantine/notifications'
import {
  IconArrowLeft,
  IconDeviceFloppy,
  IconPlayerPlay,
  IconPlus,
  IconTrash,
  IconRefresh,
  IconExternalLink,
  IconCheck,
  IconX,
  IconGitBranch,
  IconLock,
  IconLayoutGrid,
  IconSettings,
  IconFileDescription,
  IconFlask,
} from '@tabler/icons-react'
import BlockLibrarySidebar, { type LibraryComponentDragPayload } from '@/components/BlockLibrarySidebar'
import CanvasReactFlow from '@/components/CanvasReactFlow'
import SheetTabs from '@/components/SheetTabs'
import SheetBreadcrumbs from '@/components/SheetBreadcrumbs'
import type { BlockData, PortInfo } from '@/components/BlockNode'
import type { WireData } from '@/components/Wire'
import { useModelStore, type Sheet } from '@/lib/modelStore'
import { createBlock } from '@/lib/blockFactory'
import { getSheetPath } from '@/lib/navigationUtils'
import { inferSubsystemPortSpecs } from '@/lib/portResolution'
import { isSubsystemLike } from '@/lib/subsystemReference'
import { isLibraryComponentRef } from '@/lib/externalReferences'
import { mergeDialogParameters } from '@/lib/blocks/dialogParameters'
import {
  libraryApi,
  type LibraryTestRunResponse,
} from '@/lib/libraryApi'
import {
  makeSnapshotKey,
  toEmbeddedSnapshot,
  type ComponentDocument,
  type LibraryGitStatus,
} from '@/lib/libraries/types'
import type { DataStore, ModelParameter, SubsystemPortSpec } from '@/lib/modelSchema'

// Common block configuration dialogs
import InputPortConfig from '@/components/InputPortConfig'
import SourceConfig from '@/components/SourceConfig'
import ScaleConfig from '@/components/ScaleConfig'
import SumConfig from '@/components/SumConfig'
import LimitConfig from '@/components/LimitConfig'
import RateLimiterConfig from '@/components/RateLimiterConfig'
import IntegratorConfig from '@/components/IntegratorConfig'
import UnitDelayConfig from '@/components/UnitDelayConfig'
import DerivativeConfig from '@/components/DerivativeConfig'
import TransferFunctionConfig from '@/components/TransferFunctionConfig'
import DiscreteTransformConfig from '@/components/DiscreteTransformConfig'
import Lookup1DConfig from '@/components/Lookup1DConfig'
import Lookup2DConfig from '@/components/Lookup2DConfig'
import EvaluateConfig from '@/components/EvaluateConfig'
import ConditionConfig from '@/components/ConditionConfig'
import MuxConfig from '@/components/MuxConfig'
import DemuxConfig from '@/components/DemuxConfig'
import SelectorConfig from '@/components/SelectorConfig'
import TrigConfig from '@/components/TrigConfig'
import AssertConfig from '@/components/AssertConfig'
import DataStoreReadConfig from '@/components/DataStoreReadConfig'
import DataStoreWriteConfig from '@/components/DataStoreWriteConfig'
import SheetLabelSinkConfig from '@/components/SheetLabelSinkConfig'
import SheetLabelSourceConfig from '@/components/SheetLabelSourceConfig'
import CommentConfig from '@/components/CommentConfig'
import SubsystemConfig from '@/components/SubsystemConfig'
import ComponentReferenceConfig from '@/components/ComponentReferenceConfig'

export default function ComponentAuthoringPage({
  params,
}: {
  params: Promise<{ id: string; cid: string }>
}) {
  const { id: libraryId, cid: componentId } = use(params)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editable, setEditable] = useState(false)
  const [gitStatus, setGitStatus] = useState<LibraryGitStatus | null>(null)
  const [testFiles, setTestFiles] = useState<
    Array<{ libraryId: string; componentId: string; testId: string; name: string; filePath: string }>
  >([])
  const [doc, setDoc] = useState<ComponentDocument | null>(null)
  const [readme, setReadme] = useState('')
  const [activeTab, setActiveTab] = useState<string>('diagram')
  const [saving, setSaving] = useState(false)
  const [runningTests, setRunningTests] = useState(false)
  const [testRun, setTestRun] = useState<LibraryTestRunResponse | null>(null)
  const [openingBench, setOpeningBench] = useState<string | null>(null)

  // Zustand canvas store (used in-memory; autoSave disabled)
  const sheets = useModelStore((s) => s.sheets)
  const activeSheetId = useModelStore((s) => s.activeSheetId)
  const blocks = useModelStore((s) => s.blocks)
  const wires = useModelStore((s) => s.wires)
  const selectedBlockId = useModelStore((s) => s.selectedBlockId)
  const selectedBlockIds = useModelStore((s) => s.selectedBlockIds)
  const selectedWireId = useModelStore((s) => s.selectedWireId)
  const selectedWireIds = useModelStore((s) => s.selectedWireIds)
  const configBlock = useModelStore((s) => s.configBlock)

  const addBlock = useModelStore((s) => s.addBlock)
  const updateBlock = useModelStore((s) => s.updateBlock)
  const updateBlocks = useModelStore((s) => s.updateBlocks)
  const deleteBlock = useModelStore((s) => s.deleteBlock)
  const renameBlock = useModelStore((s) => s.renameBlock)
  const addWire = useModelStore((s) => s.addWire)
  const deleteWire = useModelStore((s) => s.deleteWire)
  const updateWireRouting = useModelStore((s) => s.updateWireRouting)
  const setSelectedBlockId = useModelStore((s) => s.setSelectedBlockId)
  const setSelectedBlocks = useModelStore((s) => s.setSelectedBlocks)
  const setSelectedWireId = useModelStore((s) => s.setSelectedWireId)
  const clearSelection = useModelStore((s) => s.clearSelection)
  const setConfigBlock = useModelStore((s) => s.setConfigBlock)
  const switchToSheet = useModelStore((s) => s.switchToSheet)
  const addSheet = useModelStore((s) => s.addSheet)
  const renameSheet = useModelStore((s) => s.renameSheet)
  const deleteSheet = useModelStore((s) => s.deleteSheet)
  const updateCurrentSheet = useModelStore((s) => s.updateCurrentSheet)
  const saveCurrentSheetData = useModelStore((s) => s.saveCurrentSheetData)
  const getParentSheetId = useModelStore((s) => s.getParentSheetId)

  const loadComponent = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await libraryApi.getComponent(libraryId, componentId)
      const compDoc = res.component.document
      setDoc(compDoc)
      setReadme(res.component.readme || '')
      setEditable(res.editable)
      setGitStatus(res.gitStatus)
      setTestFiles(res.testFiles || [])

      const loadedSheets: Sheet[] =
        compDoc.sheets && compDoc.sheets.length > 0
          ? (JSON.parse(JSON.stringify(compDoc.sheets)) as Sheet[])
          : [
              {
                id: 'main',
                name: 'Main',
                blocks: [],
                connections: [],
                extents: { width: 1000, height: 800 },
              },
            ]

      useModelStore.setState({
        model: null,
        autoSaveEnabled: false,
        sheets: loadedSheets,
        activeSheetId: loadedSheets[0].id,
        blocks: loadedSheets[0].blocks || [],
        wires: loadedSheets[0].connections || [],
        parameters: compDoc.parameters || [],
        dataStores: compDoc.dataStores || [],
        selectedBlockId: null,
        selectedBlockIds: [],
        selectedWireId: null,
        selectedWireIds: [],
        configBlock: null,
        isDirty: false,
        modelLoading: false,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load component')
    } finally {
      setLoading(false)
    }
  }, [libraryId, componentId])

  useEffect(() => {
    loadComponent()
  }, [loadComponent])

  const handleSyncPortsFromDiagram = () => {
    if (!doc) return
    saveCurrentSheetData()
    const currentSheets = useModelStore.getState().sheets
    const inferred = inferSubsystemPortSpecs(currentSheets as any)

    // Preserve existing descriptions/units/defaults for ports with matching names
    const mergeSpecs = (
      existing: SubsystemPortSpec[],
      next: SubsystemPortSpec[]
    ): SubsystemPortSpec[] => {
      const prevMap = new Map(existing.map((p) => [p.name, p]))
      return next.map((spec) => {
        const prev = prevMap.get(spec.name)
        return {
          ...spec,
          ...(prev?.unit ? { unit: prev.unit } : {}),
          ...(prev?.description ? { description: prev.description } : {}),
          ...(prev?.defaultValue !== undefined ? { defaultValue: prev.defaultValue } : {}),
        }
      })
    }

    setDoc({
      ...doc,
      inputPortSpecs: mergeSpecs(doc.inputPortSpecs || [], inferred.inputPortSpecs),
      outputPortSpecs: mergeSpecs(doc.outputPortSpecs || [], inferred.outputPortSpecs),
    })
    notifications.show({
      title: 'Ports synced',
      message: `Synced ${inferred.inputPortSpecs.length} input and ${inferred.outputPortSpecs.length} output port specs from diagram.`,
      color: 'blue',
    })
  }

  const handleSave = async () => {
    if (!doc || !editable) return
    setSaving(true)
    try {
      saveCurrentSheetData()
      const currentSheets = useModelStore.getState().sheets
      const inferred = inferSubsystemPortSpecs(currentSheets as any)

      // Keep declared port specs aligned with any newly added/removed ports in the diagram
      const mergeSpecs = (
        existing: SubsystemPortSpec[],
        next: SubsystemPortSpec[]
      ): SubsystemPortSpec[] => {
        if (next.length === 0) return existing
        const prevMap = new Map(existing.map((p) => [p.name, p]))
        return next.map((spec) => {
          const prev = prevMap.get(spec.name)
          return {
            ...spec,
            ...(prev?.unit ? { unit: prev.unit } : {}),
            ...(prev?.description ? { description: prev.description } : {}),
            ...(prev?.defaultValue !== undefined ? { defaultValue: prev.defaultValue } : {}),
          }
        })
      }

      const nextDoc: ComponentDocument = {
        ...doc,
        inputPortSpecs: mergeSpecs(doc.inputPortSpecs || [], inferred.inputPortSpecs),
        outputPortSpecs: mergeSpecs(doc.outputPortSpecs || [], inferred.outputPortSpecs),
        sheets: currentSheets as any,
      }

      await libraryApi.saveComponent(libraryId, componentId, nextDoc, readme)
      setDoc(nextDoc)
      useModelStore.setState({ isDirty: false })
      notifications.show({
        title: 'Component saved',
        message: `Saved components/${componentId}/component.json and README.md.`,
        color: 'green',
      })
    } catch (err) {
      notifications.show({
        title: 'Save failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleRunTests = async () => {
    setRunningTests(true)
    try {
      if (editable && useModelStore.getState().isDirty) {
        await handleSave()
      }
      const res = await libraryApi.runTests(libraryId, { componentId })
      setTestRun(res)
      setActiveTab('tests')
      const allPass = res.summary.failed === 0 && res.summary.errors === 0
      notifications.show({
        title: allPass ? 'Tests passed' : 'Tests failed',
        message: `${res.summary.passed}/${res.summary.total} passed, ${res.summary.failed} failed, ${res.summary.errors} errors.`,
        color: allPass ? 'green' : 'red',
      })
    } catch (err) {
      notifications.show({
        title: 'Test run failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setRunningTests(false)
    }
  }

  const handleOpenBenchInEditor = async (filePath: string, name: string) => {
    setOpeningBench(filePath)
    try {
      const res = await libraryApi.openTestBenchInEditor(libraryId, filePath, name)
      window.open(`/models/${encodeURIComponent(res.modelId)}`, '_blank', 'noopener')
    } catch (err) {
      notifications.show({
        title: 'Failed to open test bench',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setOpeningBench(null)
    }
  }

  const handleCanvasDrop = async (
    x: number,
    y: number,
    blockType: string,
    componentRef?: LibraryComponentDragPayload
  ) => {
    if (!editable) return

    if (componentRef) {
      if (componentRef.libraryId === libraryId && componentRef.componentId === componentId) {
        notifications.show({
          title: 'Recursive component blocked',
          message: 'A component cannot reference itself.',
          color: 'red',
        })
        return
      }
      try {
        const res = await libraryApi.getComponent(
          componentRef.libraryId,
          componentRef.componentId,
          componentRef.ref
        )
        const resolved = res.component
        const cdoc = resolved.document
        const snapshot = toEmbeddedSnapshot(resolved)
        const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)

        const store = useModelStore.getState()
        const taken = new Set(store.blocks.map((b) => b.name))
        const baseName = (cdoc.name || cdoc.id).replace(/[^a-zA-Z0-9_]+/g, '_') || 'Component'
        let name = baseName
        let n = 1
        while (taken.has(name)) {
          n++
          name = `${baseName}_${n}`
        }

        const inputPorts = (cdoc.inputPortSpecs || []).map((p) => p.name)
        const outputPorts = (cdoc.outputPortSpecs || []).map((p) => p.name)
        const baseBlock = createBlock(cdoc.blockType || 'subsystem', {
          position: { x, y },
          existingBlockCount: store.blocks.length + 1,
        }) as BlockData

        const newBlock: BlockData = {
          ...baseBlock,
          name,
          inputs: inputPorts,
          outputs: outputPorts,
          parameters: {
            ...baseBlock.parameters,
            sheets: [],
            inputPorts,
            outputPorts,
            inputPortSpecs: cdoc.inputPortSpecs || [],
            outputPortSpecs: cdoc.outputPortSpecs || [],
            parameters: JSON.parse(JSON.stringify(cdoc.parameters || [])),
            showEnableInput: cdoc.showEnableInput === true,
            showPortNames: true,
            codeGenStrategy: 'segregated_atomic',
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
        }
        store.upsertComponentSnapshot(snapshotKey, snapshot)
        addBlock(newBlock)
        updateCurrentSheet({ blocks: [...useModelStore.getState().blocks] })
      } catch (err) {
        notifications.show({
          title: 'Failed to place component',
          message: err instanceof Error ? err.message : 'Unknown error',
          color: 'red',
        })
      }
      return
    }

    const newBlock = createBlock(blockType, {
      position: { x, y },
      existingBlockCount: blocks.length + 1,
    }) as BlockData
    addBlock(newBlock)
    updateCurrentSheet({ blocks: [...blocks, newBlock] })
  }

  const handleWireCreate = (sourcePort: PortInfo, targetPort: PortInfo) => {
    if (!editable) return
    const newWire: WireData = {
      id: `wire_${Date.now()}`,
      sourceBlockId: sourcePort.blockId,
      sourcePortIndex: sourcePort.portIndex,
      targetBlockId: targetPort.blockId,
      targetPortIndex: targetPort.portIndex,
    }
    addWire(newWire)
    updateCurrentSheet({ connections: [...wires, newWire] })
  }

  const handleBlockConfigUpdate = (parameters: Record<string, any>) => {
    if (!configBlock || !editable) return
    updateBlock(configBlock.id, {
      parameters: mergeDialogParameters(configBlock.type, configBlock.parameters, parameters),
    })
    saveCurrentSheetData()
  }

  if (loading) {
    return (
      <Center h="60vh">
        <Stack align="center">
          <Loader size="lg" />
          <Text c="dimmed">Loading component authoring workspace…</Text>
        </Stack>
      </Center>
    )
  }

  if (error || !doc) {
    return (
      <Box p="xl">
        <Alert color="red" title="Could not load component">
          {error || 'Component not found.'}
        </Alert>
        <Button
          mt="md"
          component={Link}
          href={`/libraries/${encodeURIComponent(libraryId)}`}
          leftSection={<IconArrowLeft size={16} />}
        >
          Back to Library
        </Button>
      </Box>
    )
  }

  const isInSubsystem = !sheets.some((s) => s.id === activeSheetId)

  return (
    <AppShell
      header={{ height: 56 }}
      navbar={activeTab === 'diagram' ? { width: 270, breakpoint: 'sm' } : undefined}
      padding={0}
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap">
            <Button
              component={Link}
              href={`/libraries/${encodeURIComponent(libraryId)}`}
              variant="subtle"
              size="xs"
              leftSection={<IconArrowLeft size={14} />}
            >
              {libraryId}
            </Button>
            <Text size="sm" c="dimmed">/</Text>
            <Text fw={600} size="sm">{doc.name}</Text>
            <Code fz="xs">{doc.id}</Code>
            <Badge size="xs" color={editable ? 'violet' : 'gray'} variant="light">
              {editable ? 'Authoring Mode' : 'Read-Only'}
            </Badge>
            {gitStatus?.isGitRepo && (
              <Badge size="xs" color={gitStatus.dirty ? 'orange' : 'green'} variant="light" leftSection={<IconGitBranch size={10} />}>
                {gitStatus.branch || 'detached'} {gitStatus.headCommit ? gitStatus.headCommit.slice(0, 7) : ''}
                {gitStatus.dirty ? ' · dirty' : ''}
              </Badge>
            )}
          </Group>

          <Group gap="xs" wrap="nowrap">
            <Tabs value={activeTab} onChange={(v) => v && setActiveTab(v)} variant="pills">
              <Tabs.List>
                <Tabs.Tab value="diagram" leftSection={<IconLayoutGrid size={14} />}>
                  Diagram
                </Tabs.Tab>
                <Tabs.Tab value="interface" leftSection={<IconSettings size={14} />}>
                  Interface ({(doc.inputPortSpecs || []).length}/{(doc.outputPortSpecs || []).length})
                </Tabs.Tab>
                <Tabs.Tab value="docs" leftSection={<IconFileDescription size={14} />}>
                  Docs
                </Tabs.Tab>
                <Tabs.Tab value="tests" leftSection={<IconFlask size={14} />}>
                  Tests ({testFiles.length})
                </Tabs.Tab>
              </Tabs.List>
            </Tabs>

            <Divider orientation="vertical" />

            <Button
              size="xs"
              variant="light"
              color="green"
              leftSection={<IconPlayerPlay size={14} />}
              loading={runningTests}
              onClick={handleRunTests}
            >
              Run Tests
            </Button>
            {editable && (
              <Button
                size="xs"
                leftSection={<IconDeviceFloppy size={14} />}
                loading={saving}
                onClick={handleSave}
              >
                Save Component
              </Button>
            )}
          </Group>
        </Group>
      </AppShell.Header>

      {activeTab === 'diagram' && (
        <AppShell.Navbar>
          <BlockLibrarySidebar />
        </AppShell.Navbar>
      )}

      <AppShell.Main>
        {!editable && (
          <Alert color="blue" icon={<IconLock size={15} />} py="xs" radius={0}>
            <Text size="xs">
              This component belongs to a managed Git clone and is read-only. Link a local checkout of the library to edit it.
            </Text>
          </Alert>
        )}

        {/* DIAGRAM TAB */}
        {activeTab === 'diagram' && (
          <Box h="calc(100vh - 56px)" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <SheetTabs
              sheets={sheets}
              activeSheetId={activeSheetId}
              onSheetChange={switchToSheet}
              onAddSheet={() => {
                if (!editable) return
                saveCurrentSheetData()
                const newSheetId = `sheet_${Date.now()}`
                addSheet({
                  id: newSheetId,
                  name: `Sheet ${sheets.length + 1}`,
                  blocks: [],
                  connections: [],
                  extents: { width: 1000, height: 800 },
                })
                switchToSheet(newSheetId)
              }}
              onRenameSheet={(sid, name) => editable && renameSheet(sid, name)}
              onDeleteSheet={(sid) => editable && deleteSheet(sid)}
              isInSubsystem={isInSubsystem}
              parentSheetId={getParentSheetId(activeSheetId)}
              onNavigateToParent={() => {
                const parentId = getParentSheetId(activeSheetId)
                if (parentId) switchToSheet(parentId)
              }}
            />
            <SheetBreadcrumbs
              breadcrumbs={getSheetPath(sheets, activeSheetId)}
              onNavigate={switchToSheet}
            />
            <Box style={{ flex: 1, position: 'relative', minHeight: 0 }}>
              <CanvasReactFlow
                blocks={blocks}
                wires={wires}
                selectedBlockId={selectedBlockId}
                selectedBlockIds={selectedBlockIds}
                selectedWireId={selectedWireId}
                selectedWireIds={selectedWireIds}
                sheets={sheets.map((s) => ({ id: s.id, name: s.name }))}
                onDrop={handleCanvasDrop}
                onBlockMove={(bid, pos) => {
                  if (!editable) return
                  updateBlock(bid, { position: pos })
                  saveCurrentSheetData()
                }}
                onBlocksMove={(moves) => {
                  if (!editable) return
                  updateBlocks(moves.map((m) => ({ id: m.id, updates: { position: m.position } })))
                  saveCurrentSheetData()
                }}
                onBlockSelect={setSelectedBlockId}
                onBlocksSelect={setSelectedBlocks}
                onBlockDoubleClick={(bid) => {
                  const target = blocks.find((b) => b.id === bid)
                  if (!target) return
                  const innerSheets = target.parameters?.sheets
                  if (isSubsystemLike(target) && !isLibraryComponentRef(target) && Array.isArray(innerSheets) && innerSheets.length > 0) {
                    switchToSheet(innerSheets[0].id)
                    return
                  }
                  setConfigBlock(target)
                }}
                onBlockDelete={(ids) => {
                  if (!editable) return
                  for (const bid of ids) deleteBlock(bid)
                  clearSelection()
                }}
                onWireCreate={handleWireCreate}
                onWireSelect={setSelectedWireId}
                onWireDelete={(wid) => {
                  if (!editable) return
                  deleteWire(wid)
                  saveCurrentSheetData()
                }}
                onWireRoutingChange={(wid, routing) => {
                  if (!editable) return
                  updateWireRouting(wid, routing)
                  saveCurrentSheetData()
                }}
                onSheetNavigate={switchToSheet}
                onClearSelection={clearSelection}
                onBlockRename={(bid, newName) =>
                  editable ? renameBlock(bid, newName) : { success: false, error: 'Read-only component' }
                }
              />
            </Box>
          </Box>
        )}

        {/* INTERFACE & METADATA TAB */}
        {activeTab === 'interface' && (
          <ScrollArea h="calc(100vh - 56px)" p="lg">
            <Stack gap="lg" maw={1000} mx="auto">
              <Paper withBorder p="md" radius="md">
                <Text fw={600} mb="sm">
                  Component Metadata
                </Text>
                <Stack gap="sm">
                  <Group grow>
                    <TextInput
                      label="Display Name"
                      disabled={!editable}
                      value={doc.name}
                      onChange={(e) => setDoc({ ...doc, name: e.currentTarget.value })}
                    />
                    <TextInput
                      label="Version"
                      disabled={!editable}
                      value={doc.version}
                      onChange={(e) => setDoc({ ...doc, version: e.currentTarget.value })}
                    />
                    <TextInput
                      label="Category"
                      disabled={!editable}
                      value={doc.category || ''}
                      onChange={(e) => setDoc({ ...doc, category: e.currentTarget.value })}
                    />
                    <TextInput
                      label="Icon"
                      disabled={!editable}
                      value={doc.icon || ''}
                      onChange={(e) => setDoc({ ...doc, icon: e.currentTarget.value })}
                    />
                  </Group>
                  <Textarea
                    label="Description"
                    disabled={!editable}
                    minRows={2}
                    value={doc.description || ''}
                    onChange={(e) => setDoc({ ...doc, description: e.currentTarget.value })}
                  />
                  <Group grow>
                    <Select
                      label="Block Type"
                      disabled={!editable}
                      value={doc.blockType || 'subsystem'}
                      onChange={(v) =>
                        setDoc({ ...doc, blockType: (v as 'subsystem' | 'for_iterator_subsystem') || 'subsystem' })
                      }
                      data={[
                        { value: 'subsystem', label: 'Subsystem' },
                        { value: 'for_iterator_subsystem', label: 'For Iterator Subsystem' },
                      ]}
                    />
                    <Select
                      label="Subsystem Function (Auto-layout role)"
                      disabled={!editable}
                      clearable
                      value={doc.subsystemFunction || null}
                      onChange={(v) => setDoc({ ...doc, subsystemFunction: (v as any) || undefined })}
                      data={[
                        { value: 'controller', label: 'Controller' },
                        { value: 'actuator', label: 'Actuator' },
                        { value: 'plant', label: 'Plant' },
                        { value: 'sensor', label: 'Sensor' },
                        { value: 'compensator', label: 'Compensator' },
                        { value: 'other', label: 'Other' },
                      ]}
                    />
                  </Group>
                  <Switch
                    label="Expose Enable Input Port"
                    disabled={!editable}
                    checked={doc.showEnableInput === true}
                    onChange={(e) => setDoc({ ...doc, showEnableInput: e.currentTarget.checked })}
                  />
                </Stack>
              </Paper>

              {/* Input & Output Port Contracts */}
              <Paper withBorder p="md" radius="md">
                <Group justify="space-between" mb="sm">
                  <Text fw={600}>Port Interface Contracts</Text>
                  {editable && (
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconRefresh size={14} />}
                      onClick={handleSyncPortsFromDiagram}
                    >
                      Sync Ports from Diagram
                    </Button>
                  )}
                </Group>

                <Text size="sm" fw={500} mb="xs">
                  Input Ports ({(doc.inputPortSpecs || []).length})
                </Text>
                <Table withTableBorder fz="xs" mb="md">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Name</Table.Th>
                      <Table.Th>Data Type</Table.Th>
                      <Table.Th>Unit</Table.Th>
                      <Table.Th>Default Value (Optional)</Table.Th>
                      <Table.Th>Description</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {(doc.inputPortSpecs || []).map((spec, idx) => (
                      <Table.Tr key={`${spec.name}-${idx}`}>
                        <Table.Td ff="monospace">{spec.name}</Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            value={spec.dataType}
                            onChange={(e) => {
                              const next = [...(doc.inputPortSpecs || [])]
                              next[idx] = { ...spec, dataType: e.currentTarget.value as any }
                              setDoc({ ...doc, inputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            placeholder="e.g. rad/s"
                            value={spec.unit || ''}
                            onChange={(e) => {
                              const next = [...(doc.inputPortSpecs || [])]
                              next[idx] = { ...spec, unit: e.currentTarget.value || undefined }
                              setDoc({ ...doc, inputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            placeholder="e.g. 0.0"
                            value={spec.defaultValue ?? ''}
                            onChange={(e) => {
                              const next = [...(doc.inputPortSpecs || [])]
                              next[idx] = { ...spec, defaultValue: e.currentTarget.value || undefined }
                              setDoc({ ...doc, inputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            value={spec.description || ''}
                            onChange={(e) => {
                              const next = [...(doc.inputPortSpecs || [])]
                              next[idx] = { ...spec, description: e.currentTarget.value || undefined }
                              setDoc({ ...doc, inputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>

                <Text size="sm" fw={500} mb="xs">
                  Output Ports ({(doc.outputPortSpecs || []).length})
                </Text>
                <Table withTableBorder fz="xs">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Name</Table.Th>
                      <Table.Th>Data Type</Table.Th>
                      <Table.Th>Unit</Table.Th>
                      <Table.Th>Description</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {(doc.outputPortSpecs || []).map((spec, idx) => (
                      <Table.Tr key={`${spec.name}-${idx}`}>
                        <Table.Td ff="monospace">{spec.name}</Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            value={spec.dataType}
                            onChange={(e) => {
                              const next = [...(doc.outputPortSpecs || [])]
                              next[idx] = { ...spec, dataType: e.currentTarget.value as any }
                              setDoc({ ...doc, outputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            placeholder="e.g. N"
                            value={spec.unit || ''}
                            onChange={(e) => {
                              const next = [...(doc.outputPortSpecs || [])]
                              next[idx] = { ...spec, unit: e.currentTarget.value || undefined }
                              setDoc({ ...doc, outputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                        <Table.Td>
                          <TextInput
                            size="xs"
                            disabled={!editable}
                            value={spec.description || ''}
                            onChange={(e) => {
                              const next = [...(doc.outputPortSpecs || [])]
                              next[idx] = { ...spec, description: e.currentTarget.value || undefined }
                              setDoc({ ...doc, outputPortSpecs: next })
                            }}
                          />
                        </Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Paper>

              {/* Parameters */}
              <Paper withBorder p="md" radius="md">
                <Group justify="space-between" mb="sm">
                  <Text fw={600}>Instance Parameters ({(doc.parameters || []).length})</Text>
                  {editable && (
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconPlus size={14} />}
                      onClick={() => {
                        const existing = doc.parameters || []
                        const newParam: ModelParameter = {
                          name: `param_${existing.length + 1}`,
                          dataType: 'double',
                          defaultValue: '1.0',
                        }
                        setDoc({ ...doc, parameters: [...existing, newParam] })
                      }}
                    >
                      Add Parameter
                    </Button>
                  )}
                </Group>
                {(doc.parameters || []).length === 0 ? (
                  <Text size="xs" c="dimmed">
                    No component parameters defined.
                  </Text>
                ) : (
                  <Table withTableBorder fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Name</Table.Th>
                        <Table.Th>Type</Table.Th>
                        <Table.Th>Default Value</Table.Th>
                        {editable && <Table.Th w={40}></Table.Th>}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {(doc.parameters || []).map((p, idx) => (
                        <Table.Tr key={`${p.name}-${idx}`}>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={p.name}
                              onChange={(e) => {
                                const next = [...(doc.parameters || [])]
                                next[idx] = { ...p, name: e.currentTarget.value }
                                setDoc({ ...doc, parameters: next })
                              }}
                            />
                          </Table.Td>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={String(p.dataType || p.signalType || 'double')}
                              onChange={(e) => {
                                const next = [...(doc.parameters || [])]
                                next[idx] = { ...p, dataType: e.currentTarget.value as any }
                                setDoc({ ...doc, parameters: next })
                              }}
                            />
                          </Table.Td>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={p.defaultValue !== undefined ? p.defaultValue : JSON.stringify(p.value ?? 0)}
                              onChange={(e) => {
                                const next = [...(doc.parameters || [])]
                                next[idx] = { name: p.name, dataType: (p.dataType || p.signalType || 'double') as any, defaultValue: e.currentTarget.value }
                                setDoc({ ...doc, parameters: next })
                              }}
                            />
                          </Table.Td>
                          {editable && (
                            <Table.Td>
                              <ActionIcon
                                size="sm"
                                color="red"
                                variant="subtle"
                                onClick={() => {
                                  const next = (doc.parameters || []).filter((_, i) => i !== idx)
                                  setDoc({ ...doc, parameters: next })
                                }}
                              >
                                <IconTrash size={14} />
                              </ActionIcon>
                            </Table.Td>
                          )}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
              </Paper>

              {/* Private Data Stores */}
              <Paper withBorder p="md" radius="md">
                <Group justify="space-between" mb="sm">
                  <Text fw={600}>Private Data Stores ({(doc.dataStores || []).length})</Text>
                  {editable && (
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconPlus size={14} />}
                      onClick={() => {
                        const existing = doc.dataStores || []
                        const ds: DataStore = {
                          name: `store_${existing.length + 1}`,
                          dataType: 'double',
                          initialValue: '0',
                        }
                        setDoc({ ...doc, dataStores: [...existing, ds] })
                      }}
                    >
                      Add Data Store
                    </Button>
                  )}
                </Group>
                {(doc.dataStores || []).length === 0 ? (
                  <Text size="xs" c="dimmed">
                    No private data stores. Component data stores are encapsulated per instance and invisible to host models.
                  </Text>
                ) : (
                  <Table withTableBorder fz="xs">
                    <Table.Thead>
                      <Table.Tr>
                        <Table.Th>Name</Table.Th>
                        <Table.Th>Type</Table.Th>
                        <Table.Th>Initial Value</Table.Th>
                        {editable && <Table.Th w={40}></Table.Th>}
                      </Table.Tr>
                    </Table.Thead>
                    <Table.Tbody>
                      {(doc.dataStores || []).map((ds, idx) => (
                        <Table.Tr key={`${ds.name}-${idx}`}>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={ds.name}
                              onChange={(e) => {
                                const next = [...(doc.dataStores || [])]
                                next[idx] = { ...ds, name: e.currentTarget.value }
                                setDoc({ ...doc, dataStores: next })
                              }}
                            />
                          </Table.Td>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={String(ds.dataType || 'double')}
                              onChange={(e) => {
                                const next = [...(doc.dataStores || [])]
                                next[idx] = { ...ds, dataType: e.currentTarget.value as any }
                                setDoc({ ...doc, dataStores: next })
                              }}
                            />
                          </Table.Td>
                          <Table.Td>
                            <TextInput
                              size="xs"
                              disabled={!editable}
                              value={ds.initialValue ?? '0'}
                              onChange={(e) => {
                                const next = [...(doc.dataStores || [])]
                                next[idx] = { ...ds, initialValue: e.currentTarget.value }
                                setDoc({ ...doc, dataStores: next })
                              }}
                            />
                          </Table.Td>
                          {editable && (
                            <Table.Td>
                              <ActionIcon
                                size="sm"
                                color="red"
                                variant="subtle"
                                onClick={() => {
                                  const next = (doc.dataStores || []).filter((_, i) => i !== idx)
                                  setDoc({ ...doc, dataStores: next })
                                }}
                              >
                                <IconTrash size={14} />
                              </ActionIcon>
                            </Table.Td>
                          )}
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
              </Paper>
            </Stack>
          </ScrollArea>
        )}

        {/* DOCS TAB */}
        {activeTab === 'docs' && (
          <ScrollArea h="calc(100vh - 56px)" p="lg">
            <Stack gap="md" maw={900} mx="auto">
              <Text fw={600}>Component Documentation (README.md)</Text>
              <Text size="xs" c="dimmed">
                Document physical equations, coordinate frames, units, assumptions, and validation references.
              </Text>
              <Textarea
                disabled={!editable}
                minRows={18}
                autosize
                styles={{ input: { fontFamily: 'var(--mantine-font-family-monospace)' } }}
                value={readme}
                onChange={(e) => setReadme(e.currentTarget.value)}
                placeholder="# Component Name&#10;&#10;Describe inputs, outputs, units, and model equations..."
              />
            </Stack>
          </ScrollArea>
        )}

        {/* TESTS TAB */}
        {activeTab === 'tests' && (
          <ScrollArea h="calc(100vh - 56px)" p="lg">
            <Stack gap="md" maw={1000} mx="auto">
              <Group justify="space-between">
                <div>
                  <Text fw={600}>Component Test Benches ({testFiles.length})</Text>
                  <Text size="xs" c="dimmed">
                    Native tests compile and run in C via <Code>modelTestRunner</Code>. Open any bench in the full editor to inspect signal plots in WebAssembly.
                  </Text>
                </div>
                <Button
                  color="green"
                  leftSection={<IconPlayerPlay size={16} />}
                  loading={runningTests}
                  onClick={handleRunTests}
                >
                  Run Component Tests (Native)
                </Button>
              </Group>

              {testFiles.length === 0 ? (
                <Alert color="gray">
                  No test benches found under <Code>components/{componentId}/tests/</Code>.
                </Alert>
              ) : (
                <Table withTableBorder striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Test Bench</Table.Th>
                      <Table.Th>Last Run</Table.Th>
                      <Table.Th>Asserts</Table.Th>
                      <Table.Th w={200}>Actions</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {testFiles.map((tf) => {
                      const runResult = testRun?.results.find((r) => r.testId === tf.testId)
                      const status = runResult?.report.status
                      return (
                        <Table.Tr key={tf.testId}>
                          <Table.Td>
                            <Text size="sm" fw={500}>
                              {tf.name}
                            </Text>
                            <Text size="xs" c="dimmed" ff="monospace">
                              {tf.filePath}
                            </Text>
                          </Table.Td>
                          <Table.Td>
                            {status ? (
                              <Badge
                                size="xs"
                                color={
                                  status === 'passed'
                                    ? 'green'
                                    : status === 'failed'
                                    ? 'red'
                                    : status === 'error'
                                    ? 'orange'
                                    : 'gray'
                                }
                                leftSection={
                                  status === 'passed' ? (
                                    <IconCheck size={10} />
                                  ) : status === 'failed' || status === 'error' ? (
                                    <IconX size={10} />
                                  ) : undefined
                                }
                              >
                                {status} ({runResult.report.elapsedMs} ms)
                              </Badge>
                            ) : (
                              <Text size="xs" c="dimmed">
                                Not run yet
                              </Text>
                            )}
                            {runResult?.report.error && (
                              <Text size="xs" c="red" mt={4}>
                                {runResult.report.error}
                              </Text>
                            )}
                          </Table.Td>
                          <Table.Td>
                            {runResult?.report.asserts ? (
                              <Stack gap={2}>
                                {runResult.report.asserts.map((a) => (
                                  <Text key={a.blockId} size="xs" c={a.status === 'passed' ? 'green' : 'red'}>
                                    {a.status === 'passed' ? '✓' : '✗'} {a.name}
                                    {a.status !== 'passed' ? ` (${a.failures}× fail${a.firstFailTime !== null ? `, first t=${a.firstFailTime.toFixed(4)}s` : ''})` : ''}
                                  </Text>
                                ))}
                              </Stack>
                            ) : (
                              '—'
                            )}
                          </Table.Td>
                          <Table.Td>
                            <Button
                              size="compact-xs"
                              variant="default"
                              leftSection={<IconExternalLink size={12} />}
                              loading={openingBench === tf.filePath}
                              onClick={() => handleOpenBenchInEditor(tf.filePath, `${doc.name} — ${tf.name}`)}
                            >
                              Open in Editor (WASM)
                            </Button>
                          </Table.Td>
                        </Table.Tr>
                      )
                    })}
                  </Table.Tbody>
                </Table>
              )}
            </Stack>
          </ScrollArea>
        )}
      </AppShell.Main>

      {/* Block Config Modals inside Diagram tab */}
      {configBlock && (
        <>
          {(configBlock.type === 'input_port' || configBlock.type === 'output_port') && (
            <InputPortConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'source' && (
            <SourceConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'scale' && (
            <ScaleConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'sum' && (
            <SumConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'limit' && (
            <LimitConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'rate_limiter' && (
            <RateLimiterConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'integrator' && (
            <IntegratorConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'unit_delay' && (
            <UnitDelayConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'derivative' && (
            <DerivativeConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'transfer_function' && (
            <TransferFunctionConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'discrete_transform' && (
            <DiscreteTransformConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'lookup_1d' && (
            <Lookup1DConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'lookup_2d' && (
            <Lookup2DConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'evaluate' && (
            <EvaluateConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'condition' && (
            <ConditionConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'mux' && (
            <MuxConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'demux' && (
            <DemuxConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'selector' && (
            <SelectorConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'trig' && (
            <TrigConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'assert' && (
            <AssertConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'data_store_read' && (
            <DataStoreReadConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'data_store_write' && (
            <DataStoreWriteConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {configBlock.type === 'sheet_label_sink' && (
            <SheetLabelSinkConfig
              block={configBlock}
              blocks={blocks}
              allSheetsBlocks={sheets.flatMap((s) => s.blocks)}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'sheet_label_source' && (
            <SheetLabelSourceConfig
              block={configBlock}
              blocks={blocks}
              allSheetsBlocks={sheets.flatMap((s) => s.blocks)}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'comment' && (
            <CommentConfig block={configBlock} onUpdate={handleBlockConfigUpdate} onClose={() => setConfigBlock(null)} />
          )}
          {isSubsystemLike(configBlock) && isLibraryComponentRef(configBlock) && (
            <ComponentReferenceConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {isSubsystemLike(configBlock) && !isLibraryComponentRef(configBlock) && (
            <SubsystemConfig
              block={configBlock}
              availableSheets={sheets.filter((s) => s.id !== activeSheetId)}
              allBlocks={blocks}
              allWires={wires}
              onUpdate={handleBlockConfigUpdate}
              onRename={(newName) =>
                editable ? renameBlock(configBlock.id, newName) : { success: false, error: 'Read-only component' }
              }
              onClose={() => setConfigBlock(null)}
              onSheetNavigate={(sid) => {
                switchToSheet(sid)
                setConfigBlock(null)
              }}
            />
          )}
        </>
      )}
    </AppShell>
  )
}

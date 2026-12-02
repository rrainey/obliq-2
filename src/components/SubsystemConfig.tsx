// components/SubsystemConfig.tsx
'use client'

import { useMemo, useState } from 'react'
import { Modal, TextInput, NumberInput, Select, Button, Stack, Group, Alert, Text, Table, ActionIcon, Checkbox, Divider, Collapse, Paper } from '@mantine/core'
import { IconInfoCircle, IconPlus, IconPencil, IconTrash, IconExternalLink, IconCheck, IconX, IconChevronDown } from '@tabler/icons-react'
import { BlockData } from './BlockNode'
import type { WireData } from './Wire'
import SubsystemFunctionSelect from './SubsystemFunctionSelect'
import { isSubsystemFunction, modelBlockLookup, type SubsystemFunction } from '@/lib/layout/subsystemRole'
import { Sheet } from '@/lib/modelStore'
import { ModelParameter } from '@/lib/modelSchema'
import { isValidType, getTypeValidationError } from '@/lib/typeValidator'
import { isValidC99Initializer, getC99InitializerError, toC99Initializer, parseC99Initializer } from '@/lib/c99InitializerValidator'
import { createInputPortBlock, createOutputPortBlock } from '@/lib/blockFactory'
import {
  isSubsystemReference,
  resolveSubsystemDefinition
} from '@/lib/subsystemReference'
import { withPreviousParameters } from '@/lib/blocks/dialogParameters'

interface SubsystemConfigProps {
  block: BlockData
  availableSheets?: Sheet[]
  /** All blocks on the active sheet (for resolving reference definitions). */
  allBlocks?: BlockData[]
  /** All wires on the active sheet (for the suggested subsystem function). */
  allWires?: WireData[]
  onUpdate: (parameters: Record<string, any>) => void
  onRename?: (newName: string) => void
  onClose: () => void
  onSheetNavigate?: (sheetId: string) => void
  /** After saving a definition's parameter schema, sync all references. */
  onSyncReferences?: (definitionId: string) => void
  /** Jump to the definition block's config / first sheet. */
  onOpenDefinition?: (definitionId: string) => void
}

type CodeGenStrategy = 'flatten' | 'segregated' | 'segregated_atomic'

const CODE_GEN_STRATEGY_OPTIONS = [
  { value: 'flatten', label: 'Flatten', description: 'Pulls all blocks into the top-level model (default)' },
  { value: 'segregated', label: 'Segregated', description: 'Keeps subsystem blocks separate during code generation' },
  { value: 'segregated_atomic', label: 'Segregated, atomic', description: 'Keeps subsystem blocks separate and treats them as atomic units' },
]

interface ParameterFormData {
  name: string
  dataType: string
  defaultValue: string
}

export default function SubsystemConfig({
  block,
  availableSheets = [],
  allBlocks = [],
  allWires = [],
  onUpdate,
  onRename,
  onClose,
  onSheetNavigate,
  onSyncReferences,
  onOpenDefinition
}: SubsystemConfigProps) {
  const isForIterator = block.type === 'for_iterator_subsystem'
  const isReference = isSubsystemReference(block)
  const definition = isReference
    ? resolveSubsystemDefinition(block, allBlocks.length ? allBlocks : [block])
    : null

  const [blockName, setBlockName] = useState(block.name)
  const [sheets, setSheets] = useState<Sheet[]>(block.parameters?.sheets || [])
  const [inputPorts, setInputPorts] = useState(block.parameters?.inputPorts || ['Input1'])
  const [outputPorts, setOutputPorts] = useState(block.parameters?.outputPorts || ['Output1'])
  const [editingSheetId, setEditingSheetId] = useState<string | null>(null)
  const [editingSheetName, setEditingSheetName] = useState('')
  const [showEnableInput, setShowEnableInput] = useState(block.parameters?.showEnableInput || false)
  const [showPortNames, setShowPortNames] = useState(block.parameters?.showPortNames || false)
  const [codeGenStrategy, setCodeGenStrategy] = useState<CodeGenStrategy>(() => {
    const raw = block.parameters?.codeGenStrategy as CodeGenStrategy | undefined
    if (isForIterator) {
      return raw === 'segregated' || raw === 'segregated_atomic' ? raw : 'segregated_atomic'
    }
    return raw || 'flatten'
  })
  const [iterationLimit, setIterationLimit] = useState<number>(
    Math.max(1, Math.trunc(Number(block.parameters?.iterationLimit ?? 1)) || 1)
  )
  const [indexBase, setIndexBase] = useState<string>(
    block.parameters?.indexBase === 0 ? '0' : '1'
  )
  const [resetStates, setResetStates] = useState<'held' | 'reset'>(
    block.parameters?.resetStates === 'reset' ? 'reset' : 'held'
  )
  const [accumulateOutputs, setAccumulateOutputs] = useState<boolean>(
    !!block.parameters?.accumulateOutputs
  )
  const [parameters, setParameters] = useState<ModelParameter[]>(block.parameters?.parameters || [])
  const [editingParamIndex, setEditingParamIndex] = useState<number | null>(null)
  const [addingParam, setAddingParam] = useState(false)
  const [paramFormData, setParamFormData] = useState<ParameterFormData>({ name: '', dataType: 'double', defaultValue: '0' })
  const [paramFormError, setParamFormError] = useState<string | null>(null)
  const [showParameters, setShowParameters] = useState(isReference)
  const [subsystemFunction, setSubsystemFunction] = useState<SubsystemFunction | null>(
    isSubsystemFunction(block.parameters?.subsystemFunction) ? block.parameters!.subsystemFunction : null
  )
  // Definitions of subsystem references: on this sheet first, then on the other sheets
  const lookupDefinition = useMemo(() => {
    const others = modelBlockLookup(availableSheets)
    return (id: string) => allBlocks.find(b => b.id === id) ?? others(id)
  }, [allBlocks, availableSheets])

  const escapeRegExp = (string: string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /**
   * True when a declared port has no matching port block in the subsystem's
   * sheets. Such a subsystem cannot have its output types determined, so the
   * save path rebuilds the missing blocks even if the port list is unchanged.
   */
  const needsPortBlockRepair = (
    sheetList: Sheet[],
    inputs: string[],
    outputs: string[],
  ): boolean => {
    const found = { input_port: new Set<string>(), output_port: new Set<string>() }
    for (const sheet of sheetList) {
      for (const b of sheet.blocks || []) {
        if (b.type === 'input_port' || b.type === 'output_port') {
          found[b.type].add(b.parameters?.portName || b.name)
        }
      }
    }
    return inputs.some(n => !found.input_port.has(n))
      || outputs.some(n => !found.output_port.has(n))
  }

  const handleSave = () => {
    // Reference: instance parameter values only (schema/body owned by definition)
    if (isReference) {
      onUpdate({
        ...(block.parameters || {}),
        isReference: true,
        referencedSubsystemId: block.parameters?.referencedSubsystemId,
        codeGenStrategy: 'segregated_atomic',
        sheets: [],
        inputPorts: block.parameters?.inputPorts || inputPorts,
        outputPorts: block.parameters?.outputPorts || outputPorts,
        showEnableInput: block.parameters?.showEnableInput || false,
        showPortNames,
        parameters,
        subsystemFunction: subsystemFunction ?? undefined,
      })
      if (blockName !== block.name && onRename) onRename(blockName)
      onClose()
      return
    }

    const nameChanged = blockName !== block.name
    let updatedSheets: Sheet[] = sheets
    if (nameChanged) {
      updatedSheets = sheets.map(sheet => {
        const oldNamePattern = new RegExp(`^${escapeRegExp(block.name)}\\s+`)
        if (oldNamePattern.test(sheet.name)) {
          return { ...sheet, name: sheet.name.replace(oldNamePattern, `${blockName} `) }
        }
        return sheet
      })
    }

    // Sync port entries with matching port blocks on the subsystem's Main
    // sheet: renamed entries rename the block (preserving its connections),
    // removed entries delete the block (and any wires touching it), and new
    // entries create a block below the visually lowest existing one.
    const originalInputs: string[] = block.parameters?.inputPorts || []
    const originalOutputs: string[] = block.parameters?.outputPorts || []
    const cleanedInputs = inputPorts.filter((p: string) => p.trim() !== '')
    const cleanedOutputs = outputPorts.filter((p: string) => p.trim() !== '')

    // Rename / add / remove diff. When |removed| == |added|, treat as a
    // set of renames paired positionally (encounter order) — that handles
    // the common in-place edit without needing stable port ids. When the
    // counts differ, fall back to pure remove+add semantics.
    const diffPortLists = (original: string[], next: string[]) => {
      const removed = original.filter(n => !next.includes(n))
      const added = next.filter(n => !original.includes(n))
      const renames: Array<{ from: string; to: string }> = []
      let deletes = removed
      let adds = added
      if (removed.length > 0 && removed.length === added.length) {
        for (let i = 0; i < removed.length; i++) {
          renames.push({ from: removed[i], to: added[i] })
        }
        deletes = []
        adds = []
      }
      return { renames, deletes, adds }
    }
    const inputDiff = diffPortLists(originalInputs, cleanedInputs)
    const outputDiff = diffPortLists(originalOutputs, cleanedOutputs)

    const hasAnyChange =
      inputDiff.renames.length + inputDiff.deletes.length + inputDiff.adds.length +
      outputDiff.renames.length + outputDiff.deletes.length + outputDiff.adds.length > 0

    // A subsystem must always own at least one sheet: the schema requires it,
    // and without one its output types cannot be determined. Recreate the Main
    // sheet if it has gone missing so this dialog repairs the model rather
    // than silently doing nothing.
    const mainSheetId = `${block.id}_main`
    if (updatedSheets.length === 0) {
      updatedSheets = [{
        id: mainSheetId,
        name: `${blockName} Main`,
        blocks: [],
        connections: [],
        extents: { width: 1000, height: 800 },
      }]
    }

    if (hasAnyChange || needsPortBlockRepair(updatedSheets, cleanedInputs, cleanedOutputs)) {
      const targetSheetIndex = (() => {
        const byId = updatedSheets.findIndex(s => s.id === mainSheetId)
        return byId >= 0 ? byId : 0
      })()

      {
        const targetSheet = updatedSheets[targetSheetIndex]
        let blocks: BlockData[] = targetSheet.blocks || []
        let connections = targetSheet.connections || []

        const applyRenames = (type: 'input_port' | 'output_port', renames: Array<{ from: string; to: string }>) => {
          if (renames.length === 0) return
          const mapping = new Map(renames.map(r => [r.from, r.to] as const))
          blocks = blocks.map(b => {
            if (b.type !== type) return b
            const to = mapping.get(b.name)
            if (!to) return b
            return {
              ...b,
              name: to,
              parameters: { ...(b.parameters || {}), portName: to },
            }
          })
        }

        const applyDeletes = (type: 'input_port' | 'output_port', names: string[]) => {
          if (names.length === 0) return
          const nameSet = new Set(names)
          const removedIds = new Set<string>(
            blocks.filter(b => b.type === type && nameSet.has(b.name)).map(b => b.id)
          )
          if (removedIds.size === 0) return
          blocks = blocks.filter(b => !removedIds.has(b.id))
          connections = connections.filter(
            (c: any) => !removedIds.has(c.sourceBlockId) && !removedIds.has(c.targetBlockId)
          )
        }

        const anchor = (type: 'input_port' | 'output_port', defaultX: number) => {
          let last: BlockData | null = null
          for (const b of blocks) {
            if (b.type !== type) continue
            if (!last || (b.position?.y ?? 0) > (last.position?.y ?? 0)) last = b
          }
          const x = last?.position?.x ?? defaultX
          const y = last ? (last.position.y + 100) : 150
          return { x, y }
        }

        const applyAdds = (
          type: 'input_port' | 'output_port',
          names: string[],
          defaultX: number,
        ) => {
          if (names.length === 0) return
          let cursor = anchor(type, defaultX)
          const factory = type === 'input_port' ? createInputPortBlock : createOutputPortBlock
          for (const portName of names) {
            blocks = [...blocks, factory(targetSheet.id, portName, cursor)]
            cursor = { x: cursor.x, y: cursor.y + 100 }
          }
        }

        // Order matters: rename first so subsequent adds don't collide with
        // stale names, then delete stale ones, then append new blocks.
        applyRenames('input_port', inputDiff.renames)
        applyRenames('output_port', outputDiff.renames)
        applyDeletes('input_port', inputDiff.deletes)
        applyDeletes('output_port', outputDiff.deletes)
        applyAdds('input_port', inputDiff.adds, 100)
        applyAdds('output_port', outputDiff.adds, 400)

        // Reconcile: every declared port needs a matching block, or the
        // subsystem's output types cannot be resolved. This repairs models
        // whose port lists drifted from their sheet contents.
        const present = (type: 'input_port' | 'output_port') =>
          new Set(blocks.filter(b => b.type === type)
            .map(b => b.parameters?.portName || b.name))
        applyAdds('input_port',
          cleanedInputs.filter((n: string) => !present('input_port').has(n)), 100)
        applyAdds('output_port',
          cleanedOutputs.filter((n: string) => !present('output_port').has(n)), 400)

        updatedSheets = updatedSheets.map((s, i) =>
          i === targetSheetIndex ? { ...s, blocks, connections } : s
        )
      }
    }

    // Merge into the existing parameters: a rebuilt object would drop the
    // parameters that this dialog does not show (the size of a resized block,
    // showName, flipped, sampleTimeSec)
    const blockParams = withPreviousParameters(block.parameters, {
      sheets: updatedSheets,
      inputPorts: cleanedInputs,
      outputPorts: cleanedOutputs,
      showEnableInput,
      showPortNames,
      codeGenStrategy: isForIterator && codeGenStrategy === 'flatten' ? 'segregated_atomic' : codeGenStrategy,
      parameters: (isForIterator || codeGenStrategy === 'segregated' || codeGenStrategy === 'segregated_atomic') ? parameters : [],
      isReference: false,
      subsystemFunction: subsystemFunction ?? undefined,
      ...(isForIterator
        ? {
            iterationLimit: Math.max(1, Math.trunc(Number(iterationLimit) || 1)),
            indexBase: indexBase === '0' ? 0 : 1,
            resetStates,
            accumulateOutputs,
          }
        : {}),
    })
    onUpdate(blockParams)

    // Keep reference instance parameter lists aligned with this definition's schema
    if (onSyncReferences) {
      onSyncReferences(block.id)
    }

    if (nameChanged && onRename) {
      onRename(blockName)
    }

    onClose()
  }

  const addInputPort = () => setInputPorts([...inputPorts, `Input${inputPorts.length + 1}`])
  const removeInputPort = (index: number) => {
    if (inputPorts.length > 1) setInputPorts(inputPorts.filter((_: string, i: number) => i !== index))
  }
  const updateInputPort = (index: number, value: string) => {
    const updated = [...inputPorts]
    updated[index] = value
    setInputPorts(updated)
  }

  const addOutputPort = () => setOutputPorts([...outputPorts, `Output${outputPorts.length + 1}`])
  const removeOutputPort = (index: number) => {
    if (outputPorts.length > 1) setOutputPorts(outputPorts.filter((_: string, i: number) => i !== index))
  }
  const updateOutputPort = (index: number, value: string) => {
    const updated = [...outputPorts]
    updated[index] = value
    setOutputPorts(updated)
  }

  const addSubsystemSheet = () => {
    const newSheet: Sheet = {
      id: `${block.id}_sheet_${Date.now()}`,
      name: `${blockName} Sheet ${sheets.length + 1}`,
      blocks: [],
      connections: [],
      extents: { width: 1000, height: 800 }
    }
    setSheets([...sheets, newSheet])
  }

  const startEditingSheet = (sheet: Sheet) => {
    setEditingSheetId(sheet.id)
    setEditingSheetName(sheet.name)
  }

  const saveSheetName = () => {
    if (editingSheetId && editingSheetName.trim()) {
      setSheets(sheets.map(sheet =>
        sheet.id === editingSheetId ? { ...sheet, name: editingSheetName.trim() } : sheet
      ))
    }
    setEditingSheetId(null)
    setEditingSheetName('')
  }

  const deleteSheet = (sheetId: string) => {
    const sheet = sheets.find(s => s.id === sheetId)
    if (!sheet || sheets.length <= 1) return
    const hasContent = sheet.blocks.length > 0 || sheet.connections.length > 0
    const confirmMessage = hasContent
      ? `Are you sure you want to delete "${sheet.name}"? This sheet contains ${sheet.blocks.length} blocks and ${sheet.connections.length} connections.`
      : `Are you sure you want to delete "${sheet.name}"?`
    if (window.confirm(confirmMessage)) {
      setSheets(sheets.filter(s => s.id !== sheetId))
    }
  }

  const navigateToSheet = (sheetId: string) => {
    handleSave()
    if (onSheetNavigate) onSheetNavigate(sheetId)
  }

  const resetParamForm = () => {
    setParamFormData({ name: '', dataType: 'double', defaultValue: '0' })
    setParamFormError(null)
    setAddingParam(false)
    setEditingParamIndex(null)
  }

  // Convert legacy JavaScript-style signalType to C-style dataType
  const convertLegacySignalType = (signalType: string | undefined, value: any): string => {
    if (!signalType) return 'double'
    // Handle legacy array types by inferring dimensions from value
    if (signalType.includes('[][]') && Array.isArray(value) && Array.isArray(value[0])) {
      const rows = value.length
      const cols = value[0].length
      const baseType = signalType.replace('[][]', '')
      return `${baseType}[${rows}][${cols}]`
    } else if (signalType.includes('[]') && Array.isArray(value)) {
      const size = value.length
      const baseType = signalType.replace('[]', '')
      return `${baseType}[${size}]`
    }
    return signalType
  }

  // Convert legacy JavaScript value to C99 initializer string
  const convertLegacyValue = (value: any, dataType: string): string => {
    if (typeof value === 'string') return value
    return toC99Initializer(value, dataType)
  }

  const startEditingParam = (index: number) => {
    const param = parameters[index]
    setEditingParamIndex(index)
    const dataType = param.dataType || convertLegacySignalType(param.signalType, param.value)
    const defaultValue = param.defaultValue || convertLegacyValue(param.value, dataType)
    setParamFormData({ name: param.name, dataType, defaultValue })
    setParamFormError(null)
  }

  const validateParamForm = (data: ParameterFormData, excludeIndex?: number): string | null => {
    if (!data.name.trim()) return 'Parameter name cannot be empty'
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(data.name)) return 'Invalid identifier format'
    const existingIndex = parameters.findIndex(p => p.name === data.name)
    if (existingIndex !== -1 && existingIndex !== excludeIndex) return `Parameter "${data.name}" already exists`

    // Validate dataType using C-language type syntax
    if (!isValidType(data.dataType)) {
      const typeError = getTypeValidationError(data.dataType)
      return typeError || `Invalid type: ${data.dataType}. Use: double, float, long, bool, or arrays like double[3]`
    }

    // Validate defaultValue is a valid C99 initializer for the dataType
    if (!isValidC99Initializer(data.defaultValue, data.dataType)) {
      const valueError = getC99InitializerError(data.defaultValue, data.dataType)
      return valueError || `Invalid value for type ${data.dataType}`
    }

    return null
  }

  const handleAddParam = () => {
    const error = validateParamForm(paramFormData)
    if (error) { setParamFormError(error); return }

    // Parse the C99 initializer to get the JavaScript value for storage
    const parseResult = parseC99Initializer(paramFormData.defaultValue, paramFormData.dataType)
    if (!parseResult.valid) {
      setParamFormError(parseResult.error || 'Invalid value')
      return
    }

    const newParam: ModelParameter = {
      name: paramFormData.name,
      signalType: paramFormData.dataType, // Keep signalType for backward compatibility
      dataType: paramFormData.dataType,
      value: parseResult.value!,
      defaultValue: paramFormData.defaultValue
    }
    setParameters([...parameters, newParam])
    resetParamForm()
  }

  const handleUpdateParam = () => {
    if (editingParamIndex === null) return
    const error = validateParamForm(paramFormData, editingParamIndex)
    if (error) { setParamFormError(error); return }

    // Parse the C99 initializer to get the JavaScript value for storage
    const parseResult = parseC99Initializer(paramFormData.defaultValue, paramFormData.dataType)
    if (!parseResult.valid) {
      setParamFormError(parseResult.error || 'Invalid value')
      return
    }

    const updatedParams = [...parameters]
    updatedParams[editingParamIndex] = {
      name: paramFormData.name,
      signalType: paramFormData.dataType, // Keep signalType for backward compatibility
      dataType: paramFormData.dataType,
      value: parseResult.value!,
      defaultValue: paramFormData.defaultValue
    }
    setParameters(updatedParams)
    resetParamForm()
  }

  const handleDeleteParam = (index: number) => {
    if (window.confirm(`Delete parameter "${parameters[index].name}"?`)) {
      setParameters(parameters.filter((_, i) => i !== index))
    }
  }

  return (
    <Modal
      opened={true}
      onClose={onClose}
      title={isForIterator ? `Configure For Iterator Subsystem: ${block.name}` : `Configure Subsystem: ${block.name}`}
      size="xl"
      centered
    >
      <Stack gap="md">
        <TextInput
          label="Subsystem Name"
          value={blockName}
          onChange={(e) => setBlockName(e.target.value)}
          placeholder="Enter subsystem name"
        />

        {isReference && (
          <Alert icon={<IconInfoCircle size={16} />} color="blue" title="Subsystem reference">
            <Text size="sm">
              This block shares the body of{' '}
              <Text span fw={600}>
                {definition?.name || block.parameters?.referencedSubsystemId || '(missing definition)'}
              </Text>
              . Ports and parameter <em>names/types</em> come from the definition; only instance
              values are editable here.
            </Text>
            {definition && onOpenDefinition && (
              <Button
                mt="xs"
                size="xs"
                variant="light"
                leftSection={<IconExternalLink size={14} />}
                onClick={() => onOpenDefinition(definition.id)}
              >
                Open definition
              </Button>
            )}
            {!definition && (
              <Text size="xs" c="red" mt="xs">
                Definition not found — retarget or delete this reference.
              </Text>
            )}
          </Alert>
        )}

        {/* Sheets Section — definitions only */}
        {!isReference && (
        <div>
          <Text size="sm" fw={500} mb="xs">Sheets</Text>
          {sheets.length > 0 && (
            <Table withTableBorder withColumnBorders mb="xs">
              <Table.Tbody>
                {sheets.map((sheet) => (
                  <Table.Tr key={sheet.id}>
                    <Table.Td>
                      {editingSheetId === sheet.id ? (
                        <TextInput
                          value={editingSheetName}
                          onChange={(e) => setEditingSheetName(e.target.value)}
                          onBlur={saveSheetName}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveSheetName()
                            if (e.key === 'Escape') { setEditingSheetId(null); setEditingSheetName('') }
                          }}
                          size="xs"
                          autoFocus
                        />
                      ) : (
                        <Text size="sm">{sheet.name}</Text>
                      )}
                    </Table.Td>
                    <Table.Td style={{ width: 100, textAlign: 'right' }}>
                      <Group gap={4} justify="flex-end">
                        <ActionIcon variant="subtle" size="sm" onClick={() => startEditingSheet(sheet)} title="Rename">
                          <IconPencil size={14} />
                        </ActionIcon>
                        <ActionIcon variant="subtle" size="sm" color="red" onClick={() => deleteSheet(sheet.id)} disabled={sheets.length <= 1} title="Delete">
                          <IconTrash size={14} />
                        </ActionIcon>
                        <ActionIcon variant="subtle" size="sm" color="blue" onClick={() => navigateToSheet(sheet.id)} title="Navigate">
                          <IconExternalLink size={14} />
                        </ActionIcon>
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
          <Button variant="light" size="xs" leftSection={<IconPlus size={14} />} onClick={addSubsystemSheet} fullWidth>
            Add Sheet
          </Button>
        </div>
        )}

        {/* Structure editors — definitions only (references mirror definition ports) */}
        {!isReference && (
          <>
            <div>
              <Text size="sm" fw={500} mb="xs">Input Ports</Text>
              <Stack gap="xs">
                {inputPorts.map((port: string, index: number) => (
                  <Group key={index} gap="xs">
                    <TextInput
                      value={port}
                      onChange={(e) => updateInputPort(index, e.target.value)}
                      placeholder={`Input ${index + 1}`}
                      size="xs"
                      style={{ flex: 1 }}
                    />
                    <ActionIcon variant="subtle" color="red" size="sm" onClick={() => removeInputPort(index)} disabled={inputPorts.length <= 1}>
                      <IconX size={14} />
                    </ActionIcon>
                  </Group>
                ))}
              </Stack>
              <Button variant="subtle" size="xs" leftSection={<IconPlus size={14} />} onClick={addInputPort} mt="xs">
                Add Input Port
              </Button>
            </div>

            <div>
              <Text size="sm" fw={500} mb="xs">Output Ports</Text>
              <Stack gap="xs">
                {outputPorts.map((port: string, index: number) => (
                  <Group key={index} gap="xs">
                    <TextInput
                      value={port}
                      onChange={(e) => updateOutputPort(index, e.target.value)}
                      placeholder={`Output ${index + 1}`}
                      size="xs"
                      style={{ flex: 1 }}
                    />
                    <ActionIcon variant="subtle" color="red" size="sm" onClick={() => removeOutputPort(index)} disabled={outputPorts.length <= 1}>
                      <IconX size={14} />
                    </ActionIcon>
                  </Group>
                ))}
              </Stack>
              <Button variant="subtle" size="xs" leftSection={<IconPlus size={14} />} onClick={addOutputPort} mt="xs">
                Add Output Port
              </Button>
            </div>

            <Divider />

            <Checkbox
              label="Show Enable Input"
              description="Adds a boolean input port that controls whether the subsystem is active"
              checked={showEnableInput}
              onChange={(e) => setShowEnableInput(e.currentTarget.checked)}
            />

            <Select
              label="Code Generation Strategy"
              value={codeGenStrategy}
              onChange={(val) => setCodeGenStrategy((val || (isForIterator ? 'segregated_atomic' : 'flatten')) as CodeGenStrategy)}
              data={(isForIterator
                ? CODE_GEN_STRATEGY_OPTIONS.filter(o => o.value !== 'flatten')
                : CODE_GEN_STRATEGY_OPTIONS
              ).map(o => ({ value: o.value, label: o.label }))}
              description={CODE_GEN_STRATEGY_OPTIONS.find(o => o.value === codeGenStrategy)?.description}
            />

            {isForIterator && (
              <>
                <Divider label="For Iterator Settings" labelPosition="left" />
                <Group grow>
                  <NumberInput
                    label="Iteration Limit"
                    value={iterationLimit}
                    onChange={(v) => setIterationLimit(typeof v === 'number' ? Math.max(1, Math.trunc(v)) : 1)}
                    min={1}
                    allowDecimal={false}
                    description="Number of passes per time step (>= 1)"
                  />
                  <Select
                    label="Index Base"
                    value={indexBase}
                    onChange={(v) => setIndexBase(v === '0' ? '0' : '1')}
                    data={[
                      { value: '1', label: '1-based (1 .. N)' },
                      { value: '0', label: '0-based (0 .. N-1)' },
                    ]}
                    description="Starting value of Iteration Index blocks"
                  />
                </Group>
                <Select
                  label="Reset States"
                  value={resetStates}
                  onChange={(v) => setResetStates(v === 'reset' ? 'reset' : 'held')}
                  data={[
                    { value: 'held', label: 'Held (keep states across passes)' },
                    { value: 'reset', label: 'Reset (reset states before each pass)' },
                  ]}
                />
                <Checkbox
                  label="Accumulate Outputs"
                  description="Sum the outputs across all passes instead of keeping only the last pass"
                  checked={accumulateOutputs}
                  onChange={(e) => setAccumulateOutputs(e.currentTarget.checked)}
                />
              </>
            )}
          </>
        )}

        <Checkbox
          label="Show Port Names"
          description="Displays the names of connected Input/Output Port blocks next to each port"
          checked={showPortNames}
          onChange={(e) => setShowPortNames(e.currentTarget.checked)}
        />

        <SubsystemFunctionSelect
          block={block}
          sheetBlocks={allBlocks}
          sheetWires={allWires}
          lookup={lookupDefinition}
          value={subsystemFunction}
          onChange={setSubsystemFunction}
        />

        {/* Subsystem Parameters */}
        {(isReference ||
          codeGenStrategy === 'segregated' ||
          codeGenStrategy === 'segregated_atomic') && (
          <>
            <Divider />
            <div>
              <Group justify="space-between" mb="xs" style={{ cursor: 'pointer' }} onClick={() => setShowParameters(!showParameters)}>
                <Text size="sm" fw={500}>
                  {isReference ? 'Instance Parameters' : 'Subsystem Parameters'}
                </Text>
                <IconChevronDown size={16} style={{ transform: showParameters ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
              </Group>
              <Text size="xs" c="dimmed" mb="xs">
                {isReference
                  ? 'Edit values for this instance. Names and types are fixed by the definition.'
                  : 'Parameters scoped to this subsystem. Types: double, float, long, bool, or arrays like double[3]. Values use C99 syntax.'}
              </Text>

              <Collapse in={showParameters}>
                <Stack gap="xs">
                  {(parameters.length > 0 || addingParam) && (
                    <Table withTableBorder withColumnBorders>
                      <Table.Thead>
                        <Table.Tr>
                          <Table.Th>Name</Table.Th>
                          <Table.Th>Type</Table.Th>
                          <Table.Th>Value</Table.Th>
                          <Table.Th style={{ width: 80 }}>Actions</Table.Th>
                        </Table.Tr>
                      </Table.Thead>
                      <Table.Tbody>
                        {parameters.map((param, index) => (
                          editingParamIndex === index ? (
                            <Table.Tr key={index}>
                              <Table.Td>
                                <TextInput
                                  size="xs"
                                  value={paramFormData.name}
                                  disabled={isReference}
                                  onChange={(e) => setParamFormData({ ...paramFormData, name: e.target.value })}
                                  error={paramFormError?.includes('name') || paramFormError?.includes('identifier') || paramFormError?.includes('exists')}
                                />
                              </Table.Td>
                              <Table.Td>
                                <TextInput
                                  size="xs"
                                  value={paramFormData.dataType}
                                  disabled={isReference}
                                  onChange={(e) => setParamFormData({ ...paramFormData, dataType: e.target.value })}
                                  placeholder="double"
                                  error={paramFormError?.includes('type') || paramFormError?.includes('Invalid type')}
                                />
                              </Table.Td>
                              <Table.Td><TextInput size="xs" value={paramFormData.defaultValue} onChange={(e) => setParamFormData({ ...paramFormData, defaultValue: e.target.value })} placeholder="0" error={paramFormError?.includes('value') || paramFormError?.includes('initializer') || paramFormError?.includes('Expected')} /></Table.Td>
                              <Table.Td>
                                <Group gap={4}>
                                  <ActionIcon variant="subtle" color="green" size="sm" onClick={handleUpdateParam}><IconCheck size={14} /></ActionIcon>
                                  <ActionIcon variant="subtle" size="sm" onClick={resetParamForm}><IconX size={14} /></ActionIcon>
                                </Group>
                              </Table.Td>
                            </Table.Tr>
                          ) : (
                            <Table.Tr key={index}>
                              <Table.Td><Text size="xs" ff="monospace">{param.name}</Text></Table.Td>
                              <Table.Td><Text size="xs">{param.dataType || param.signalType}</Text></Table.Td>
                              <Table.Td><Text size="xs" ff="monospace">{param.defaultValue || toC99Initializer(param.value, param.dataType || param.signalType || 'double')}</Text></Table.Td>
                              <Table.Td>
                                <Group gap={4}>
                                  <ActionIcon variant="subtle" size="sm" onClick={() => startEditingParam(index)}><IconPencil size={14} /></ActionIcon>
                                  {!isReference && (
                                    <ActionIcon variant="subtle" color="red" size="sm" onClick={() => handleDeleteParam(index)}><IconTrash size={14} /></ActionIcon>
                                  )}
                                </Group>
                              </Table.Td>
                            </Table.Tr>
                          )
                        ))}
                        {addingParam && !isReference && (
                          <Table.Tr>
                            <Table.Td><TextInput size="xs" value={paramFormData.name} onChange={(e) => setParamFormData({ ...paramFormData, name: e.target.value })} placeholder="MY_PARAM" autoFocus error={paramFormError?.includes('name') || paramFormError?.includes('identifier') || paramFormError?.includes('exists')} /></Table.Td>
                            <Table.Td><TextInput size="xs" value={paramFormData.dataType} onChange={(e) => setParamFormData({ ...paramFormData, dataType: e.target.value })} placeholder="double" error={paramFormError?.includes('type') || paramFormError?.includes('Invalid type')} /></Table.Td>
                            <Table.Td><TextInput size="xs" value={paramFormData.defaultValue} onChange={(e) => setParamFormData({ ...paramFormData, defaultValue: e.target.value })} placeholder="0" error={paramFormError?.includes('value') || paramFormError?.includes('initializer') || paramFormError?.includes('Expected')} /></Table.Td>
                            <Table.Td>
                              <Group gap={4}>
                                <ActionIcon variant="subtle" color="green" size="sm" onClick={handleAddParam}><IconCheck size={14} /></ActionIcon>
                                <ActionIcon variant="subtle" size="sm" onClick={resetParamForm}><IconX size={14} /></ActionIcon>
                              </Group>
                            </Table.Td>
                          </Table.Tr>
                        )}
                      </Table.Tbody>
                    </Table>
                  )}

                  {paramFormError && <Text size="sm" c="red">{paramFormError}</Text>}

                  {!isReference && !addingParam && editingParamIndex === null && (
                    <Button variant="light" size="xs" leftSection={<IconPlus size={14} />} onClick={() => setAddingParam(true)} fullWidth>
                      Add Parameter
                    </Button>
                  )}

                  {parameters.length === 0 && !addingParam && (
                    <Text size="sm" c="dimmed" ta="center">
                      {isReference ? 'No instance parameters (definition has none).' : 'No parameters defined.'}
                    </Text>
                  )}
                </Stack>
              </Collapse>
            </div>
          </>
        )}

        <Alert variant="light" color="gray" icon={<IconInfoCircle />} title="Subsystem Block">
          Contains a nested diagram with its own blocks and connections.
          Input/output ports define the interface between the subsystem and its parent model.
        </Alert>

        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleSave}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  )
}

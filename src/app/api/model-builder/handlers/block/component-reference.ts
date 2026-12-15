// handlers/block/component-reference.ts
// Model Builder API actions for Component Subsystem Libraries:
//   - listLibraries
//   - getComponent
//   - addComponentReference
//   - upgradeComponentReference
//   - swapComponentReference
//   - hydrateComponents

import { NextResponse } from 'next/server'
import { HandlerContext } from '@/lib/api-support/types'
import { successResponse, errorResponse, ErrorResponses } from '@/lib/api-support/responses'
import { findSheetRecursively } from '@/lib/api-support/sheet-search'
import { createBlock } from '@/lib/blockFactory'
import { loadModelData, persistModelData } from '@/lib/api-support/auth'
import {
  createComponentLoader,
  GitLibraryService,
  LibraryServiceError
} from '@/lib/server/libraries/GitLibraryService'
import {
  externalRefOf,
  hydrateModelComponents
} from '@/lib/externalReferences'
import { makeSnapshotKey, toEmbeddedSnapshot } from '@/lib/libraries/types'
import { remapReferencePorts } from '@/lib/modelReferences'
import { syncReferenceParameterSchema } from '@/lib/subsystemReference'

function libErr(err: unknown): NextResponse {
  if (err instanceof LibraryServiceError) {
    return errorResponse(err.message, err.code, err.status)
  }
  return errorResponse(err instanceof Error ? err.message : String(err), 'LIBRARY_ERROR', 500)
}

export async function handleListLibraries(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, searchParams } = ctx
  const includeHidden = searchParams?.get('includeHidden') === 'true'
  const svc = new GitLibraryService(storage)
  const libs = storage.libraries
    .list()
    .filter(l => includeHidden || l.visible === 1)
    .map(l => {
      let components: ReturnType<GitLibraryService['listComponents']> = []
      try {
        components = svc.listComponents(l.id)
      } catch {
        components = []
      }
      return {
        id: l.id,
        name: l.name,
        description: l.description,
        sourceKind: l.source_kind,
        repoUrl: l.repo_url,
        visible: l.visible === 1,
        liveOverride: l.live_override === 1,
        defaultRef: l.default_ref,
        headCommit: l.head_commit,
        components,
      }
    })
  return successResponse({ libraries: libs })
}

export async function handleGetComponent(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, searchParams, body } = ctx
  const libraryId = searchParams?.get('libraryId') || body?.libraryId
  const componentId = searchParams?.get('componentId') || body?.componentId
  const ref = searchParams?.get('ref') || body?.ref || undefined
  if (!libraryId) return ErrorResponses.missingParameter('libraryId')
  if (!componentId) return ErrorResponses.missingParameter('componentId')
  try {
    const resolved = new GitLibraryService(storage).resolveComponent(libraryId, componentId, ref)
    return successResponse({ component: resolved })
  } catch (err) {
    return libErr(err)
  }
}

export async function handleAddComponentReference(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, body } = ctx
  const { modelId, sheetId, libraryId, componentId, ref, name, position, parameters } = body || {}
  if (!modelId) return ErrorResponses.missingParameter('modelId')
  if (!sheetId) return ErrorResponses.missingParameter('sheetId')
  if (!libraryId) return ErrorResponses.missingParameter('libraryId')
  if (!componentId) return ErrorResponses.missingParameter('componentId')

  const authResult = loadModelData(storage, modelId)
  if (!authResult.authorized) return authResult.errorResponse!
  const versionData = authResult.versionData!
  const modelData = versionData.data
  const sheetResult = findSheetRecursively(modelData.sheets || [], sheetId)
  if (!sheetResult) return ErrorResponses.sheetNotFound(sheetId)
  const sheet = sheetResult.sheet

  let resolved
  try {
    resolved = new GitLibraryService(storage).resolveComponent(
      String(libraryId),
      String(componentId),
      ref ? String(ref) : undefined
    )
  } catch (err) {
    return libErr(err)
  }

  const taken = new Set((sheet.blocks || []).map((b: any) => b.name))
  let blockName =
    typeof name === 'string' && name.trim()
      ? name.trim()
      : resolved.document.name.replace(/[^A-Za-z0-9_]/g, '_')
  if (taken.has(blockName)) {
    if (name) {
      return errorResponse(`A block named "${blockName}" already exists on this sheet`, 'DUPLICATE_NAME', 409)
    }
    const base = blockName
    for (let i = 2; taken.has(blockName); i++) blockName = `${base}${i}`
  }

  const snap = toEmbeddedSnapshot(resolved)
  const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)

  const blockType = snap.blockType || 'subsystem'
  const block = createBlock(blockType, { name: blockName, position: position || { x: 120, y: 120 } })
  const syntheticDef = {
    id: '__comp_def__',
    type: blockType,
    name: snap.name,
    position: { x: 0, y: 0 },
    parameters: { parameters: snap.parameters || [] },
  }
  const instanceParams = syncReferenceParameterSchema(syntheticDef as any, {
    ...block,
    parameters: { parameters: Array.isArray(parameters) ? parameters : [] },
  })

  const inputNames = snap.inputPortSpecs.map(p => p.name)
  const outputNames = snap.outputPortSpecs.map(p => p.name)

  block.parameters = {
    ...block.parameters,
    externalRef: {
      kind: 'library',
      libraryId: resolved.libraryId,
      componentId: resolved.componentId,
      ref: resolved.tag || resolved.ref,
      commit: resolved.commit,
      contentHash: resolved.contentHash,
      snapshotKey,
      ...(resolved.dirty ? { dirty: true } : {}),
    },
    codeGenStrategy: 'segregated_atomic',
    sheets: [],
    inputPorts: inputNames,
    outputPorts: outputNames,
    inputPortSpecs: snap.inputPortSpecs,
    outputPortSpecs: snap.outputPortSpecs,
    showEnableInput: !!snap.showEnableInput,
    parameters: instanceParams,
  }
  ;(block as any).inputs = inputNames
  ;(block as any).outputs = outputNames

  sheet.blocks.push(block)
  modelData.version = '2.3'
  modelData.componentSnapshots = {
    ...(modelData.componentSnapshots || {}),
    [snapshotKey]: snap,
  }
  const libs = Array.isArray(modelData.libraries) ? modelData.libraries : []
  if (!libs.some((l: any) => l.id === resolved.libraryId)) {
    const rec = storage.libraries.get(resolved.libraryId)
    libs.push({
      id: resolved.libraryId,
      ...(rec?.repo_url ? { repoUrl: rec.repo_url } : {}),
      ...(rec?.description ? { description: rec.description } : {}),
    })
    modelData.libraries = libs
  }

  const saved = persistModelData(ctx, modelId, modelData, versionData.hash)
  if (!saved.ok) return saved.errorResponse
  return successResponse(
    {
      modelId,
      sheetId,
      newVersion: saved.version,
      hash: saved.hash,
      block,
      snapshotKey,
      ports: { inputs: inputNames, outputs: outputNames },
    },
    201
  )
}

function findBlockAndSheet(sheets: any[], blockId: string): { sheet: any; block: any } | null {
  for (const sh of sheets || []) {
    for (const b of sh.blocks || []) {
      if (b.id === blockId) return { sheet: sh, block: b }
      if (Array.isArray(b.parameters?.sheets)) {
        const nested = findBlockAndSheet(b.parameters.sheets, blockId)
        if (nested) return nested
      }
    }
  }
  return null
}

export async function handleUpgradeComponentReference(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, body } = ctx
  const { modelId, blockId, ref, upgradeAll, dropMissingWires } = body || {}
  if (!modelId) return ErrorResponses.missingParameter('modelId')
  if (!blockId) return ErrorResponses.missingParameter('blockId')

  const authResult = loadModelData(storage, modelId)
  if (!authResult.authorized) return authResult.errorResponse!
  const versionData = authResult.versionData!
  const modelData = versionData.data
  const found = findBlockAndSheet(modelData.sheets || [], blockId)
  if (!found) return ErrorResponses.blockNotFound(blockId)

  const currentRef = externalRefOf(found.block)
  if (!currentRef || currentRef.kind !== 'library') {
    return errorResponse(`Block "${blockId}" is not a library component reference`, 'INVALID_REFERENCE', 400)
  }

  let resolved
  try {
    resolved = new GitLibraryService(storage).resolveComponent(
      currentRef.libraryId,
      currentRef.componentId,
      ref ? String(ref) : 'HEAD'
    )
  } catch (err) {
    return libErr(err)
  }

  const snap = toEmbeddedSnapshot(resolved)
  const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)
  const newInputs = snap.inputPortSpecs.map(p => p.name)
  const newOutputs = snap.outputPortSpecs.map(p => p.name)
  const syntheticDef = {
    id: '__comp_def__',
    type: snap.blockType || 'subsystem',
    name: snap.name,
    position: { x: 0, y: 0 },
    parameters: { parameters: snap.parameters || [] },
  }

  const upgradedIds: string[] = []
  const applyToSheet = (sheets: any[]) => {
    for (const sh of sheets || []) {
      for (const b of sh.blocks || []) {
        const bRef = externalRefOf(b)
        const matches =
          b.id === blockId ||
          (!!upgradeAll &&
            bRef?.kind === 'library' &&
            bRef.libraryId === currentRef.libraryId &&
            bRef.componentId === currentRef.componentId)
        if (matches) {
          const remap = remapReferencePorts(sh.connections || [], b, {
            inputs: newInputs,
            outputs: newOutputs,
          })
          if (remap.missing.length > 0 && !dropMissingWires) {
            throw new LibraryServiceError(
              `Upgrade would break ${remap.missing.length} wire(s) on "${b.name}" (${remap.missing.map(m => m.port).join(', ')}). Pass dropMissingWires: true to remove them.`,
              'PORT_REMOVED',
              409
            )
          }
          sh.connections = dropMissingWires
            ? remap.connections.filter((c: any) => {
                if (c.targetBlockId === b.id && c.targetPortIndex >= newInputs.length) return false
                if (c.sourceBlockId === b.id && c.sourcePortIndex >= newOutputs.length) return false
                return true
              })
            : remap.connections

          b.parameters = {
            ...b.parameters,
            externalRef: {
              kind: 'library',
              libraryId: resolved.libraryId,
              componentId: resolved.componentId,
              ref: resolved.tag || resolved.ref,
              commit: resolved.commit,
              contentHash: resolved.contentHash,
              snapshotKey,
              ...(resolved.dirty ? { dirty: true } : {}),
            },
            inputPorts: newInputs,
            outputPorts: newOutputs,
            inputPortSpecs: snap.inputPortSpecs,
            outputPortSpecs: snap.outputPortSpecs,
            showEnableInput: !!snap.showEnableInput,
            parameters: syncReferenceParameterSchema(syntheticDef as any, b),
            sheets: [],
          }
          b.inputs = newInputs
          b.outputs = newOutputs
          upgradedIds.push(b.id)
        }
        if (Array.isArray(b.parameters?.sheets)) applyToSheet(b.parameters.sheets)
      }
    }
  }

  try {
    applyToSheet(modelData.sheets || [])
  } catch (err) {
    return libErr(err)
  }

  modelData.componentSnapshots = {
    ...(modelData.componentSnapshots || {}),
    [snapshotKey]: snap,
  }
  const saved = persistModelData(ctx, modelId, modelData, versionData.hash)
  if (!saved.ok) return saved.errorResponse
  return successResponse({
    modelId,
    upgradedBlockIds: upgradedIds,
    snapshotKey,
    commit: resolved.commit,
    ref: resolved.tag || resolved.ref,
    newVersion: saved.version,
    hash: saved.hash,
  })
}

export async function handleSwapComponentReference(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, body } = ctx
  const { modelId, blockId, libraryId, componentId, ref, dropMissingWires } = body || {}
  if (!modelId) return ErrorResponses.missingParameter('modelId')
  if (!blockId) return ErrorResponses.missingParameter('blockId')
  if (!libraryId) return ErrorResponses.missingParameter('libraryId')
  if (!componentId) return ErrorResponses.missingParameter('componentId')

  const authResult = loadModelData(storage, modelId)
  if (!authResult.authorized) return authResult.errorResponse!
  const versionData = authResult.versionData!
  const modelData = versionData.data
  const found = findBlockAndSheet(modelData.sheets || [], blockId)
  if (!found) return ErrorResponses.blockNotFound(blockId)

  let resolved
  try {
    resolved = new GitLibraryService(storage).resolveComponent(
      String(libraryId),
      String(componentId),
      ref ? String(ref) : undefined
    )
  } catch (err) {
    return libErr(err)
  }

  const snap = toEmbeddedSnapshot(resolved)
  const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)
  const newInputs = snap.inputPortSpecs.map(p => p.name)
  const newOutputs = snap.outputPortSpecs.map(p => p.name)

  const remap = remapReferencePorts(found.sheet.connections || [], found.block, {
    inputs: newInputs,
    outputs: newOutputs,
  })
  if (remap.missing.length > 0 && !dropMissingWires) {
    return errorResponse(
      `Swap target "${libraryId}/${componentId}" is missing connected port(s): ${remap.missing.map(m => m.port).join(', ')}. Pass dropMissingWires: true to drop those wires.`,
      'INCOMPATIBLE_PORTS',
      409
    )
  }
  found.sheet.connections = remap.connections

  const syntheticDef = {
    id: '__comp_def__',
    type: snap.blockType || 'subsystem',
    name: snap.name,
    position: { x: 0, y: 0 },
    parameters: { parameters: snap.parameters || [] },
  }

  found.block.type = snap.blockType || found.block.type
  found.block.parameters = {
    ...found.block.parameters,
    externalRef: {
      kind: 'library',
      libraryId: resolved.libraryId,
      componentId: resolved.componentId,
      ref: resolved.tag || resolved.ref,
      commit: resolved.commit,
      contentHash: resolved.contentHash,
      snapshotKey,
      ...(resolved.dirty ? { dirty: true } : {}),
    },
    codeGenStrategy: 'segregated_atomic',
    inputPorts: newInputs,
    outputPorts: newOutputs,
    inputPortSpecs: snap.inputPortSpecs,
    outputPortSpecs: snap.outputPortSpecs,
    showEnableInput: !!snap.showEnableInput,
    parameters: syncReferenceParameterSchema(syntheticDef as any, found.block),
    sheets: [],
  }
  found.block.inputs = newInputs
  found.block.outputs = newOutputs

  modelData.version = '2.3'
  modelData.componentSnapshots = {
    ...(modelData.componentSnapshots || {}),
    [snapshotKey]: snap,
  }
  const saved = persistModelData(ctx, modelId, modelData, versionData.hash)
  if (!saved.ok) return saved.errorResponse
  return successResponse({
    modelId,
    blockId,
    snapshotKey,
    ports: { inputs: newInputs, outputs: newOutputs },
    newVersion: saved.version,
    hash: saved.hash,
  })
}

export async function handleHydrateComponents(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, body } = ctx
  const { modelId, refreshSnapshots } = body || {}
  if (!modelId) return ErrorResponses.missingParameter('modelId')

  const authResult = loadModelData(storage, modelId)
  if (!authResult.authorized) return authResult.errorResponse!
  const versionData = authResult.versionData!

  try {
    const loader = createComponentLoader({ storage })
    const hydrated = hydrateModelComponents(versionData.data as any, loader, {
      refreshSnapshots: !!refreshSnapshots,
      liveOverrideLibraries: storage.libraries.liveOverrideLibraryIds(),
    })
    const saved = persistModelData(ctx, modelId, hydrated.data as any, versionData.hash)
    if (!saved.ok) return saved.errorResponse
    return successResponse({
      modelId,
      hydratedCount: hydrated.hydratedCount,
      snapshotCount: Object.keys(hydrated.data.componentSnapshots || {}).length,
      newVersion: saved.version,
      hash: saved.hash,
    })
  } catch (err) {
    return libErr(err)
  }
}

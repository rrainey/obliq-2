import { create } from 'zustand'
import { repairWiresAfterBlockChange } from '@/lib/layout/waypointRepair'
import { subscribeWithSelector } from 'zustand/middleware'
import { BlockData } from '@/components/BlockNode'
import { WireData } from '@/components/Wire'
import { SimulationResults } from '@/lib/simulationTypes'
import { WasmSimulationEngine } from './simulation/WasmSimulationEngine'
import { Model, ModelVersion } from '@/lib/types'
import { modelApi, ModelApiError } from '@/lib/modelApi'
import { SignalValue, ModelParameter, type ExternalRef, type EmbeddedComponentSnapshot, type ModelLibraryRequirement } from '@/lib/modelSchema'
import { isLibraryComponentRef, externalRefOf } from '@/lib/externalReferences'
import { makeSnapshotKey } from '@/lib/libraries/types'
import {
  ClipboardData,
  PasteOptions,
  PasteResult,
  DependencyCheckResult,
  CLIPBOARD_STORAGE_KEY,
  serializeClipboard,
  deserializeClipboard,
} from '@/types/clipboard'
import {
  collectIdsFromSheets,
  collectNamesFromBlocks,
  remapClipboardSelection,
} from '@/lib/clipboardRemap'
import {
  collectAllBlocksFromSheets,
  createReferenceParametersFromDefinition,
  getSubsystemDeleteBlockReason,
  isSubsystemLike,
  syncAllReferencesToDefinition,
  syncReferencePortsModelWide,
  isSubsystemReference,
} from '@/lib/subsystemReference'
import { generateBlockId } from '@/lib/blockFactory'
import type { TestRunResults } from '@/lib/simulation/assertResults'
import { isModelReference, modelInterface, modelRefOf, remapReferencePorts } from '@/lib/modelReferences'
import {
  ReferencedModelEntry,
  collectModelRefs,
  modelRefKey,
  publishReferencedModels,
  publishComponentSnapshots
} from '@/lib/referencedModels'
import { DEFAULT_GLOBAL_SETTINGS, normalizeGlobalSettings, type SimulationGlobalSettings } from '@/lib/globalSettings'

export interface Sheet {
  id: string
  name: string
  blocks: BlockData[]
  connections: WireData[]
  extents: {
    width: number
    height: number
  }
}

export {
  DEFAULT_GLOBAL_SETTINGS,
  normalizeGlobalSettings,
  type SimulationGlobalSettings
} from '@/lib/globalSettings'

export interface ModelState {
  // Model data
  model: Model | null
  currentVersion: number
  isOlderVersion: boolean
  sheets: Sheet[]
  activeSheetId: string
  parameters: ModelParameter[]  // Feature 1: Model parameters
  dataStores: any[]
  libraries: ModelLibraryRequirement[]
  componentSnapshots: Record<string, EmbeddedComponentSnapshot>
  /** Simulation settings (part of the model; changing them makes it dirty). */
  globalSettings: SimulationGlobalSettings

  // Current sheet content
  blocks: BlockData[]
  wires: WireData[]

  // UI state
  selectedBlockId: string | null  // Legacy: kept for backward compatibility
  selectedBlockIds: string[]      // Feature 4: Multiple block selection
  selectedWireId: string | null
  selectedWireIds: string[]       // Feature 4: Connections between selected blocks
  configBlock: BlockData | null
  resizingBlockId: string | null  // Block currently in interactive resize mode
  // Focus request: consumed by CanvasReactFlow to pan/center on a block or wire.
  // Bumping `nonce` re-fires the request even for the same target.
  focusRequest: {
    blockId?: string
    wireId?: string
    sheetId?: string
    nonce: number
  } | null

  // Feature 5: Clipboard state
  clipboardData: ClipboardData | null
  
  // Simulation state
  globalSimulationResults: Map<string, SimulationResults> | null
  /**
   * Assert results of the last run. `stale` turns true once the model's
   * behaviour changes (moving blocks does not count).
   */
  testResults: (TestRunResults & { behaviourHash: string; stale: boolean }) | null
  /** Models that model references point at, by modelRefKey (not saved) */
  referencedModels: Record<string, ReferencedModelEntry>
  currentSheetSimulationResults: SimulationResults | null 
  simulationResults: SimulationResults | null
  isSimulating: boolean
  simulationEngine: WasmSimulationEngine | null
  outputPortValues: Map<string, SignalValue> | null
  
  // Loading states
  modelLoading: boolean
  saving: boolean
  error: string | null

  // File state: sha256 of the model file as last loaded/saved (null when viewing an older version).
  // Sent as baseHash on save so the server can detect edits made on disk in the meantime.
  fileHash: string | null
  // True when the last save was rejected because the model file changed on disk.
  saveConflict: boolean
  
  // Auto-save state
  autoSaveEnabled: boolean
  lastAutoSave: string | null
  /** Edits were autosaved but not yet saved to the model file (isDirty is reset by autosave). */
  hasAutosavedEdits: boolean

  // Dirty state tracking
  isDirty: boolean
  lastSavedHash: string | null  // Store a hash of the last saved state for comparison
}

export interface ModelActions {
  // Model actions
  setModel: (model: Model | null) => void
  setCurrentVersion: (version: number) => void
  setIsOlderVersion: (isOlder: boolean) => void
  setError: (error: string | null) => void
  setModelLoading: (loading: boolean) => void
  setFileHash: (hash: string | null) => void
  saveModel: (globalSettings?: { simulationTimeStep: number; simulationDuration: number; integrationAlgorithm?: 'euler' | 'rk4'; debugMath?: boolean }) => Promise<boolean>
  saveAsNewModel: (newName: string, globalSettings?: { simulationTimeStep: number; simulationDuration: number; integrationAlgorithm?: 'euler' | 'rk4'; debugMath?: boolean }) => Promise<string | null>
  saveAutoSave: () => Promise<boolean>
  /** Update simulation settings; marks the model dirty only if a value changed. */
  setGlobalSettings: (updates: Partial<SimulationGlobalSettings>) => void
  deleteAutoSave: () => Promise<void>
  enableAutoSave: () => void
  disableAutoSave: () => void
  
  // Sheet actions
  setSheets: (sheets: Sheet[]) => void
  setActiveSheetId: (sheetId: string) => void
  addSheet: (sheet: Sheet) => void
  updateSheet: (sheetId: string, updates: Partial<Sheet>) => void
  deleteSheet: (sheetId: string) => void
  renameSheet: (sheetId: string, newName: string) => void
  getParentSheetId: (sheetId: string) => string | null
  
  // Block and wire actions
  setBlocks: (blocks: BlockData[]) => void
  setWires: (wires: WireData[]) => void
  addBlock: (block: BlockData) => void
  updateBlock: (blockId: string, updates: Partial<BlockData>) => void
  updateBlocks: (updates: Array<{ id: string; updates: Partial<BlockData> }>) => void  // Feature 4: Batch update
  /** Returns success:false when deleting a definition that still has references. */
  deleteBlock: (blockId: string) => { success: boolean; error?: string }
  /** After definition parameter schema changes, sync all reference instance lists. */
  syncSubsystemReferences: (definitionId: string) => void
  addWire: (wire: WireData) => void
  deleteWire: (wireId: string) => void
  updateWireRouting: (wireId: string, routing: WireData['routing']) => void
  /**
   * After a block move or resize: repair or clear the waypoints of the wires
   * of the blocks that changed since `blocksBefore` (waypointRepair.ts).
   */
  repairWireRoutingAfterBlockChange: (blocksBefore: BlockData[]) => void
  /**
   * Flip (mirror) or unflip blocks: set `parameters.flipped`. A flipped block
   * has its inputs on the right and its outputs on the left. The waypoints
   * and turn offsets of the affected wires are repaired or removed
   * (waypointRepair.ts).
   */
  setBlocksFlipped: (blockIds: string[], flipped: boolean) => void
  // Feature 7: Block rename
  renameBlock: (blockId: string, newName: string) => { success: boolean; error?: string }
  validateBlockName: (name: string, excludeBlockId?: string) => { valid: boolean; error?: string }
  
  // Selection actions
  setSelectedBlockId: (blockId: string | null) => void
  setSelectedWireId: (wireId: string | null) => void
  setConfigBlock: (block: BlockData | null) => void
  setResizingBlockId: (blockId: string | null) => void
  requestFocus: (target: { blockId?: string; wireId?: string; sheetId?: string }) => void

  // Feature 4: Multi-selection actions
  setSelectedBlocks: (blockIds: string[]) => void
  addToSelection: (blockIds: string[]) => void
  removeFromSelection: (blockIds: string[]) => void
  clearSelection: () => void
  toggleBlockSelection: (blockId: string) => void
  getSelectedBlocks: () => BlockData[]
  getSelectedWires: () => WireData[]
  getConnectionsBetweenBlocks: (blockIds: string[]) => WireData[]

  // Feature 5: Clipboard actions
  copySelection: () => ClipboardData | null
  cutSelection: () => ClipboardData | null
  pasteFromClipboard: (options?: PasteOptions) => PasteResult
  checkClipboardDependencies: (clipboardData?: ClipboardData) => DependencyCheckResult
  getClipboardData: () => ClipboardData | null
  importMissingDependencies: (clipboardData: ClipboardData) => void

  // Parameter actions (Feature 1)
  addParameter: (param: ModelParameter) => void
  updateParameter: (name: string, updates: Partial<ModelParameter>) => void
  deleteParameter: (name: string) => void
  getParameter: (name: string) => ModelParameter | undefined
  validateParameterName: (name: string, excludeName?: string) => { valid: boolean; error?: string }

  // Simulation actions
  setSimulationResults: (results: SimulationResults | null) => void
  setIsSimulating: (simulating: boolean) => void
  setOutputPortValues: (values: Map<string, SignalValue > | null | undefined) => void
  setGlobalSimulationResults: (results: Map<string, SimulationResults>) => void
  setTestResults: (results: TestRunResults | null) => void
  /**
   * Load the models this model references (and those they reference), then
   * update reference blocks whose model's ports changed. `refresh` reloads
   * the given model ids even if already loaded.
   */
  loadReferencedModels: (refresh?: string[]) => Promise<void>
  /**
   * Update model reference blocks to their models' current ports. Wires to
   * removed ports are dropped only for the block id given.
   */
  applyReferencedInterfaces: (dropMissingWiresFor?: string) => { removedWires: number }
  /** Marks the test results stale if the model's behaviour changed since the run */
  checkTestResultsStale: () => void
  clearGlobalSimulationResults: () => void

  // Component library actions
  upsertComponentSnapshot: (key: string, snapshot: EmbeddedComponentSnapshot) => void
  addLibraryRequirement: (req: ModelLibraryRequirement) => void
  detachLibraryComponent: (blockId: string) => { success: boolean; error?: string }
  upgradeComponentInstances: (opts: {
    blockId?: string
    libraryId: string
    componentId: string
    snapshot: EmbeddedComponentSnapshot
    externalRef: ExternalRef
    applyToAll?: boolean
    dropMissingWires?: boolean
  }) => { updatedCount: number; removedWires: number }
  swapComponentInstance: (opts: {
    blockId: string
    snapshot: EmbeddedComponentSnapshot
    externalRef: ExternalRef
    dropMissingWires?: boolean
  }) => { updated: boolean; removedWires: number }
  
  // Composite actions
  switchToSheet: (sheetId: string) => void
  updateCurrentSheet: (updates: Partial<Sheet>) => void
  initializeFromModel: (model: Model, versionData: ModelVersion) => void
  saveCurrentSheetData: () => void
  updateSubsystemSheets: (subsystemId: string, sheets: Sheet[]) => void

  // Dirty state actions
  setIsDirty: (dirty: boolean) => void
  markAsClean: () => void
  checkIfDirty: () => boolean
  
}

export type ModelStore = ModelState & ModelActions

/**
 * Synchronize a subsystem block's inputPorts and outputPorts arrays
 * based on the input_port and output_port blocks within its sheets.
 */
function syncSubsystemPortsFromSheets(subsystemBlock: BlockData): void {
  if (!isSubsystemLike(subsystemBlock) || !subsystemBlock.parameters?.sheets) {
    return
  }
  // A reference has no sheets of its own; its ports come from its definition
  if (isSubsystemReference(subsystemBlock) || isModelReference(subsystemBlock) || isLibraryComponentRef(subsystemBlock)) {
    return
  }

  const inputPorts: string[] = []
  const outputPorts: string[] = []

  // Scan all sheets within the subsystem for input_port and output_port blocks
  for (const sheet of subsystemBlock.parameters.sheets) {
    if (!sheet.blocks) continue

    for (const block of sheet.blocks) {
      if (block.type === 'input_port') {
        // Use portName from parameters if available, otherwise use block name
        const portName = block.parameters?.portName || block.name
        if (portName && !inputPorts.includes(portName)) {
          inputPorts.push(portName)
        }
      } else if (block.type === 'output_port') {
        // Use portName from parameters if available, otherwise use block name
        const portName = block.parameters?.portName || block.name
        if (portName && !outputPorts.includes(portName)) {
          outputPorts.push(portName)
        }
      }
    }
  }

  // Update the subsystem's port arrays in parameters
  subsystemBlock.parameters.inputPorts = inputPorts
  subsystemBlock.parameters.outputPorts = outputPorts

  // CRITICAL: Also update the block's inputs/outputs arrays
  // These are what the connection validation checks when wiring to/from a subsystem
  subsystemBlock.inputs = inputPorts
  subsystemBlock.outputs = outputPorts
}

/**
 * Find the parent subsystem block that contains a given sheet ID.
 * Returns the subsystem block if found, null if the sheet is a top-level sheet.
 */
function findParentSubsystemForSheet(
  sheets: Sheet[],
  sheetId: string
): BlockData | null {
  for (const sheet of sheets) {
    if (!sheet.blocks) continue

    for (const block of sheet.blocks) {
      if (isSubsystemLike(block) && block.parameters?.sheets) {
        // Check if the target sheet is directly in this subsystem
        const foundSheet = block.parameters.sheets.find((s: Sheet) => s.id === sheetId)
        if (foundSheet) {
          return block
        }

        // Recursively search in nested subsystems
        const nestedResult = findParentSubsystemForSheet(block.parameters.sheets, sheetId)
        if (nestedResult) {
          return nestedResult
        }
      }
    }
  }

  return null
}

export const useModelStore = create<ModelStore>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    model: null,
    currentVersion: 1,
    isOlderVersion: false,
    sheets: [],
    activeSheetId: 'main',
    parameters: [],  // Feature 1: Model parameters
    dataStores: [],
    libraries: [],
    componentSnapshots: {},
    globalSettings: DEFAULT_GLOBAL_SETTINGS,
    blocks: [],
    wires: [],
    selectedBlockId: null,
    selectedBlockIds: [],      // Feature 4: Multiple block selection
    selectedWireId: null,
    selectedWireIds: [],       // Feature 4: Connections between selected blocks
    configBlock: null,
    resizingBlockId: null,
    focusRequest: null,
    clipboardData: null,       // Feature 5: Clipboard state
    simulationResults: null,
    isSimulating: false,
    simulationEngine: null,
    outputPortValues: null,
    modelLoading: true,
    saving: false,
    error: null,
    fileHash: null,
    saveConflict: false,
    autoSaveEnabled: true,
    lastAutoSave: null,
    hasAutosavedEdits: false,
    globalSimulationResults: null,
    testResults: null,
    referencedModels: {},
    currentSheetSimulationResults: null,
    isDirty: false,
    lastSavedHash: null,

    // Model actions
    setModel: (model) => set({ model }),
    setCurrentVersion: (currentVersion) => set({ currentVersion }),
    setIsOlderVersion: (isOlderVersion) => set({ isOlderVersion }),
    setError: (error) => set({ error }),
    setModelLoading: (modelLoading) => set({ modelLoading }),
    setFileHash: (fileHash) => set({ fileHash }),
    
    saveModel: async (globalSettings?: { simulationTimeStep: number; simulationDuration: number; integrationAlgorithm?: 'euler' | 'rk4'; debugMath?: boolean }) => {
      const state = get()

      if (!state.model) {
        set({ error: 'No model to save' })
        return false
      }

      // If viewing an older version, prompt for save as new
      if (state.isOlderVersion) {
        const newName = window.prompt(
          `You are viewing version ${state.currentVersion} of "${state.model.name}".\n\n` +
          'To save changes, please enter a name for the new model:',
          `${state.model.name} (v${state.currentVersion} modified)`
        )
        
        if (!newName) {
          return false
        }
        
        const newModelId = await get().saveAsNewModel(newName)
        return newModelId !== null
      }

      set({ saving: true, error: null })
      
      try {
        // Ensure current sheet data is saved before persisting to database
        get().saveCurrentSheetData()
        
        const updatedState = get()
        
        if (!updatedState.model) {
          set({ error: 'Model was lost during save preparation', saving: false })
          return false
        }
        
        // Explicit settings (from the Save button) override the store's current ones
        const settings: SimulationGlobalSettings = { ...updatedState.globalSettings, ...(globalSettings || {}) }
        set({ globalSettings: settings })
        const hasLibraries =
          (updatedState.libraries && updatedState.libraries.length > 0) ||
          (updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0)
        const modelData: Record<string, any> = {
          version: hasLibraries ? "2.3" : "2.1",
          metadata: {
            created: updatedState.model.created_at,
            description: `Model ${updatedState.model.name}`
          },
          sheets: updatedState.sheets,
          globalSettings: settings,
          parameters: updatedState.parameters,  // Feature 1: Include parameters
          dataStores: updatedState.dataStores || [],
          ...(updatedState.libraries && updatedState.libraries.length > 0 ? { libraries: updatedState.libraries } : {}),
          ...(updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0
            ? { componentSnapshots: updatedState.componentSnapshots }
            : {}),
        }

        // Write the model file and record a version snapshot.
        // The server also clears any auto-save for this model.
        const result = await modelApi.save(updatedState.model.id, modelData, { baseHash: updatedState.fileHash })
        const nextVersion = result.version

        get().markAsClean()

        // Update the model with the new version
        set({ 
          model: result.model,
          currentVersion: nextVersion,
          isOlderVersion: false,
          fileHash: result.hash,
          saveConflict: false,
          hasAutosavedEdits: false,
          saving: false,
          error: null
        })
        
        console.log(`Model saved as version ${nextVersion}`)
        return true

      } catch (error) {
        if (error instanceof ModelApiError && error.isConflict) {
          // Keep the user's in-memory edits; they can reload or Save As.
          set({
            error: "This model's file changed on disk since you opened it. Reload to get the disk version, or Save As to keep your edits.",
            saveConflict: true,
            saving: false
          })
          return false
        }
        console.error('Save error:', error)
        set({ 
          error: `Failed to save model: ${error instanceof Error ? error.message : 'Unknown error'}`,
          saving: false 
        })
        return false
      }
    },

    saveAsNewModel: async (newName: string, globalSettings?: { simulationTimeStep: number; simulationDuration: number; integrationAlgorithm?: 'euler' | 'rk4'; debugMath?: boolean }) => {
      const state = get()

      if (!state.model) {
        set({ error: 'No model to save' })
        return null
      }

      set({ saving: true, error: null })

      try {
        // Ensure current sheet data is saved
        get().saveCurrentSheetData()

        const updatedState = get()
        if (!updatedState.model) {
          set({ error: 'Model was lost during save preparation', saving: false })
          return null
        }

        const hasLibraries =
          (updatedState.libraries && updatedState.libraries.length > 0) ||
          (updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0)
        const modelData: Record<string, any> = {
          version: hasLibraries ? "2.3" : "2.1",
          metadata: {
            created: new Date().toISOString(),
            description: `Model ${newName}`
          },
          sheets: updatedState.sheets,
          globalSettings: { ...updatedState.globalSettings, ...(globalSettings || {}) },
          parameters: updatedState.parameters,  // Feature 1: Include parameters
          dataStores: updatedState.dataStores || [],
          ...(updatedState.libraries && updatedState.libraries.length > 0 ? { libraries: updatedState.libraries } : {}),
          ...(updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0
            ? { componentSnapshots: updatedState.componentSnapshots }
            : {}),
        }

        // Create the new model (its file and version 1)
        const newModel = await modelApi.create(newName, modelData)

        set({ saving: false, error: null })
        
        // Return the new model ID so we can navigate to it
        return newModel.id

      } catch (error) {
        console.error('Save as new model error:', error)
        set({ 
          error: `Failed to save as new model: ${error instanceof Error ? error.message : 'Unknown error'}`,
          saving: false 
        })
        return null
      }
    },
    
    setGlobalSettings: (updates) => {
      const current = get().globalSettings
      const next = { ...current, ...updates }
      if (JSON.stringify(next) === JSON.stringify(current)) return
      set({ globalSettings: next, isDirty: true })
    },

    saveAutoSave: async () => {
      const state = get()
  
      if (!state.model || !state.autoSaveEnabled) {
        return false
      }

      // A full save in progress already persists these edits; an autosave racing it
      // would land after the save and resurrect autosave.json.
      if (state.saving) {
        console.log('Skipping auto-save: save in progress')
        return true
      }

      // Check if the model is dirty before saving
      const isDirty = get().checkIfDirty()
      if (!isDirty) {
        console.log('Skipping auto-save: no changes detected')
        return true // Return true as there's nothing to save
      }

      // Don't auto-save if we're still loading or if model doesn't have an ID
      if (state.modelLoading || !state.model.id) {
        console.log('Skipping auto-save: model not ready')
        return false
      }

      // Don't auto-save if there are no sheets
      if (state.sheets.length === 0) {
        console.log('Skipping auto-save: no sheets')
        return false
      }

      try {
        // Ensure current sheet data is saved
        console.log('[saveAutoSave] Calling saveCurrentSheetData...')
        get().saveCurrentSheetData()

        const updatedState = get()
        if (!updatedState.model) {
          console.error('Model was lost during auto-save preparation')
          return false
        }

        // Debug: Log the blocks being saved
        console.log('[saveAutoSave] Sheets to save:', updatedState.sheets.length)
        updatedState.sheets.forEach((sheet, i) => {
          console.log(`[saveAutoSave] Sheet ${i} (${sheet.name}): ${sheet.blocks.length} blocks`)
          sheet.blocks.forEach(block => {
            if (block.type === 'source') {
              console.log(`[saveAutoSave]   Source block "${block.name}":`, JSON.stringify(block.parameters))
            }
          })
        })

        const hasLibraries =
          (updatedState.libraries && updatedState.libraries.length > 0) ||
          (updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0)
        const modelData: Record<string, any> = {
          version: hasLibraries ? "2.3" : "2.1",
          metadata: {
            created: updatedState.model.created_at,
            description: `Model ${updatedState.model.name} (auto-save)`
          },
          sheets: updatedState.sheets,
          globalSettings: updatedState.globalSettings,
          parameters: updatedState.parameters,
          dataStores: updatedState.dataStores || [],
          ...(updatedState.libraries && updatedState.libraries.length > 0 ? { libraries: updatedState.libraries } : {}),
          ...(updatedState.componentSnapshots && Object.keys(updatedState.componentSnapshots).length > 0
            ? { componentSnapshots: updatedState.componentSnapshots }
            : {}),
        }

        const savedAt = await modelApi.putAutosave(updatedState.model.id, modelData)

        set({ lastAutoSave: savedAt, hasAutosavedEdits: true })
        console.log('Auto-save completed')
        get().markAsClean() // Mark as clean after successful auto-save
        return true

      } catch (error) {
        console.error('Auto-save error:', error)
        return false
      }
    },

    // In lib/modelStore.ts, add this function to the store:

    saveAsModel: async (newName: string) => {
      const { model, sheets, currentVersion, initializeFromModel } = get()

      if (!model) return false

      set({ saving: true, error: null })

      try {
        // Create the model data for version 1
        const modelData = {
          version: '2.0',
          metadata: {
            created: new Date().toISOString(),
            description: `Copy of ${model.name}`
          },
          sheets,
          globalSettings: get().globalSettings
        }

        // Create the new model (its file and version 1)
        const newModel = await modelApi.create(newName, modelData)
        const versionData: ModelVersion = {
          id: `${newModel.id}@1`,
          model_id: newModel.id,
          version: 1,
          data: modelData,
          created_at: newModel.created_at
        }

        // Initialize the store with the new model
        initializeFromModel(newModel, versionData)

        // Navigate to the new model
        window.location.href = `/models/${newModel.id}`

        return true
      } catch (error) {
        console.error('Save as error:', error)
        set({ error: 'Failed to save model copy' })
        return false
      } finally {
        set({ saving: false })
      }
    },

    deleteAutoSave: async () => {
      const state = get()
      if (!state.model) return

      try {
        await modelApi.deleteAutosave(state.model.id)
        
        console.log('Auto-save deleted')
      } catch (error) {
        console.error('Error deleting auto-save:', error)
      }
    },
    
    enableAutoSave: () => set({ autoSaveEnabled: true }),
    disableAutoSave: () => set({ autoSaveEnabled: false }),

    // Sheet actions
    setSheets: (sheets) => set({ sheets: syncReferencePortsModelWide(sheets) }),
    setActiveSheetId: (activeSheetId) => set({ activeSheetId }),
    
    addSheet: (sheet) => set((state) => ({ 
      sheets: [...state.sheets, sheet] 
    })),
    
    updateSheet: (sheetId, updates) => set((state) => ({
      sheets: state.sheets.map(sheet =>
        sheet.id === sheetId ? { ...sheet, ...updates } : sheet
      )
    })),
    
    deleteSheet: (sheetId) => set((state) => {
      // Prevent deletion of main sheets
      const isMainSheet = sheetId === 'main' || sheetId.endsWith('_main')
      if (state.sheets.length <= 1 || isMainSheet) {
        return state
      }
      
      const remainingSheets = state.sheets.filter(sheet => sheet.id !== sheetId)
      const newActiveSheetId = sheetId === state.activeSheetId 
        ? remainingSheets[0]?.id || 'main'
        : state.activeSheetId
      
      return {
        sheets: remainingSheets,
        activeSheetId: newActiveSheetId
      }
    }),
    
    renameSheet: (sheetId, newName) => set((state) => ({
      sheets: state.sheets.map(sheet =>
        sheet.id === sheetId ? { ...sheet, name: newName } : sheet
      ),
      isDirty: true
    })),

    getParentSheetId: (sheetId: string) => {
      const state = get()
      const parentSheet = getParentSheet(state.sheets, sheetId)
      return parentSheet?.id || null
    },

    // Block and wire actions
    setBlocks: (blocks) => set({ blocks }),
    setWires: (wires) => set({ wires }),
    
    addBlock: (block) => set((state) => ({ 
      blocks: [...state.blocks, block],
      isDirty: true 
    })),

    updateBlock: (blockId, updates) => set((state) => ({
      blocks: state.blocks.map(block =>
        block.id === blockId ? { ...block, ...updates } : block
      ),
      isDirty: true
    })),

    // Feature 4: Batch update multiple blocks at once (for multi-block move)
    updateBlocks: (updates) => set((state) => {
      const updateMap = new Map(updates.map(u => [u.id, u.updates]))
      return {
        blocks: state.blocks.map(block => {
          const blockUpdates = updateMap.get(block.id)
          return blockUpdates ? { ...block, ...blockUpdates } : block
        }),
        isDirty: true
      }
    }),

    deleteBlock: (blockId) => {
      const state = get()
      // Model-wide: top-level sheets + nested subsystem sheets
      const allBlocks = collectAllBlocksFromSheets(state.sheets)
      const reason = getSubsystemDeleteBlockReason(blockId, allBlocks)
      if (reason) {
        return { success: false, error: reason }
      }

      set((s) => ({
        blocks: s.blocks.filter(block => block.id !== blockId),
        wires: s.wires.filter(
          wire =>
            wire.sourceBlockId !== blockId && wire.targetBlockId !== blockId
        ),
        isDirty: true
      }))
      return { success: true }
    },

    syncSubsystemReferences: (definitionId: string) => {
      set((state) => {
        const updateSheets = (sheets: Sheet[]): Sheet[] =>
          sheets.map(sheet => ({
            ...sheet,
            blocks: syncAllReferencesToDefinition(
              definitionId,
              sheet.blocks || []
            ).map(b => {
              // Also sync nested subsystem sheets' blocks
              if (
                (b.type === 'subsystem' || b.type === 'for_iterator_subsystem') &&
                Array.isArray(b.parameters?.sheets) &&
                !b.parameters?.isReference
              ) {
                return {
                  ...b,
                  parameters: {
                    ...b.parameters,
                    sheets: updateSheets(b.parameters.sheets as Sheet[])
                  }
                }
              }
              return b
            })
          }))

        const sheets = updateSheets(state.sheets)
        const active = sheets.find(s => s.id === state.activeSheetId)
        return {
          sheets,
          blocks: active?.blocks || state.blocks,
          isDirty: true
        }
      })
    },

    addWire: (wire) => set((state) => ({ 
      wires: [...state.wires, wire],
      isDirty: true 
    })),

    deleteWire: (wireId) => set((state) => ({
      wires: state.wires.filter(wire => wire.id !== wireId),
      isDirty: true
    })),

    updateWireRouting: (wireId, routing) => set((state) => ({
      wires: state.wires.map(wire =>
        wire.id === wireId
          ? { ...wire, routing }
          : wire
      ),
      isDirty: true
    })),

    repairWireRoutingAfterBlockChange: (blocksBefore) => set((state) => {
      const wires = repairWiresAfterBlockChange(state.wires, blocksBefore, state.blocks)
      return wires === state.wires ? {} : { wires, isDirty: true }
    }),

    setBlocksFlipped: (blockIds, flipped) => set((state) => {
      const ids = new Set(blockIds)
      let changed = false
      const blocks = state.blocks.map(block => {
        if (!ids.has(block.id) || block.type === 'comment') return block
        if ((block.parameters?.flipped === true) === flipped) return block
        changed = true
        // Merge, so the flag cannot drop a subsystem's sheets or other parameters.
        // Unflip removes the key: a block without it is not flipped.
        const { flipped: _old, ...rest } = block.parameters || {}
        return { ...block, parameters: flipped ? { ...rest, flipped: true } : rest }
      })
      if (!changed) return {}
      const wires = repairWiresAfterBlockChange(state.wires, state.blocks, blocks)
      return { blocks, wires, isDirty: true }
    }),

    // Feature 7: Block name validation
    validateBlockName: (name: string, excludeBlockId?: string) => {
      const state = get()

      // Check if name is empty
      if (!name || !name.trim()) {
        return { valid: false, error: 'Block name cannot be empty' }
      }

      // Check if name is valid identifier
      const identifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/
      if (!identifierRegex.test(name)) {
        return {
          valid: false,
          error: 'Block name must be a valid identifier (alphanumeric + underscore, start with letter or underscore)'
        }
      }

      // Check uniqueness among blocks on the current sheet (excluding the block being renamed)
      const nameExists = state.blocks.some(
        block => block.name === name && block.id !== excludeBlockId
      )
      if (nameExists) {
        return { valid: false, error: `Block name "${name}" already exists on this sheet` }
      }

      // Check against parameter names (only for top-level sheets)
      // Get current sheet to check if it's top-level
      const currentSheet = state.sheets.find(s => s.id === state.activeSheetId)
      const isTopLevel = currentSheet && !state.sheets.some(
        sheet => sheet.blocks?.some(
          b => isSubsystemLike(b) && b.parameters?.sheets?.some((ss: Sheet) => ss.id === state.activeSheetId)
        )
      )

      if (isTopLevel) {
        const paramConflict = state.parameters.some(param => param.name === name)
        if (paramConflict) {
          return { valid: false, error: `Block name "${name}" conflicts with a model parameter` }
        }
      }

      return { valid: true }
    },

    // Feature 7: Block rename with reference updates
    renameBlock: (blockId: string, newName: string) => {
      const state = get()
      const block = state.blocks.find(b => b.id === blockId)

      if (!block) {
        return { success: false, error: 'Block not found' }
      }

      // Validate the new name
      const validation = get().validateBlockName(newName, blockId)
      if (!validation.valid) {
        return { success: false, error: validation.error }
      }

      // Update the block name
      set((state) => {
        const newBlocks = state.blocks.map(b =>
          b.id === blockId ? { ...b, name: newName } : b
        )
        return {
          blocks: newBlocks,
          isDirty: true
        }
      })

      return { success: true }
    },

    // Parameter actions (Feature 1)
    addParameter: (param) => set((state) => {
      // Validate before adding
      const validation = get().validateParameterName(param.name)
      if (!validation.valid) {
        console.error(`Cannot add parameter: ${validation.error}`)
        return state // Return unchanged state
      }
      return {
        parameters: [...state.parameters, param],
        isDirty: true
      }
    }),

    updateParameter: (name, updates) => set((state) => {
      // If name is being updated, validate the new name
      if (updates.name && updates.name !== name) {
        const validation = get().validateParameterName(updates.name, name)
        if (!validation.valid) {
          console.error(`Cannot update parameter: ${validation.error}`)
          return state // Return unchanged state
        }
      }

      return {
        parameters: state.parameters.map(param =>
          param.name === name ? { ...param, ...updates } : param
        ),
        isDirty: true
      }
    }),

    deleteParameter: (name) => set((state) => ({
      parameters: state.parameters.filter(param => param.name !== name),
      isDirty: true
    })),

    getParameter: (name) => {
      const state = get()
      return state.parameters.find(param => param.name === name)
    },

    validateParameterName: (name, excludeName) => {
      const state = get()

      // Check if name is empty
      if (!name || name.trim() === '') {
        return { valid: false, error: 'Parameter name cannot be empty' }
      }

      // Check if name is valid identifier
      const identifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/
      if (!identifierRegex.test(name)) {
        return {
          valid: false,
          error: 'Parameter name must be a valid identifier (alphanumeric + underscore, start with letter or underscore)'
        }
      }

      // Check uniqueness among parameters (excluding the parameter being updated)
      const exists = state.parameters.some(
        param => param.name === name && param.name !== excludeName
      )
      if (exists) {
        return { valid: false, error: `Parameter name "${name}" already exists` }
      }

      // Check against top-level block names (only check blocks on top-level sheets)
      for (const sheet of state.sheets) {
        for (const block of sheet.blocks) {
          if (block.name === name) {
            return {
              valid: false,
              error: `Parameter name "${name}" conflicts with a block name`
            }
          }
        }
      }

      return { valid: true }
    },

    // Selection actions
    setSelectedBlockId: (selectedBlockId) => set({
      selectedBlockId,
      // Keep selectedBlockIds in sync for backward compatibility
      selectedBlockIds: selectedBlockId ? [selectedBlockId] : []
    }),
    setSelectedWireId: (selectedWireId) => set({ selectedWireId }),
    setConfigBlock: (configBlock) => set({ configBlock }),
    setResizingBlockId: (resizingBlockId) => set({ resizingBlockId }),
    requestFocus: (target) => set((state) => ({
      focusRequest: {
        blockId: target.blockId,
        wireId: target.wireId,
        sheetId: target.sheetId,
        nonce: (state.focusRequest?.nonce ?? 0) + 1,
      },
    })),

    // Feature 4: Multi-selection actions
    setSelectedBlocks: (blockIds: string[]) => {
      const state = get()
      // Find connections between selected blocks
      const selectedWireIds = state.wires
        .filter(wire =>
          blockIds.includes(wire.sourceBlockId) &&
          blockIds.includes(wire.targetBlockId)
        )
        .map(wire => wire.id)

      set({
        selectedBlockIds: blockIds,
        selectedBlockId: blockIds.length === 1 ? blockIds[0] : null,
        selectedWireIds
      })
    },

    addToSelection: (blockIds: string[]) => {
      const state = get()
      const newSelection = [...new Set([...state.selectedBlockIds, ...blockIds])]

      // Find connections between selected blocks
      const selectedWireIds = state.wires
        .filter(wire =>
          newSelection.includes(wire.sourceBlockId) &&
          newSelection.includes(wire.targetBlockId)
        )
        .map(wire => wire.id)

      set({
        selectedBlockIds: newSelection,
        selectedBlockId: newSelection.length === 1 ? newSelection[0] : null,
        selectedWireIds
      })
    },

    removeFromSelection: (blockIds: string[]) => {
      const state = get()
      const newSelection = state.selectedBlockIds.filter(id => !blockIds.includes(id))

      // Find connections between selected blocks
      const selectedWireIds = state.wires
        .filter(wire =>
          newSelection.includes(wire.sourceBlockId) &&
          newSelection.includes(wire.targetBlockId)
        )
        .map(wire => wire.id)

      set({
        selectedBlockIds: newSelection,
        selectedBlockId: newSelection.length === 1 ? newSelection[0] : null,
        selectedWireIds
      })
    },

    clearSelection: () => set({
      selectedBlockIds: [],
      selectedBlockId: null,
      selectedWireIds: [],
      selectedWireId: null
    }),

    toggleBlockSelection: (blockId: string) => {
      const state = get()
      const isSelected = state.selectedBlockIds.includes(blockId)

      if (isSelected) {
        get().removeFromSelection([blockId])
      } else {
        get().addToSelection([blockId])
      }
    },

    getSelectedBlocks: () => {
      const state = get()
      return state.blocks.filter(block => state.selectedBlockIds.includes(block.id))
    },

    getSelectedWires: () => {
      const state = get()
      return state.wires.filter(wire => state.selectedWireIds.includes(wire.id))
    },

    getConnectionsBetweenBlocks: (blockIds: string[]) => {
      const state = get()
      return state.wires.filter(wire =>
        blockIds.includes(wire.sourceBlockId) &&
        blockIds.includes(wire.targetBlockId)
      )
    },

    // Feature 5: Clipboard actions
    copySelection: () => {
      const state = get()
      const selectedBlocks = state.blocks.filter(b => state.selectedBlockIds.includes(b.id))

      if (selectedBlocks.length === 0) {
        return null
      }

      // Get wires between selected blocks
      const selectedBlockIdSet = new Set(state.selectedBlockIds)
      const selectedWires = state.wires.filter(
        w => selectedBlockIdSet.has(w.sourceBlockId) && selectedBlockIdSet.has(w.targetBlockId)
      )

      // Find parameter dependencies
      const referencedParamNames = new Set<string>()

      for (const block of selectedBlocks) {
        // Check Source blocks with parameter references
        if (block.type === 'source' && block.parameters?.useParameter && block.parameters?.parameterName) {
          referencedParamNames.add(block.parameters.parameterName)
        }

        // Check Evaluate blocks for parameter names in expressions
        if (block.type === 'evaluate' && block.parameters?.expression) {
          // Simple regex to find identifiers that might be parameters
          const expression = block.parameters.expression as string
          const identifierRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g
          let match
          while ((match = identifierRegex.exec(expression)) !== null) {
            const name = match[1]
            // Exclude common keywords and functions
            const reserved = ['in', 'sin', 'cos', 'tan', 'sqrt', 'abs', 'pow', 'exp', 'log', 'floor', 'ceil', 'fabs', 'fmod']
            if (!reserved.includes(name) && !name.startsWith('in')) {
              // Check if it's an actual parameter
              if (state.parameters.some(p => p.name === name)) {
                referencedParamNames.add(name)
              }
            }
          }
        }
      }

      const referencedParameters = state.parameters.filter(p => referencedParamNames.has(p.name))

      // Find subsystem sheet dependencies
      const subsystemSheets: Sheet[] = []
      for (const block of selectedBlocks) {
        if (isSubsystemLike(block) && block.parameters?.sheets) {
          subsystemSheets.push(...(block.parameters.sheets as Sheet[]))
        }
      }

      // Create clipboard data
      const clipboardData: ClipboardData = {
        version: '1.0',
        sourceModelId: state.model?.id,
        sourceSheetId: state.activeSheetId,
        timestamp: Date.now(),
        blocks: JSON.parse(JSON.stringify(selectedBlocks)), // Deep clone
        wires: JSON.parse(JSON.stringify(selectedWires)),   // Deep clone
        dependencies: {
          parameters: referencedParameters,
          subsystemSheets: subsystemSheets.length > 0 ? subsystemSheets : undefined,
        },
      }

      // Store in state and localStorage for cross-tab support
      set({ clipboardData })
      try {
        localStorage.setItem(CLIPBOARD_STORAGE_KEY, serializeClipboard(clipboardData))
      } catch (e) {
        console.warn('Failed to save clipboard to localStorage:', e)
      }

      return clipboardData
    },

    cutSelection: () => {
      const state = get()
      const clipboardData = get().copySelection()

      if (!clipboardData) {
        return null
      }

      // Refuse cut if any selected definition still has references
      const allBlocks = collectAllBlocksFromSheets(state.sheets)
      for (const blockId of state.selectedBlockIds) {
        const reason = getSubsystemDeleteBlockReason(blockId, allBlocks)
        if (reason) {
          console.warn(reason)
          return null
        }
      }

      // Delete selected blocks (this will also delete connected wires via deleteBlock)
      const selectedIds = [...state.selectedBlockIds]
      for (const blockId of selectedIds) {
        const result = get().deleteBlock(blockId)
        if (!result.success) {
          console.warn(result.error)
          return null
        }
      }

      // Clear selection
      get().clearSelection()

      return clipboardData
    },

    checkClipboardDependencies: (clipboardData?: ClipboardData): DependencyCheckResult => {
      const state = get()
      const data = clipboardData || state.clipboardData || get().getClipboardData()

      if (!data) {
        return {
          missingParameters: [],
          missingSubsystems: [],
          allSatisfied: true,
        }
      }

      // Check for missing parameters
      const currentParamNames = new Set(state.parameters.map(p => p.name))
      const missingParameters = data.dependencies.parameters.filter(
        p => !currentParamNames.has(p.name)
      )

      // Check for missing subsystem sheets (if pasting subsystems)
      const missingSubsystems: string[] = []
      // Subsystems are self-contained in clipboard, so they don't need to be checked
      // against existing sheets

      return {
        missingParameters,
        missingSubsystems,
        allSatisfied: missingParameters.length === 0 && missingSubsystems.length === 0,
      }
    },

    getClipboardData: (): ClipboardData | null => {
      const state = get()

      // First check local state
      if (state.clipboardData) {
        return state.clipboardData
      }

      // Then check localStorage for cross-tab clipboard
      try {
        const stored = localStorage.getItem(CLIPBOARD_STORAGE_KEY)
        if (stored) {
          const data = deserializeClipboard(stored)
          if (data) {
            // Update local state with loaded clipboard
            set({ clipboardData: data })
            return data
          }
        }
      } catch (e) {
        console.warn('Failed to load clipboard from localStorage:', e)
      }

      return null
    },

    importMissingDependencies: (clipboardData: ClipboardData) => {
      const state = get()

      // Import missing parameters
      const currentParamNames = new Set(state.parameters.map(p => p.name))
      for (const param of clipboardData.dependencies.parameters) {
        if (!currentParamNames.has(param.name)) {
          get().addParameter(param)
        }
      }
    },

    pasteFromClipboard: (options?: PasteOptions): PasteResult => {
      const state = get()
      const clipboardData = state.clipboardData || get().getClipboardData()

      if (!clipboardData || clipboardData.blocks.length === 0) {
        return {
          success: false,
          pastedBlockIds: [],
          pastedWireIds: [],
          error: 'Clipboard is empty',
        }
      }

      // Check dependencies
      const depCheck = get().checkClipboardDependencies(clipboardData)
      if (!depCheck.allSatisfied) {
        // If auto-import is enabled, import missing dependencies
        if (options?.importMissingParameters) {
          get().importMissingDependencies(clipboardData)
        } else {
          return {
            success: false,
            pastedBlockIds: [],
            pastedWireIds: [],
            error: 'Missing dependencies',
            dependencyIssues: depCheck,
          }
        }
      }

      // Calculate position offset
      const offset = options?.offset || { x: 20, y: 20 }

      // If pasting on same sheet, use offset; otherwise use position or default
      const isSameSheet = clipboardData.sourceSheetId === state.activeSheetId
      let baseOffset = offset

      if (options?.position) {
        // Calculate offset from clipboard block centroid to target position
        const blocks = clipboardData.blocks
        const centerX = blocks.reduce((sum, b) => sum + b.position.x, 0) / blocks.length
        const centerY = blocks.reduce((sum, b) => sum + b.position.y, 0) / blocks.length
        baseOffset = {
          x: options.position.x - centerX,
          y: options.position.y - centerY,
        }
      } else if (isSameSheet) {
        // Default offset for same-sheet paste
        baseOffset = { x: 20, y: 20 }
      }

      // Paste-as-reference: same-model subsystem → shared body, instance params
      if (options?.subsystemPasteMode === 'reference') {
        const sameModel =
          !clipboardData.sourceModelId ||
          clipboardData.sourceModelId === state.model?.id
        const subs = clipboardData.blocks.filter(isSubsystemLike)
        if (!sameModel) {
          return {
            success: false,
            pastedBlockIds: [],
            pastedWireIds: [],
            error:
              'Cannot paste subsystem references across models; use Paste full copy.'
          }
        }
        if (subs.length === 0) {
          return {
            success: false,
            pastedBlockIds: [],
            pastedWireIds: [],
            error: 'Clipboard has no subsystem to paste as a reference.'
          }
        }
        if (subs.length !== clipboardData.blocks.length) {
          return {
            success: false,
            pastedBlockIds: [],
            pastedWireIds: [],
            error:
              'Paste as reference requires selecting only subsystem block(s).'
          }
        }

        const existingNames = collectNamesFromBlocks(state.blocks)
        const pastedIds: string[] = []
        for (const src of subs) {
          // Source must still exist in this model (definition identity = block id)
          const liveDef = collectAllBlocksFromSheets(state.sheets).find(
            b => b.id === src.id && isSubsystemLike(b)
          )
          if (!liveDef) {
            return {
              success: false,
              pastedBlockIds: pastedIds,
              pastedWireIds: [],
              error: `Definition "${src.name}" is no longer in this model; cannot create a reference.`
            }
          }
          // Upgrade flatten → atomic on the live definition
          if (liveDef.parameters?.codeGenStrategy === 'flatten') {
            get().updateBlock(liveDef.id, {
              parameters: {
                ...liveDef.parameters,
                codeGenStrategy: 'segregated_atomic'
              }
            })
          }

          let name = `${src.name}_ref`
          let n = 2
          while (existingNames.has(name)) {
            name = `${src.name}_ref_${n++}`
          }
          existingNames.add(name)

          const refBlock: BlockData = {
            id: generateBlockId('subsystem'),
            type: 'subsystem',
            name,
            position: {
              x: src.position.x + baseOffset.x,
              y: src.position.y + baseOffset.y
            },
            parameters: createReferenceParametersFromDefinition({
              ...liveDef,
              // Ensure id matches referencedSubsystemId
              id: liveDef.id
            })
          }
          get().addBlock(refBlock)
          pastedIds.push(refBlock.id)
        }
        get().setSelectedBlocks(pastedIds)
        return {
          success: true,
          pastedBlockIds: pastedIds,
          pastedWireIds: []
        }
      }

      // Deep-remap ids (including nested subsystem sheets) and uniquify names
      // against the entire destination model so paste never collides with
      // existing React keys / flatten ids.
      const existingIds = collectIdsFromSheets(state.sheets)
      // Current canvas may be ahead of sheets[] until saveCurrentSheetData —
      // include live blocks/wires too.
      for (const b of state.blocks) existingIds.add(b.id)
      for (const w of state.wires) existingIds.add(w.id)
      const nestedFromLive = collectIdsFromSheets([
        {
          id: state.activeSheetId || 'active',
          name: 'active',
          blocks: state.blocks,
          connections: state.wires,
          extents: { width: 0, height: 0 },
        },
      ])
      for (const id of nestedFromLive) existingIds.add(id)

      const { blocks: newBlocks, wires: newWires } = remapClipboardSelection({
        blocks: clipboardData.blocks,
        wires: clipboardData.wires,
        existingIds,
        existingNames: collectNamesFromBlocks(state.blocks),
        positionOffset: baseOffset,
      })

      // Add blocks and wires to current sheet
      for (const block of newBlocks) {
        get().addBlock(block)
      }
      for (const wire of newWires) {
        get().addWire(wire)
      }

      // Select newly pasted blocks
      get().setSelectedBlocks(newBlocks.map(b => b.id))

      return {
        success: true,
        pastedBlockIds: newBlocks.map(b => b.id),
        pastedWireIds: newWires.map(w => w.id),
      }
    },

    // Simulation actions
    setSimulationResults: (simulationResults) => set({ simulationResults }),
    setIsSimulating: (isSimulating) => set({ isSimulating }),
    setSimulationEngine: (simulationEngine: any) => set({ simulationEngine }),
    setOutputPortValues: (outputPortValues) => set({ outputPortValues }),

    // Composite actions
    // In modelStore.ts, update the switchToSheet function:

  switchToSheet: (sheetId: string) => {
    const { saveCurrentSheetData } = get()

    // Save current sheet data first
    saveCurrentSheetData()

    // Re-read state AFTER the save. saveCurrentSheetData() replaces `sheets`
    // with a new tree containing the edits just flushed from `blocks`/`wires`.
    // Reading `sheets` before that call yields the pre-save tree, and loading
    // `blocks` from it silently reverts the sheet we just left -- for a
    // subsystem that means its entire contents are discarded on the next save.
    const { sheets, globalSimulationResults } = get()

    // Find sheet at any level (including in subsystems)
    const findSheetRecursively = (searchSheets: Sheet[]): Sheet | null => {
      for (const sheet of searchSheets) {
        if (sheet.id === sheetId) return sheet
        
        // Search in subsystem blocks
        for (const block of sheet.blocks) {
          if (isSubsystemLike(block) && block.parameters?.sheets) {
            const found = findSheetRecursively(block.parameters.sheets)
            if (found) return found
          }
        }
      }
      return null
    }
    
    const sheet = findSheetRecursively(sheets)
    
    if (sheet) {
      // Get simulation results if available
      const sheetResults = globalSimulationResults?.get(sheetId) || null
      
      set({
        activeSheetId: sheetId,
        blocks: sheet.blocks || [],
        wires: sheet.connections || [],
        selectedBlockId: null,
        selectedWireId: null,
        currentSheetSimulationResults: sheetResults
      })
    }
  },

    setGlobalSimulationResults: (results: Map<string, SimulationResults>) => {
      const { activeSheetId } = get()
      const currentSheetResults = results.get(activeSheetId) || null
      
      set({
        globalSimulationResults: results,
        currentSheetSimulationResults: currentSheetResults,
        simulationResults: currentSheetResults  // Keep for backward compatibility
      })
    },

    setTestResults: (results) => {
      if (!results) {
        set({ testResults: null })
        return
      }
      const s = get()
      set({
        testResults: {
          ...results,
          behaviourHash: createBehaviourHash(s.sheets, s.activeSheetId, s.blocks, s.wires, s.globalSettings, s.parameters),
          stale: false
        }
      })
    },

    loadReferencedModels: async (refresh = []) => {
      const entries: Record<string, ReferencedModelEntry> = { ...get().referencedModels }
      for (const key of Object.keys(entries)) {
        if (refresh.includes(entries[key]!.modelId)) delete entries[key]
      }
      const queue = collectModelRefs(get().sheets)
      const seen = new Set<string>()
      while (queue.length > 0) {
        const ref = queue.shift()!
        const key = modelRefKey(ref)
        if (seen.has(key)) continue
        seen.add(key)
        let entry = entries[key]
        if (!entry) {
          entry = await fetchReferencedModel(ref)
          entries[key] = entry
        }
        if (entry.status === 'ok' && entry.data) queue.push(...collectModelRefs(entry.data.sheets))
      }
      set({ referencedModels: entries })
      publishReferencedModels(entries)

      get().applyReferencedInterfaces()
    },

    applyReferencedInterfaces: (dropMissingWiresFor) => {
      // Reference blocks follow their model's ports (wires re-indexed by name).
      // A block whose wires use a port the model no longer has is left as it
      // is (validation and the build report it), unless it is named in
      // `dropMissingWiresFor`: then those wires are removed.
      const entries = get().referencedModels
      get().saveCurrentSheetData()
      const { sheets, activeSheetId } = get()
      let activeSheet: Sheet | null = null
      let removedWires = 0
      const update = (list: Sheet[]): Sheet[] => {
        let listChanged = false
        const next = list.map(sheet => {
          let connections = sheet.connections
          let sheetChanged = false
          const blocks = sheet.blocks.map(block => {
            let nb = block
            const ref = modelRefOf(block)
            const entry = ref ? entries[modelRefKey(ref)] : undefined
            if (ref && entry?.status === 'ok' && entry.data) {
              const iface = modelInterface(entry.data)
              let p = block.parameters || {}
              // Found by name after its id changed (import, seeding): keep the new id
              if (entry.reboundTo && p.modelRef?.modelId !== entry.reboundTo) {
                p = { ...p, modelRef: { ...p.modelRef, modelId: entry.reboundTo, name: entry.name } }
                nb = { ...block, parameters: p }
              }
              const samePorts =
                JSON.stringify(iface.inputs) === JSON.stringify(p.inputPorts || []) &&
                JSON.stringify(iface.outputs) === JSON.stringify(p.outputPorts || [])
              if (!samePorts) {
                let r = remapReferencePorts(connections, block, iface)
                if (r.missing.length > 0 && dropMissingWiresFor === block.id) {
                  // Drop the wires to ports that are gone, then re-index the rest
                  const gone = new Set(r.missing.map(m => `${m.kind}:${m.port}`))
                  const cachedIn: string[] = p.inputPorts || []
                  const cachedOut: string[] = p.outputPorts || []
                  const kept = connections.filter(c => {
                    const drop =
                      (c.targetBlockId === block.id && gone.has(`input:${cachedIn[c.targetPortIndex] ?? `#${c.targetPortIndex + 1}`}`)) ||
                      (c.sourceBlockId === block.id && gone.has(`output:${cachedOut[c.sourcePortIndex] ?? `#${c.sourcePortIndex + 1}`}`))
                    if (drop) removedWires++
                    return !drop
                  })
                  r = remapReferencePorts(kept, block, iface)
                }
                if (r.missing.length === 0) {
                  connections = r.connections
                  nb = { ...block, parameters: { ...p, inputPorts: iface.inputs, outputPorts: iface.outputs, modelRefName: entry.name } }
                }
              } else if (p.modelRefName !== entry.name) {
                nb = { ...block, parameters: { ...p, modelRefName: entry.name } }
              }
              // Keep the recorded name current, for the name fallback
              if (nb.parameters?.modelRef && nb.parameters.modelRef.name !== entry.name) {
                nb = { ...nb, parameters: { ...nb.parameters, modelRef: { ...nb.parameters.modelRef, name: entry.name } } }
              }
            }
            const inner = nb.parameters?.sheets
            if (Array.isArray(inner) && inner.length > 0) {
              const updated = update(inner as Sheet[])
              if (updated !== inner) nb = { ...nb, parameters: { ...nb.parameters, sheets: updated } }
            }
            if (nb !== block) sheetChanged = true
            return nb
          })
          if (!sheetChanged && connections === sheet.connections) return sheet
          const s = { ...sheet, blocks, connections }
          if (s.id === activeSheetId) activeSheet = s
          listChanged = true
          return s
        })
        return listChanged ? next : list
      }
      const updatedSheets = update(sheets)
      if (updatedSheets !== sheets) {
        const active = activeSheet as Sheet | null
        set({
          sheets: updatedSheets,
          isDirty: true,
          ...(active ? { blocks: active.blocks, wires: active.connections } : {})
        })
      }
      return { removedWires }
    },

    checkTestResultsStale: () => {
      const s = get()
      if (!s.testResults || s.testResults.stale) return
      const hash = createBehaviourHash(s.sheets, s.activeSheetId, s.blocks, s.wires, s.globalSettings, s.parameters)
      if (hash !== s.testResults.behaviourHash) {
        set({ testResults: { ...s.testResults, stale: true } })
      }
    },

    clearGlobalSimulationResults: () => {
      set({
        globalSimulationResults: null,
        currentSheetSimulationResults: null,
        simulationResults: null,
        simulationEngine: null
      })
    },

    upsertComponentSnapshot: (key, snapshot) => {
      set((state) => ({
        componentSnapshots: {
          ...state.componentSnapshots,
          [key]: snapshot,
        },
        isDirty: true,
      }))
    },

    addLibraryRequirement: (req) => {
      set((state) => {
        const idx = state.libraries.findIndex((l) => l.id === req.id)
        if (idx >= 0) {
          const existing = state.libraries[idx]
          if (existing.repoUrl === req.repoUrl && existing.description === req.description) {
            return state
          }
          const next = [...state.libraries]
          next[idx] = { ...existing, ...req }
          return { libraries: next, isDirty: true }
        }
        return { libraries: [...state.libraries, req], isDirty: true }
      })
    },

    detachLibraryComponent: (blockId) => {
      get().saveCurrentSheetData()
      const state = get()
      const { sheets, activeSheetId, componentSnapshots } = state
      let found: BlockData | null = null
      const locate = (list: Sheet[]) => {
        for (const s of list) {
          for (const b of s.blocks) {
            if (b.id === blockId) {
              found = b
              return
            }
            if (Array.isArray(b.parameters?.sheets)) locate(b.parameters.sheets as Sheet[])
          }
        }
      }
      locate(sheets)
      if (!found) return { success: false, error: 'Block not found' }
      const ref = externalRefOf(found)
      if (!ref || ref.kind !== 'library') {
        return { success: false, error: 'Block is not a library component reference' }
      }
      const key = ref.snapshotKey || makeSnapshotKey(ref.libraryId, ref.componentId, ref.commit || 'local-dirty')
      const snap = componentSnapshots[key]
      if (!snap) {
        return { success: false, error: 'No embedded component snapshot is available to detach' }
      }

      // Clone snapshot sheets with fresh unique sheet IDs so detaching multiple instances never collides
      const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      const cloneSheets = (src: any[]): Sheet[] =>
        src.map((sh, i) => ({
          ...JSON.parse(JSON.stringify(sh)),
          id: `${sh.id || `sheet_${i}`}_detached_${suffix}_${i}`,
        }))
      const detachedSheets = cloneSheets(snap.sheets || [])

      // Merge instance parameter overrides onto snapshot default parameters
      const overrides = new Map<string, any>()
      for (const p of ((found as BlockData).parameters?.parameters || []) as any[]) {
        if (p?.name) overrides.set(p.name, p.value)
      }
      const mergedParams = (snap.parameters || []).map((p: any) => ({
        ...JSON.parse(JSON.stringify(p)),
        ...(overrides.has(p.name) ? { value: overrides.get(p.name) } : {}),
      }))

      const inputPorts = (snap.inputPortSpecs || []).map((p: any) => p.name)
      const outputPorts = (snap.outputPortSpecs || []).map((p: any) => p.name)

      let activeSheet: Sheet | null = null
      const replaceInSheets = (list: Sheet[]): Sheet[] =>
        list.map((sheet) => {
          let changed = false
          const blocks = sheet.blocks.map((block) => {
            if (block.id === blockId) {
              changed = true
              const { externalRef: _removed, ...restParams } = block.parameters || {}
              return {
                ...block,
                inputs: inputPorts,
                outputs: outputPorts,
                parameters: {
                  ...restParams,
                  sheets: detachedSheets,
                  inputPorts,
                  outputPorts,
                  inputPortSpecs: JSON.parse(JSON.stringify(snap.inputPortSpecs || [])),
                  outputPortSpecs: JSON.parse(JSON.stringify(snap.outputPortSpecs || [])),
                  parameters: mergedParams,
                  dataStores: JSON.parse(JSON.stringify(snap.dataStores || [])),
                  codeGenStrategy: 'segregated_atomic',
                  showPortNames: true,
                },
              }
            }
            const inner = block.parameters?.sheets
            if (Array.isArray(inner) && inner.length > 0) {
              const updatedInner = replaceInSheets(inner as Sheet[])
              if (updatedInner !== inner) {
                changed = true
                return { ...block, parameters: { ...block.parameters, sheets: updatedInner } }
              }
            }
            return block
          })
          if (!changed) return sheet
          const updated = { ...sheet, blocks }
          if (updated.id === activeSheetId) activeSheet = updated
          return updated
        })

      const updatedSheets = replaceInSheets(sheets)
      const active = activeSheet as Sheet | null
      set({
        sheets: updatedSheets,
        isDirty: true,
        ...(active ? { blocks: active.blocks, wires: active.connections } : {}),
      })
      return { success: true }
    },

    upgradeComponentInstances: ({ blockId, libraryId, componentId, snapshot, externalRef, applyToAll = false, dropMissingWires = true }) => {
      get().saveCurrentSheetData()
      const state = get()
      const { sheets, activeSheetId } = state
      const snapshotKey =
        externalRef.snapshotKey ||
        makeSnapshotKey(
          libraryId,
          componentId,
          (externalRef.kind === 'library' ? externalRef.commit : undefined) || 'local-dirty'
        )
      const nextRef: ExternalRef = { ...externalRef, snapshotKey }
      const newInputs = (snapshot.inputPortSpecs || []).map((p: any) => p.name)
      const newOutputs = (snapshot.outputPortSpecs || []).map((p: any) => p.name)

      let updatedCount = 0
      let removedWires = 0
      let activeSheet: Sheet | null = null

      const updateList = (list: Sheet[]): Sheet[] =>
        list.map((sheet) => {
          let connections = sheet.connections
          let changed = false
          const blocks = sheet.blocks.map((block) => {
            let nb = block
            const ref = externalRefOf(block)
            const matches =
              ref &&
              ref.kind === 'library' &&
              ref.libraryId === libraryId &&
              ref.componentId === componentId &&
              (applyToAll || !blockId || block.id === blockId)

            if (matches) {
              const p = block.parameters || {}
              const iface = { inputs: newInputs, outputs: newOutputs }
              let r = remapReferencePorts(connections, block, iface)
              if (r.missing.length > 0 && dropMissingWires) {
                const gone = new Set(r.missing.map((m) => `${m.kind}:${m.port}`))
                const cachedIn: string[] = p.inputPorts || block.inputs || []
                const cachedOut: string[] = p.outputPorts || block.outputs || []
                const kept = connections.filter((c) => {
                  const drop =
                    (c.targetBlockId === block.id && gone.has(`input:${cachedIn[c.targetPortIndex] ?? `#${c.targetPortIndex + 1}`}`)) ||
                    (c.sourceBlockId === block.id && gone.has(`output:${cachedOut[c.sourcePortIndex] ?? `#${c.sourcePortIndex + 1}`}`))
                  if (drop) removedWires++
                  return !drop
                })
                r = remapReferencePorts(kept, block, iface)
              }
              connections = r.connections

              // Preserve user overrides for parameters that still exist
              const existingOverrides = new Map<string, any>()
              for (const ep of (p.parameters || []) as any[]) {
                if (ep?.name) existingOverrides.set(ep.name, ep.value)
              }
              const nextParams = (snapshot.parameters || []).map((sp: any) => ({
                ...JSON.parse(JSON.stringify(sp)),
                ...(existingOverrides.has(sp.name) ? { value: existingOverrides.get(sp.name) } : {}),
              }))

              nb = {
                ...block,
                inputs: newInputs,
                outputs: newOutputs,
                parameters: {
                  ...p,
                  externalRef: nextRef,
                  inputPorts: newInputs,
                  outputPorts: newOutputs,
                  inputPortSpecs: JSON.parse(JSON.stringify(snapshot.inputPortSpecs || [])),
                  outputPortSpecs: JSON.parse(JSON.stringify(snapshot.outputPortSpecs || [])),
                  parameters: nextParams,
                  showPortNames: true,
                },
              }
              updatedCount++
              changed = true
            }

            const inner = nb.parameters?.sheets
            if (Array.isArray(inner) && inner.length > 0) {
              const updatedInner = updateList(inner as Sheet[])
              if (updatedInner !== inner) {
                nb = { ...nb, parameters: { ...nb.parameters, sheets: updatedInner } }
                changed = true
              }
            }
            return nb
          })
          if (!changed && connections === sheet.connections) return sheet
          const updated = { ...sheet, blocks, connections }
          if (updated.id === activeSheetId) activeSheet = updated
          return updated
        })

      const updatedSheets = updateList(sheets)
      const active = activeSheet as Sheet | null
      set((s) => ({
        sheets: updatedSheets,
        componentSnapshots: {
          ...s.componentSnapshots,
          [snapshotKey]: snapshot,
        },
        isDirty: true,
        ...(active ? { blocks: active.blocks, wires: active.connections } : {}),
      }))
      return { updatedCount, removedWires }
    },

    swapComponentInstance: ({ blockId, snapshot, externalRef, dropMissingWires = true }) => {
      get().saveCurrentSheetData()
      const state = get()
      const { sheets, activeSheetId } = state
      const snapshotKey =
        externalRef.snapshotKey ||
        makeSnapshotKey(
          externalRef.kind === 'library' ? externalRef.libraryId : 'model',
          externalRef.kind === 'library' ? externalRef.componentId : externalRef.modelId,
          externalRef.kind === 'library' ? (externalRef.commit || 'local-dirty') : String(externalRef.version ?? 'latest')
        )
      const nextRef: ExternalRef = { ...externalRef, snapshotKey }
      const newInputs = (snapshot.inputPortSpecs || []).map((p: any) => p.name)
      const newOutputs = (snapshot.outputPortSpecs || []).map((p: any) => p.name)

      let updated = false
      let removedWires = 0
      let activeSheet: Sheet | null = null

      const updateList = (list: Sheet[]): Sheet[] =>
        list.map((sheet) => {
          let connections = sheet.connections
          let changed = false
          const blocks = sheet.blocks.map((block) => {
            let nb = block
            if (block.id === blockId) {
              const p = block.parameters || {}
              const iface = { inputs: newInputs, outputs: newOutputs }
              let r = remapReferencePorts(connections, block, iface)
              if (r.missing.length > 0 && dropMissingWires) {
                const gone = new Set(r.missing.map((m) => `${m.kind}:${m.port}`))
                const cachedIn: string[] = p.inputPorts || block.inputs || []
                const cachedOut: string[] = p.outputPorts || block.outputs || []
                const kept = connections.filter((c) => {
                  const drop =
                    (c.targetBlockId === block.id && gone.has(`input:${cachedIn[c.targetPortIndex] ?? `#${c.targetPortIndex + 1}`}`)) ||
                    (c.sourceBlockId === block.id && gone.has(`output:${cachedOut[c.sourcePortIndex] ?? `#${c.sourcePortIndex + 1}`}`))
                  if (drop) removedWires++
                  return !drop
                })
                r = remapReferencePorts(kept, block, iface)
              }
              connections = r.connections

              const existingOverrides = new Map<string, any>()
              for (const ep of (p.parameters || []) as any[]) {
                if (ep?.name) existingOverrides.set(ep.name, ep.value)
              }
              const nextParams = (snapshot.parameters || []).map((sp: any) => ({
                ...JSON.parse(JSON.stringify(sp)),
                ...(existingOverrides.has(sp.name) ? { value: existingOverrides.get(sp.name) } : {}),
              }))

              nb = {
                ...block,
                inputs: newInputs,
                outputs: newOutputs,
                parameters: {
                  ...p,
                  externalRef: nextRef,
                  inputPorts: newInputs,
                  outputPorts: newOutputs,
                  inputPortSpecs: JSON.parse(JSON.stringify(snapshot.inputPortSpecs || [])),
                  outputPortSpecs: JSON.parse(JSON.stringify(snapshot.outputPortSpecs || [])),
                  parameters: nextParams,
                  showPortNames: true,
                },
              }
              updated = true
              changed = true
            }
            const inner = nb.parameters?.sheets
            if (Array.isArray(inner) && inner.length > 0) {
              const updatedInner = updateList(inner as Sheet[])
              if (updatedInner !== inner) {
                nb = { ...nb, parameters: { ...nb.parameters, sheets: updatedInner } }
                changed = true
              }
            }
            return nb
          })
          if (!changed && connections === sheet.connections) return sheet
          const nextSheet = { ...sheet, blocks, connections }
          if (nextSheet.id === activeSheetId) activeSheet = nextSheet
          return nextSheet
        })

      const updatedSheets = updateList(sheets)
      const active = activeSheet as Sheet | null
      set((s) => ({
        sheets: updatedSheets,
        componentSnapshots: {
          ...s.componentSnapshots,
          [snapshotKey]: snapshot,
        },
        isDirty: true,
        ...(active ? { blocks: active.blocks, wires: active.connections } : {}),
      }))
      return { updated, removedWires }
    },
    
    clearSimulationResults: () => {
      set({
        globalSimulationResults: null,
        currentSheetSimulationResults: null,
        simulationResults: null,
        simulationEngine: null
      })
    },
    
    updateCurrentSheet: (updates) => {
      const state = get()
      const updatedSheets = state.sheets.map(sheet =>
        sheet.id === state.activeSheetId
          ? { ...sheet, ...updates }
          : sheet
      )
      
      set({ sheets: updatedSheets })
    },
    

    saveCurrentSheetData: () => {
      const state = get()

      // Helper to recursively update a specific sheet and sync subsystem ports.
      // Returns the same array when nothing inside it changed, so only the
      // subsystems that actually contain the edited sheet are re-synced.
      const updateSheetRecursively = (sheets: Sheet[]): Sheet[] => {
        const next = sheets.map(sheet => {
          if (sheet.id === state.activeSheetId) {
            // This is the sheet we're updating
            return {
              ...sheet,
              blocks: state.blocks,
              connections: state.wires
            }
          }

          // Check subsystem blocks
          const updatedBlocks = sheet.blocks.map(block => {
            if (isSubsystemLike(block) && block.parameters?.sheets) {
              // Recursively update sheets in subsystem
              const updatedSubsheets = updateSheetRecursively(block.parameters.sheets)

              // Check if any sheet was actually updated
              const wasUpdated = updatedSubsheets !== block.parameters.sheets

              if (wasUpdated) {
                // Create an updated block with the new sheets
                const updatedBlock = {
                  ...block,
                  parameters: {
                    ...block.parameters,
                    sheets: updatedSubsheets
                  }
                }
                // Sync the subsystem's inputPorts/outputPorts based on the updated sheets
                syncSubsystemPortsFromSheets(updatedBlock)
                return updatedBlock
              }
            }
            return block
          })

          // Return sheet with potentially updated blocks
          const blocksChanged = updatedBlocks.some((b, i) => b !== sheet.blocks[i])
          return blocksChanged ? { ...sheet, blocks: updatedBlocks } : sheet
        })
        return next.some((sh, i) => sh !== sheets[i]) ? next : sheets
      }

      // References follow their definition's ports (e.g. after editing the
      // definition's sheet)
      const updatedSheets = syncReferencePortsModelWide(updateSheetRecursively(state.sheets))
      set({ sheets: updatedSheets })
    },

    updateSubsystemSheets: (subsystemId: string, sheets: Sheet[]) => set((state) => {
      // Helper function to recursively update subsystem sheets
      function updateSheetsInHierarchy(currentSheets: Sheet[]): Sheet[] {
        return currentSheets.map(sheet => {
          const updatedBlocks = sheet.blocks.map(block => {
            // Found the target subsystem
            if (block.id === subsystemId && isSubsystemLike(block)) {
              return {
                ...block,
                parameters: {
                  ...block.parameters,
                  sheets: sheets
                }
              }
            }
            
            // Recursively check nested subsystems
            if (isSubsystemLike(block) && block.parameters?.sheets) {
              return {
                ...block,
                parameters: {
                  ...block.parameters,
                  sheets: updateSheetsInHierarchy(block.parameters.sheets)
                }
              }
            }
            
            return block
          })
          
          return { ...sheet, blocks: updatedBlocks }
        })
      }
      
      return {
        sheets: updateSheetsInHierarchy(state.sheets)
      }
    }),

    setIsDirty: (isDirty) => set({ isDirty }),

    markAsClean: () => {
      const state = get()
      // Create a hash of the current model state
      const currentStateHash = createModelHash(state.sheets, state.globalSettings)
      set({ 
        isDirty: false,
        lastSavedHash: currentStateHash 
      })
    },

    checkIfDirty: () => {
      const state = get()
      if (!state.lastSavedHash) return state.isDirty
      
      const currentStateHash = createModelHash(state.sheets, state.globalSettings)
      const isDirty = currentStateHash !== state.lastSavedHash
      
      // Update the isDirty flag if it's different
      if (isDirty !== state.isDirty) {
        set({ isDirty })
      }
      
      return isDirty
    },
    
    initializeFromModel: (model, versionData) => {
      if (versionData?.data?.sheets) {
        // Convert flat sheet structure to hierarchical structure
        const hierarchicalData = migrateToHierarchicalSheets(versionData.data)
        // Repairs references whose ports an earlier editor version cleared
        const sheets = syncReferencePortsModelWide<Sheet>(hierarchicalData.sheets)

        // Data integrity check - model must have at least one sheet
        if (sheets.length === 0) {
          set({
            error: 'Invalid model: No sheets found. Models must contain at least one sheet.',
            modelLoading: false
          })
          return
        }

        const firstSheetId = sheets[0].id
        const firstSheet = sheets[0]

        // Feature 1: Load parameters from model data (defaults to empty array for backward compatibility)
        const parameters = versionData.data.parameters || []
        const dataStores = versionData.data.dataStores || []
        const libraries = versionData.data.libraries || []
        const componentSnapshots = versionData.data.componentSnapshots || {}

        set({
          model,
          currentVersion: versionData.version,
          isOlderVersion: versionData.version < model.latest_version,
          sheets,
          activeSheetId: firstSheetId,
          parameters,  // Feature 1: Load parameters
          dataStores,
          libraries,
          componentSnapshots,
          testResults: null,
          referencedModels: {},
          globalSettings: normalizeGlobalSettings(versionData.data.globalSettings),
          blocks: firstSheet?.blocks || [],
          wires: firstSheet?.connections || [],
          selectedBlockId: null,
          selectedWireId: null,
          simulationResults: null,
          error: null,
          saveConflict: false,
          hasAutosavedEdits: false,
          modelLoading: false
        })

        get().markAsClean()
        
      } else {
        set({
          error: 'Invalid model: No sheet data found.',
          modelLoading: false
        })
      }
    }
  }))
)

// Keep referencedModels.ts in sync with every componentSnapshots mutation so
// type propagation and validation immediately see library component internals.
let prevPublishedComponentSnapshots = useModelStore.getState().componentSnapshots
publishComponentSnapshots(prevPublishedComponentSnapshots)
useModelStore.subscribe((state) => {
  if (state.componentSnapshots !== prevPublishedComponentSnapshots) {
    prevPublishedComponentSnapshots = state.componentSnapshots
    publishComponentSnapshots(state.componentSnapshots)
  }
})

/**
 * Hash of what a simulation depends on: block types, names, parameters and
 * wiring on every sheet (the active sheet from its working copy), plus the
 * simulation settings and model parameters. Positions and sizes are left out.
 */
function createBehaviourHash(
  sheets: Sheet[],
  activeSheetId: string,
  activeBlocks: BlockData[],
  activeWires: WireData[],
  globalSettings: SimulationGlobalSettings,
  parameters: ModelParameter[]
): string {
  const blocksOf = (blocks: BlockData[]): unknown[] =>
    blocks.map(b => {
      const { sheets: nested, ...rest } = (b.parameters || {}) as Record<string, unknown>
      return {
        id: b.id,
        type: b.type,
        name: b.name,
        parameters: rest,
        sheets: Array.isArray(nested) ? sheetsOf(nested as Sheet[]) : undefined
      }
    })
  const sheetsOf = (list: Sheet[]): unknown[] =>
    list.map(sheet => {
      const active = sheet.id === activeSheetId
      return {
        id: sheet.id,
        blocks: blocksOf(active ? activeBlocks : sheet.blocks),
        connections: active ? activeWires : sheet.connections
      }
    })
  return stringHash(JSON.stringify({ globalSettings, parameters, sheets: sheetsOf(sheets) }))
}

function stringHash(s: string): string {
  let hash = 0
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash) + s.charCodeAt(i)
    hash = hash & hash
  }
  return hash.toString(36)
}

function createModelHash(sheets: Sheet[], globalSettings: SimulationGlobalSettings): string {
  // Create a deterministic string representation of the model
  const modelString = JSON.stringify({
    globalSettings,
    sheets: sheets.map(sheet => ({
      id: sheet.id,
      name: sheet.name,
      blocks: sheet.blocks.map(block => ({
        id: block.id,
        type: block.type,
        name: block.name,
        position: block.position,
        parameters: block.parameters
      })),
      connections: sheet.connections
    }))
  })
  
  // Simple hash function (TODO: use a proper hash library for better performance)
  let hash = 0
  for (let i = 0; i < modelString.length; i++) {
    const char = modelString.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash // Convert to 32bit integer
  }
  return hash.toString(36)
}

function getParentSheet(sheets: Sheet[], targetSheetId: string): Sheet | null {
  for (const sheet of sheets) {
    // Check if any subsystem in this sheet contains the target sheet
    for (const block of sheet.blocks) {
      if (isSubsystemLike(block) && block.parameters?.sheets) {
        // Check if target sheet is directly in this subsystem
        const hasTargetSheet = block.parameters.sheets.some((s: Sheet) => s.id === targetSheetId)
        if (hasTargetSheet) {
          return sheet
        }
        
        // Recursively check nested subsystems
        const parentInNested = getParentSheet(block.parameters.sheets, targetSheetId)
        if (parentInNested) {
          return parentInNested
        }
      }
    }
  }
  return null
}

// Helper function to recursively update a sheet within subsystems
function updateSubsystemSheetData(
  sheets: Sheet[],
  targetSheetId: string,
  updates: { blocks: BlockData[], connections: WireData[] }
): Sheet[] | null {
  for (const sheet of sheets) {
    for (const block of sheet.blocks) {
      if (isSubsystemLike(block) && block.parameters?.sheets) {
        const subsystemSheets = block.parameters.sheets as Sheet[]
        
        // Check if the target sheet is directly in this subsystem
        const targetIndex = subsystemSheets.findIndex(s => s.id === targetSheetId)
        if (targetIndex !== -1) {
          // Found it! Update the sheet
          const updatedSubsystemSheets = [...subsystemSheets]
          updatedSubsystemSheets[targetIndex] = {
            ...updatedSubsystemSheets[targetIndex],
            blocks: updates.blocks,
            connections: updates.connections
          }
          
          // Update the subsystem block
          const updatedBlock = {
            ...block,
            parameters: {
              ...block.parameters,
              sheets: updatedSubsystemSheets
            }
          }
          
          // Update the parent sheet
          const updatedBlocks = sheet.blocks.map(b => 
            b.id === block.id ? updatedBlock : b
          )
          
          // Return updated sheets
          return sheets.map(s => 
            s.id === sheet.id 
              ? { ...s, blocks: updatedBlocks }
              : s
          )
        }
        
        // Try recursive search in nested subsystems
        const nestedResult = updateSubsystemSheetData(subsystemSheets, targetSheetId, updates)
        if (nestedResult) {
          // Update this subsystem with the nested changes
          const updatedBlock = {
            ...block,
            parameters: {
              ...block.parameters,
              sheets: nestedResult
            }
          }
          
          const updatedBlocks = sheet.blocks.map(b => 
            b.id === block.id ? updatedBlock : b
          )
          
          return sheets.map(s => 
            s.id === sheet.id 
              ? { ...s, blocks: updatedBlocks }
              : s
          )
        }
      }
    }
  }
  
  return null
}

function findSheetInSubsystems(sheets: Sheet[], sheetId: string): Sheet | null {
  for (const sheet of sheets) {
    for (const block of sheet.blocks) {
      if (isSubsystemLike(block) && block.parameters?.sheets) {
        const found = block.parameters.sheets.find((s: Sheet) => s.id === sheetId)  // Added type annotation
        if (found) return found
        
        // Recursive search in nested subsystems
        const nested = findSheetInSubsystems(block.parameters.sheets, sheetId)
        if (nested) return nested
      }
    }
  }
  return null
}

/**
 * Normalize connections to ensure they have port indices (sourcePortIndex/targetPortIndex).
 *
 * This handles the case where connections were created via the API with port names,
 * converting them to indices. Port names are stripped from the data model as they
 * can be derived from block metadata when needed.
 */
function normalizeConnections(sheet: Sheet): void {
  if (!sheet.connections || !sheet.blocks) return

  const blockMap = new Map(sheet.blocks.map(b => [b.id, b]))

  for (const conn of sheet.connections) {
    const sourceBlock = blockMap.get(conn.sourceBlockId)
    const targetBlock = blockMap.get(conn.targetBlockId)

    // Convert port names to indices if provided (API compatibility)
    const connAny = conn as any
    if (conn.sourcePortIndex === undefined && connAny.sourcePort && sourceBlock?.outputs) {
      conn.sourcePortIndex = sourceBlock.outputs.indexOf(connAny.sourcePort)
    }
    if (conn.targetPortIndex === undefined && connAny.targetPort && targetBlock?.inputs) {
      conn.targetPortIndex = targetBlock.inputs.indexOf(connAny.targetPort)
    }

    // Remove port name fields if present (clean up redundant data)
    delete connAny.sourcePort
    delete connAny.targetPort
  }
}

/**
 * Recursively normalize connections in all sheets, including subsystem embedded sheets.
 */
function normalizeAllConnections(sheets: Sheet[]): void {
  for (const sheet of sheets) {
    normalizeConnections(sheet)

    // Also normalize connections in subsystem embedded sheets
    for (const block of sheet.blocks) {
      if (isSubsystemLike(block) && block.parameters?.sheets) {
        normalizeAllConnections(block.parameters.sheets)
      }
    }
  }
}

// Migration function to convert old format to new
export function migrateToHierarchicalSheets(modelData: any) {
  // If already hierarchical (v2.0+), normalize connections and return
  // V2.x models already have subsystem sheets nested inside subsystem block parameters
  if (modelData.version && modelData.version.startsWith("2.")) {
    // Still need to normalize connections for models created via API
    if (modelData.sheets) {
      normalizeAllConnections(modelData.sheets)
    }
    return modelData
  }
  
  const rootSheets: Sheet[] = []
  const subsystemSheets = new Map<string, Sheet[]>()
  
  // First pass: collect all sheets
  for (const sheet of modelData.sheets) {
    // Check if this sheet belongs to a subsystem (by naming convention)
    const subsystemMatch = sheet.id.match(/^(.+)_main$/)
    if (subsystemMatch) {
      const subsystemId = subsystemMatch[1]
      if (!subsystemSheets.has(subsystemId)) {
        subsystemSheets.set(subsystemId, [])
      }
      subsystemSheets.get(subsystemId)!.push(sheet)
    } else if (!sheet.id.includes('subsystem_')) {
      // Root level sheet
      rootSheets.push(sheet)
    }
  }

  function attachSubsystemSheets(sheets: Sheet[]) {
    for (const sheet of sheets) {
      for (const block of sheet.blocks) {
        if (isSubsystemLike(block)) {
          const subsystemId = block.id
          const subsystemOwnSheets = subsystemSheets.get(subsystemId) || []
          
          // Update subsystem block parameters
          block.parameters = {
            ...block.parameters,
            sheets: subsystemOwnSheets,
            // Remove old properties
            sheetId: undefined,
            sheetName: undefined
          }
          
          // Recursively process nested subsystems
          if (subsystemOwnSheets.length > 0) {
            attachSubsystemSheets(subsystemOwnSheets)
          }
        }
      }
    }
  }

  attachSubsystemSheets(rootSheets)

  // Normalize connections for v1 models as well
  normalizeAllConnections(rootSheets)

  return {
    ...modelData,
    version: "2.0",
    sheets: rootSheets
  }
}


// Selector hooks for commonly used derived state
export const useCurrentSheet = () => useModelStore((state: ModelStore) => {
  if (state.sheets.length === 0) return undefined
  return state.sheets.find((sheet: Sheet) => sheet.id === state.activeSheetId) || undefined
})

export const useHasUnsavedChanges = () => useModelStore((state: ModelStore) => {
  if (state.sheets.length === 0) return false
  
  const currentSheet = state.sheets.find((sheet: Sheet) => sheet.id === state.activeSheetId)
  if (!currentSheet) return false
  
  // Compare current blocks/wires with saved sheet data
  const hasBlockChanges = JSON.stringify(state.blocks) !== JSON.stringify(currentSheet.blocks)
  const hasWireChanges = JSON.stringify(state.wires) !== JSON.stringify(currentSheet.connections)
  
  return hasBlockChanges || hasWireChanges
})

/** Fetch one referenced model (its current file, or a saved version). */
async function fetchReferencedModel(ref: { modelId: string; version: number | null; name?: string }): Promise<ReferencedModelEntry> {
  const key = modelRefKey(ref)
  try {
    let id = ref.modelId
    let reboundTo: string | undefined
    let current
    try {
      current = await modelApi.getCurrent(id)
    } catch (e) {
      // Imported or seeded models get new ids: use the one model with the recorded name
      if (!(e instanceof ModelApiError && e.isNotFound) || !ref.name) throw e
      const byName = (await modelApi.list()).filter(m => m.name === ref.name)
      if (byName.length !== 1) throw e
      id = reboundTo = byName[0]!.id
      current = await modelApi.getCurrent(id)
    }
    const base = {
      key,
      modelId: ref.modelId,
      version: ref.version,
      name: current.model.name,
      latestVersion: current.model.latest_version,
      ...(reboundTo ? { reboundTo } : {})
    }
    if (ref.version === null) {
      return { ...base, status: 'ok', data: current.data, hash: current.hash }
    }
    const v = await modelApi.getVersion(id, ref.version)
    return { ...base, status: 'ok', data: v.data, hash: `v${ref.version}` }
  } catch (e) {
    const notFound = e instanceof ModelApiError && e.isNotFound
    return {
      key,
      modelId: ref.modelId,
      version: ref.version,
      status: notFound ? 'missing' : 'error',
      error: e instanceof Error ? e.message : String(e)
    }
  }
}

// Test results go stale when the model's behaviour changes. Checked after
// edits settle, so dragging a block does not hash the model on every frame.
let staleCheckTimer: ReturnType<typeof setTimeout> | null = null
useModelStore.subscribe(
  s => [s.sheets, s.blocks, s.wires, s.globalSettings, s.parameters] as const,
  () => {
    if (!useModelStore.getState().testResults) return
    if (staleCheckTimer) clearTimeout(staleCheckTimer)
    staleCheckTimer = setTimeout(() => {
      staleCheckTimer = null
      useModelStore.getState().checkTestResultsStale()
    }, 300)
  },
  { equalityFn: (a, b) => a.every((v, i) => v === b[i]) }
)

export const useSimulationStatus = () => useModelStore((state: ModelStore) => ({
  isSimulating: state.isSimulating,
  hasResults: state.simulationResults !== null,
  outputPortValues: state.outputPortValues
}))
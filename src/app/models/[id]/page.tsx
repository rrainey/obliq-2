// app/models/[id]/page.tsx
'use client'

import { useUser } from '@/lib/auth'
import { modelApi, ModelApiError, type CurrentModelResponse } from '@/lib/modelApi'
import type { Model, ModelVersion } from '@/lib/types'
import { BlockData, PortInfo } from '@/components/BlockNode'
import { WireData } from '@/components/Wire'
import { validateMultiSheetTypeCompatibility } from '@/lib/multiSheetTypeValidator'
import { getWasmPreference, createWorkerSimulation, isWorkerSimulationAvailable, type SimulationProgress } from '@/lib/simulation/SimulationEngineFactory'
import { WasmSimulationEngine } from '@/lib/simulation/WasmSimulationEngine'
import {
  AssertResult,
  findStoppingAssert,
  formatSimTime,
  simulationStepCount,
  summarizeAsserts
} from '@/lib/simulation/assertResults'
import type { SimulationWorkerManager } from '@/lib/simulation/SimulationWorkerManager'
import { convertWasmToUIFormat, WasmDataCollector } from '@/lib/simulation/WasmResultConverter'
import {
  exportSimulationResultsAsCSV,
  exportGlobalSimulationResultsAsCSV
} from '@/lib/simulation/exportSimulationCsv'
import SaveAsDialog from '@/components/SaveAsDialog'
import AutoSaveRecoveryDialog from '@/components/AutoSaveRecoveryDialog'
import AutoSaveStatusIndicator from '@/components/AutoSaveStatusIndicator'
import ExternalChangeBanner, { type ExternalChangeKind } from '@/components/ExternalChangeBanner'
import { useModelFileStatus } from '@/hooks/useModelFileStatus'
import { decideExternalChange } from '@/lib/externalChange'
import ModelParametersDialog from '@/components/ModelParametersDialog'
import CanvasReactFlow from '@/components/CanvasReactFlow'
import BlockLibrarySidebar, { type LibraryComponentDragPayload } from '@/components/BlockLibrarySidebar'
import SimulationSettingsPanel, { validateSimulationSettings } from '@/components/SimulationSettingsPanel'
import SignalDisplay from '@/components/SignalDisplay'
import SheetTabs, { Sheet } from '@/components/SheetTabs'
import CompilationProgress from '@/components/CompilationProgress'
import WasmErrorDisplay from '@/components/WasmErrorDisplay'
import InputPortConfig from '@/components/InputPortConfig'
import SourceConfig from '@/components/SourceConfig'
import ScaleConfig from '@/components/ScaleConfig'
import SubsystemConfig from '@/components/SubsystemConfig'
import SubsystemPasteDialog, {
  SubsystemPasteChoice
} from '@/components/SubsystemPasteDialog'
import { isSubsystemLike } from '@/lib/subsystemReference'
import TransferFunctionConfig from '@/components/TransferFunctionConfig'
import DiscreteTransformConfig from '@/components/DiscreteTransformConfig'
import TrigConfig from '@/components/TrigConfig'
import Lookup1DConfig from '@/components/Lookup1DConfig'
import Lookup2DConfig from '@/components/Lookup2DConfig'
import MuxConfig from '@/components/MuxConfig'
import DemuxConfig from '@/components/DemuxConfig'
import SheetLabelSinkConfig from '@/components/SheetLabelSinkConfig'
import SheetLabelSourceConfig from '@/components/SheetLabelSourceConfig'
import SumConfig from '@/components/SumConfig'
import ConditionConfig from '@/components/ConditionConfig'
import EvaluateConfig from '@/components/EvaluateConfig'
import LimitConfig from '@/components/LimitConfig'
import RelayConfig from '@/components/RelayConfig'
import RateLimiterConfig from '@/components/RateLimiterConfig'
import QuantizerConfig from '@/components/QuantizerConfig'
import RandomNoiseConfig from '@/components/RandomNoiseConfig'
import NotchFilterConfig from '@/components/NotchFilterConfig'
import SpectrumPeaksConfig from '@/components/SpectrumPeaksConfig'
import AssertConfig from '@/components/AssertConfig'
import SelectorConfig from '@/components/SelectorConfig'
import DataStoreWriteConfig from '@/components/DataStoreWriteConfig'
import DataStoreReadConfig from '@/components/DataStoreReadConfig'
import EdgeDetectConfig from '@/components/EdgeDetectConfig'
import AtmosphereConfig from '@/components/AtmosphereConfig'
import IntegratorConfig from '@/components/IntegratorConfig'
import UnitDelayConfig from '@/components/UnitDelayConfig'
import DerivativeConfig from '@/components/DerivativeConfig'
import VariableTransportDelayConfig from '@/components/VariableTransportDelayConfig'
import OrientationConversionConfig from '@/components/OrientationConversionConfig'
import UnitsConversionConfig from '@/components/UnitsConversionConfig'
import CommentConfig from '@/components/CommentConfig'

import ModelValidationButton from '@/components/ModelValidationButton'
import TestResultsButton from '@/components/TestResultsButton'
import ModelReferenceConfig from '@/components/ModelReferenceConfig'
import ComponentReferenceConfig from '@/components/ComponentReferenceConfig'
import ComponentPeekModal from '@/components/ComponentPeekModal'
import ExtractComponentModal from '@/components/ExtractComponentModal'
import { isModelReference } from '@/lib/modelReferences'
import { isLibraryComponentRef } from '@/lib/externalReferences'
import { makeSnapshotKey, toEmbeddedSnapshot } from '@/lib/libraries/types'
import { libraryApi } from '@/lib/libraryApi'
import { collectModelRefs, modelRefKey } from '@/lib/referencedModels'
import { useReferencedModelUpdates } from '@/hooks/useReferencedModelUpdates'
import ExportPdfDialog from '@/components/ExportPdfDialog'
import { tuneModelLayout, type TuneLayoutOptions } from '@/lib/layout/tuneModelLayout'
import type { PdfExportOptions } from '@/lib/export/pdfRenderer'
import { planModelPdf, renderModelPdf } from '@/lib/export/modelPdf'
import { createGlyphRasterizer, downloadPdf, defaultPdfFileName } from '@/lib/export/browserGlyphs'
import SheetBreadcrumbs from '@/components/SheetBreadcrumbs'
import { getSheetPath } from '@/lib/navigationUtils'
import { parseType } from '@/lib/typeValidator'
import { propagateSignalTypes } from '@/lib/signalTypePropagation'
import { migrateToHierarchicalSheets } from '@/lib/modelStore'
import { useModelStore, normalizeGlobalSettings } from '@/lib/modelStore'
import { createBlock } from '@/lib/blockFactory'

import { useAutoSave } from '@/lib/useAutoSave'
import { use, useEffect, useState, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'

import {
  AppShell,
  Container,
  Group,
  Button,
  Title,
  Text,
  Loader,
  Center,
  Stack,
  Box,
  Paper,
  ScrollArea,
  Divider,
  Badge,
  Alert,
  Flex,
  ActionIcon,
  Tooltip,
  Space,
  Card,
  Anchor,
  Menu
} from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import {
  IconArrowLeft,
  IconDeviceFloppy,
  IconPlayerPlay,
  IconPlayerStop,
  IconCode,
  IconFileExport,
  IconFileTypePdf,
  IconAlertCircle,
  IconCircleCheck,
  IconAlertTriangle,
  IconInfoCircle,
  IconDownload,
  IconClock,
  IconCheck,
  IconSettings,
  IconChevronDown,
  IconCopy
} from '@tabler/icons-react'
import { notifications } from '@mantine/notifications'
import { mergeDialogParameters } from '@/lib/blocks/dialogParameters'

interface ModelEditorPageProps {
  params: Promise<{
    id: string
  }>
}

export default function ModelEditorPage({ params }: ModelEditorPageProps) {
  const { user, loading, error: sessionError } = useUser()
  const router = useRouter()
  const searchParams = useSearchParams()
  
  // Zustand store
  const {
    model, sheets, activeSheetId, blocks, wires, parameters,
    selectedBlockId, selectedBlockIds, selectedWireId, selectedWireIds, configBlock,
    simulationResults, currentSheetSimulationResults, isSimulating, simulationEngine, outputPortValues,
    modelLoading, saving, error, saveConflict, currentVersion, isOlderVersion,
    globalSimulationResults,

    // Actions
    setModel, setError, setModelLoading, setFileHash, saveModel,
    switchToSheet, addSheet, renameSheet, deleteSheet,
    addBlock, updateBlock, updateBlocks, deleteBlock, syncSubsystemReferences, addWire, deleteWire, updateWireRouting, renameBlock,
    setSelectedBlockId, setSelectedBlocks, setSelectedWireId, setConfigBlock, clearSelection,
    requestFocus,
    // Feature 5: Clipboard actions
    copySelection, cutSelection, pasteFromClipboard, checkClipboardDependencies, getClipboardData,
    setSimulationResults, setIsSimulating, setOutputPortValues,
    setGlobalSimulationResults, clearGlobalSimulationResults,
    updateCurrentSheet, saveCurrentSheetData, initializeFromModel, saveAsNewModel,

    // Auto-save specific
    isDirty, saveAutoSave, deleteAutoSave, enableAutoSave, setIsDirty, markAsClean,
    setGlobalSettings,

    // New actions needed for auto-save recovery
    setSheets, setActiveSheetId, setBlocks, setWires,
    setCurrentVersion, setIsOlderVersion,

  } = useModelStore()

  const [showSaveAsDialog, setShowSaveAsDialog] = useState(false)
  // Below ~1200px the header switches to icon buttons so it stays on one row
  const compactHeader = useMediaQuery('(max-width: 75em)') ?? false
  const [showParametersDialog, setShowParametersDialog] = useState(false)
  const [showExportPdfDialog, setShowExportPdfDialog] = useState(false)
  const [exportingPdf, setExportingPdf] = useState(false)
  const [simulationSettings, setSimulationSettings] = useState<{
    duration: string
    timeStep: string
    integrationAlgorithm: 'euler' | 'rk4'
    debugMath: boolean
  }>({
    duration: '10.0',
    timeStep: '0.01',
    integrationAlgorithm: 'rk4',
    debugMath: false
  })

  // WASM compilation state
  const [isCompiling, setIsCompiling] = useState(false)
  const [compilationTime, setCompilationTime] = useState<number | null>(null)
  const [compilationError, setCompilationError] = useState<string | null>(null)
  const [compilationErrorDetails, setCompilationErrorDetails] = useState<string | null>(null)
  const [compiledWasmData, setCompiledWasmData] = useState<{
    wasmData: string
    jsData: string
    metadata: any
  } | null>(null)

  // Simulation progress state (for worker-based simulation)
  const [simulationProgress, setSimulationProgress] = useState<SimulationProgress | null>(null)
  const [workerManager, setWorkerManager] = useState<SimulationWorkerManager | null>(null)
  const [useWorker, setUseWorker] = useState<boolean>(false) // Temporarily disabled - worker needs Next.js config
  const [forceRecompile, setForceRecompile] = useState<boolean>(false)

  const [showAutoSaveDialog, setShowAutoSaveDialog] = useState(false)
  const [subsystemPasteOpen, setSubsystemPasteOpen] = useState(false)
  const [subsystemPasteNames, setSubsystemPasteNames] = useState<string[]>([])
  const [peekBlockId, setPeekBlockId] = useState<string | null>(null)
  const [extractBlockId, setExtractBlockId] = useState<string | null>(null)
  const [missingLibraries, setMissingLibraries] = useState<Array<{ id: string; repoUrl?: string; description?: string }>>([])
  const [cloningLibraryId, setCloningLibraryId] = useState<string | null>(null)
  const [autoSaveInfo, setAutoSaveInfo] = useState<{
    autoSaveDate: string
    lastSavedVersion: number
    lastSavedDate: string
    autoSaveData: any
    current: CurrentModelResponse
  } | null>(null)

  
  // Unwrap the params Promise
  const { id } = use(params)
  const requestedVersion = searchParams.get('version')

  // Enable auto-save only for latest version and when model is fully loaded
  useAutoSave(!isOlderVersion && !modelLoading && !!model)

  // Load the models this model references whenever the set of references
  // changes (on load, reload, or when a reference is added or retargeted),
  // and reload them when they change in another tab.
  const modelRefSignature = useModelStore(state =>
    collectModelRefs(state.sheets).map(modelRefKey).sort().join(',')
  )
  useEffect(() => {
    if (!model || modelLoading || !modelRefSignature) return
    useModelStore.getState().loadReferencedModels()
  }, [model?.id, modelLoading, modelRefSignature])
  useReferencedModelUpdates(!!model && !modelLoading && !!modelRefSignature)

  // Check whether any library declared by this model is missing locally
  const declaredLibraries = useModelStore(state => state.libraries)
  useEffect(() => {
    if (!model || modelLoading || !declaredLibraries || declaredLibraries.length === 0) {
      setMissingLibraries([])
      return
    }
    let cancelled = false
    libraryApi
      .list()
      .then((res) => {
        if (cancelled) return
        const installed = new Set((res.libraries || []).map((l) => l.id))
        setMissingLibraries(declaredLibraries.filter((req) => !installed.has(req.id)))
      })
      .catch(() => {
        // Non-fatal
      })
    return () => {
      cancelled = true
    }
  }, [model?.id, modelLoading, declaredLibraries])

  const handleCloneMissingLibrary = async (req: { id: string; repoUrl?: string }) => {
    if (!req.repoUrl) return
    setCloningLibraryId(req.id)
    try {
      await libraryApi.clone(req.repoUrl, true)
      setMissingLibraries((prev) => prev.filter((l) => l.id !== req.id))
      notifications.show({
        title: 'Library cloned',
        message: `Installed library "${req.id}".`,
        color: 'green',
      })
    } catch (err) {
      notifications.show({
        title: 'Clone failed',
        message: err instanceof Error ? err.message : 'Could not clone library',
        color: 'red',
      })
    } finally {
      setCloningLibraryId(null)
    }
  }

  // Watch the model file on disk. Edits from scripts, the Model Builder API/MCP,
  // or another tab change its hash; compare with the hash this editor loaded.
  const fileHash = useModelStore(state => state.fileHash)
  const hasAutosavedEdits = useModelStore(state => state.hasAutosavedEdits)
  const fileStatus = useModelFileStatus(
    model?.id ?? null,
    !!model && !modelLoading && !isOlderVersion && !showAutoSaveDialog
  )
  const [externalChange, setExternalChange] = useState<ExternalChangeKind | null>(null)
  const [resolvingExternal, setResolvingExternal] = useState(false)

  // Every file version this editor has held (loaded or saved), so a late status
  // report about a version it replaced can be recognised as stale.
  const heldHashesRef = useRef(new Set<string>())
  useEffect(() => {
    if (fileHash) heldHashesRef.current.add(fileHash)
  }, [fileHash])

  useEffect(() => {
    const action = decideExternalChange({
      status: fileStatus,
      fileHash,
      knownMtimeMs: model?.file_mtime_ms,
      previousHashes: heldHashesRef.current,
      busy: saving || resolvingExternal,
      hasUnsavedEdits: isDirty || hasAutosavedEdits,
      saveConflict,
    })
    if (action === 'missing') setExternalChange('missing')
    else if (action === 'clear') setExternalChange(null)
    else if (action === 'banner') setExternalChange('changed')
    else if (action === 'reload') reloadFromDisk(true)
  }, [fileStatus, fileHash, model?.file_mtime_ms, saving, resolvingExternal, isDirty, hasAutosavedEdits, saveConflict])

  // A save rejected with 409 (file changed since load) gets the same banner.
  useEffect(() => {
    if (saveConflict) setExternalChange('changed')
  }, [saveConflict])

  // Detect and enable Web Worker support if available
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const workersAvailable = isWorkerSimulationAvailable()
      console.log('[Worker Detection]', workersAvailable ? 'Web Workers available' : 'Web Workers not available')

      // Enable workers if available (opt-in for now due to Next.js config requirements)
      // Users can enable via browser settings or future UI toggle
      const userPreference = localStorage.getItem('obliq-use-workers')
      if (userPreference === 'true' && workersAvailable) {
        setUseWorker(true)
        console.log('[Worker Detection] Enabling worker-based simulation (user preference)')
      }
    }
  }, [])

  useEffect(() => {
    if (user && id) {
      fetchModel()
    }
  }, [user, id, requestedVersion])

  // Check if the model has any blocks on top-level sheets (worth compiling)
  const hasTopLevelBlocks = sheets.some(sheet => sheet.blocks && sheet.blocks.length > 0)

  // Pre-warming: Compile WASM in background when model loads (for faster first simulation)
  // Don't pre-warm if model is dirty - the user will trigger compilation via "Run Simulation"
  // Don't pre-warm if there are no blocks on top-level sheets - nothing to compile
  // Note: With "always recompile" approach, pre-warming is less critical but still provides a warm cache
  useEffect(() => {
    if (model && getWasmPreference() && !compiledWasmData && !isCompiling && !isDirty && hasTopLevelBlocks) {
      // Start background compilation
      console.log('[Pre-warming] Starting background WASM compilation for model:', model.id, model.name)
      setIsCompiling(true)
    }
  }, [model, compiledWasmData, isDirty, hasTopLevelBlocks]) // Don't include isCompiling to avoid re-triggering when it changes

  // Invalidate compiled WASM when model becomes dirty (user made edits)
  // Don't trigger wasteful pre-warming - just clear the cached WASM
  useEffect(() => {
    if (isDirty && compiledWasmData) {
      console.log('[WASM] Model edited - invalidating compiled WASM (will recompile on Run Simulation)')
      setCompiledWasmData(null)
    }
  }, [isDirty]) // Only trigger on isDirty changes, not compiledWasmData

  const fetchModel = async () => {
    try {
      setModelLoading(true)
      
      // Fetch model metadata and the current model file
      const current = await modelApi.getCurrent(id)
      const modelData = current.model

      // Store the model data in state first
      setModel(modelData)

      if (requestedVersion) {
        // Explicit snapshot requested
        await loadModelVersion(modelData, parseInt(requestedVersion), current.hash)
        return
      }

      // Check for an auto-save only when opening the current model
      const autoSave = await modelApi.getAutosave(id)
      if (autoSave) {
        // Show auto-save recovery dialog
        setAutoSaveInfo({
          autoSaveDate: autoSave.savedAt,
          lastSavedVersion: modelData.latest_version || 1,
          lastSavedDate: modelData.updated_at,
          autoSaveData: autoSave.data,
          current
        })
        setShowAutoSaveDialog(true)
        setModelLoading(false)
        return // Don't load any version yet - wait for user choice
      }

      // No auto-save dialog needed, load the current model file as the latest version
      applyLoadedData(modelData, toModelVersion(modelData, modelData.latest_version || 1, current.data, modelData.updated_at), current.hash)
      notifyIfExternalChange(current)
      
    } catch (error) {
      console.error('Error fetching model:', error)
      setError(error instanceof ModelApiError && error.isNotFound ? 'Model not found' : 'Failed to load model')
      setModelLoading(false)
    }
  }

  // Build a ModelVersion-shaped object for initializeFromModel
  const toModelVersion = (modelData: Model, version: number, data: any, createdAt: string | null): ModelVersion => ({
    id: `${modelData.id}@${version}`,
    model_id: modelData.id,
    version,
    data,
    created_at: createdAt || modelData.updated_at
  })

  // Initialize the store from loaded data. `hash` is the model file's hash, used as the
  // base hash on the next save (null when viewing an older version).
  const applyLoadedData = (modelData: Model, versionData: ModelVersion, hash: string | null) => {
    try {
      // Initialize the model with the version data
      initializeFromModel(modelData, versionData)
      setFileHash(versionData.version < modelData.latest_version ? null : hash)
      
      // Load simulation settings if present
      if (versionData.data?.globalSettings) {
        setSimulationSettings({
          duration: versionData.data.globalSettings.simulationDuration?.toString() || '10.0',
          timeStep: versionData.data.globalSettings.simulationTimeStep?.toString() || '0.01',
          integrationAlgorithm: versionData.data.globalSettings.integrationAlgorithm || 'rk4',
          debugMath: !!versionData.data.globalSettings.debugMath
        })
      }
      
      // Enable auto-save for this session
      enableAutoSave()
    } finally {
      setModelLoading(false)
    }
  }

  const notifyIfExternalChange = (current: CurrentModelResponse) => {
    if (!current.externalChange) return
    notifications.show({
      title: 'Picked up changes made outside Obliq',
      message: `The model file was modified outside the editor; that content was recorded as version ${current.model.latest_version}.`,
      color: 'blue',
      icon: <IconInfoCircle size={20} />
    })
  }

  /**
   * Replace the editor contents with the current model file. Used silently when
   * the file changes and there are no unsaved edits, or from the change banner.
   */
  const reloadFromDisk = async (silent: boolean) => {
    if (!model) return
    setResolvingExternal(true)
    const previousSheetId = useModelStore.getState().activeSheetId
    try {
      const current = await modelApi.getCurrent(model.id)
      applyLoadedData(current.model, toModelVersion(current.model, current.model.latest_version || 1, current.data, current.model.updated_at), current.hash)
      // initializeFromModel resets to the first sheet; stay where the user was if it still exists
      if (previousSheetId && previousSheetId !== useModelStore.getState().activeSheetId) {
        try {
          switchToSheet(previousSheetId)
        } catch {
          // sheet no longer exists in the reloaded model
        }
      }
      if (!silent) {
        // The autosave held the edits that were just discarded
        await modelApi.deleteAutosave(model.id).catch(() => {})
      }
      setExternalChange(null)
      notifications.show({
        title: silent ? 'Model updated from disk' : 'Reloaded from disk',
        message: silent
          ? 'The model file changed outside the editor and has been reloaded.'
          : 'Your unsaved edits were discarded.',
        color: 'blue',
        icon: <IconInfoCircle size={20} />
      })
    } catch (error) {
      console.error('Error reloading model from disk:', error)
      notifications.show({
        title: 'Reload failed',
        message: error instanceof Error ? error.message : 'Failed to reload the model file',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
    } finally {
      setResolvingExternal(false)
    }
  }

  /** Overwrite the changed file with the editor contents (the disk version stays in history). */
  const handleOverwriteWithMine = async () => {
    if (!model) return
    setResolvingExternal(true)
    try {
      const status = await modelApi.status(model.id)
      if (status.status === 'missing') {
        setExternalChange('missing')
        return
      }
      // Rebase onto the disk version; the server records it as an 'external' version first
      setFileHash(status.hash)
      useModelStore.setState({ saveConflict: false, error: null })
      setExternalChange(null)
    } catch (error) {
      console.error('Error checking model file status:', error)
      return
    } finally {
      setResolvingExternal(false)
    }
    await handleSave()
  }

  // Helper function to load a specific saved version (snapshot)
  const loadModelVersion = async (modelData: Model, versionToLoad: number, currentHash: string | null) => {
    try {
      const snapshot = await modelApi.getVersion(modelData.id, versionToLoad)
      applyLoadedData(modelData, toModelVersion(modelData, snapshot.version, snapshot.data, snapshot.created_at), currentHash)
    } catch (error) {
      console.error('Error loading model version:', error)
      setError(error instanceof ModelApiError && error.isNotFound ? `Version ${versionToLoad} not found` : 'Failed to load model version')
      setModelLoading(false)
    }
  }

  const handleRecoverAutoSave = async () => {
    if (!model || !autoSaveInfo) return

    try {
      const autoSaveData = { data: autoSaveInfo.autoSaveData }

      // Key difference: We're recovering auto-save but treating it as the current version
      // This is fundamentally different from opening an older version
      
      // Manually set up the state instead of using initializeFromModel
      // which would set isOlderVersion based on version comparison
      if (autoSaveData?.data?.sheets) {
        const hierarchicalData = migrateToHierarchicalSheets(autoSaveData.data)
        const sheets = hierarchicalData.sheets
        
        if (sheets.length === 0) {
          throw new Error('Invalid auto-save: No sheets found')
        }
        
        // Load the auto-save data but maintain the latest version number
        setSheets(sheets)
        // setSheets repairs reference ports, so take the first sheet from the store
        const loadedFirst = useModelStore.getState().sheets[0]
        setActiveSheetId(loadedFirst.id)
        setBlocks(loadedFirst?.blocks || [])
        setWires(loadedFirst?.connections || [])
        
        // Critical: Set version tracking to indicate we're on the latest version
        setCurrentVersion(model.latest_version || 1)
        setIsOlderVersion(false)
        setFileHash(autoSaveInfo.current.hash)
        // Older autosaves carried no parameters; fall back to the current file's.
        // The recovered content differs from the model file until the next Save.
        useModelStore.setState({
          parameters: autoSaveData.data.parameters ?? autoSaveInfo.current.data?.parameters ?? [],
          globalSettings: normalizeGlobalSettings(
            autoSaveData.data.globalSettings ?? autoSaveInfo.current.data?.globalSettings
          ),
          hasAutosavedEdits: true
        })

        // Reset selection state
        setSelectedBlockId(null)
        setSelectedWireId(null)
        
        // Load simulation settings if present
        if (autoSaveData.data?.globalSettings) {
          setSimulationSettings({
            duration: autoSaveData.data.globalSettings.simulationDuration?.toString() || '10.0',
            timeStep: autoSaveData.data.globalSettings.simulationTimeStep?.toString() || '0.01',
            integrationAlgorithm: autoSaveData.data.globalSettings.integrationAlgorithm || 'rk4',
            debugMath: !!autoSaveData.data.globalSettings.debugMath
          })
        }
      }

      setShowAutoSaveDialog(false)
      setAutoSaveInfo(null)
      setModelLoading(false)
      
      // Delete the auto-save from database since we've recovered it
      try {
        await deleteAutoSave()
        console.log('Auto-save removed from database after recovery')
      } catch (error) {
        console.error('Warning: Failed to delete auto-save after recovery:', error)
        // Continue anyway - the auto-save will be overwritten on next save
      }
      
      // Enable auto-save for this session
      enableAutoSave()
      
      // Mark the model as clean since we just loaded it
      markAsClean()
      
      // Show notification
      notifications.show({
        title: 'Auto-save recovered',
        message: 'Your unsaved work has been restored',
        color: 'green',
        icon: <IconCircleCheck size={20} />
      })
      
    } catch (error) {
      console.error('Error recovering auto-save:', error)
      notifications.show({
        title: 'Recovery failed',
        message: 'Failed to recover auto-save. Opening last saved version instead.',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      handleDiscardAutoSave()
    }
  }

  const handleDiscardAutoSave = async () => {
    if (!model || !autoSaveInfo) return

    try {
      // Delete the auto-save
      await deleteAutoSave()
      
      // Load the current model file
      const { current } = autoSaveInfo
      applyLoadedData(current.model, toModelVersion(current.model, current.model.latest_version || 1, current.data, current.model.updated_at), current.hash)
      
      setShowAutoSaveDialog(false)
      setAutoSaveInfo(null)
      
      // Enable auto-save for this session
      enableAutoSave()
    } catch (error) {
      console.error('Error discarding auto-save:', error)
      notifications.show({
        title: 'Error',
        message: 'Error occurred while loading the saved version.',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
    }
  }

  const validateAndGetSimulationSettings = (): { 
    isValid: boolean; 
    duration: number; 
    timeStep: number; 
    errors: string[] 
  } => {
    const validation = validateSimulationSettings(simulationSettings.duration, simulationSettings.timeStep)
    
    if (!validation.isValid) {
      notifications.show({
        title: 'Invalid simulation settings',
        message: validation.errors.join('\n'),
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      return { isValid: false, duration: 0, timeStep: 0, errors: validation.errors }
    }
    
    return {
      isValid: true,
      duration: parseFloat(simulationSettings.duration),
      timeStep: parseFloat(simulationSettings.timeStep),
      errors: []
    }
  }

  const handleSave = async () => {
    const settingsValidation = validateAndGetSimulationSettings()
    if (!settingsValidation.isValid) {
      return
    }
    
    const globalSettings = {
      simulationTimeStep: settingsValidation.timeStep,
      simulationDuration: settingsValidation.duration,
      integrationAlgorithm: simulationSettings.integrationAlgorithm,
      debugMath: simulationSettings.debugMath
    }

    // A 409 conflict sets saveConflict, which raises the ExternalChangeBanner
    const success = await saveModel(globalSettings)
    if (success && isOlderVersion) {
      // If we saved an older version as a new model, we should have navigated away
      // This is handled in the saveModel function
    }
  }

  const handleCanvasDrop = async (
    x: number,
    y: number,
    blockType: string,
    componentRef?: LibraryComponentDragPayload
  ) => {
    if (componentRef) {
      try {
        const res = await libraryApi.getComponent(
          componentRef.libraryId,
          componentRef.componentId,
          componentRef.ref
        )
        const resolved = res.component
        const doc = resolved.document
        const snapshot = toEmbeddedSnapshot(resolved)
        const snapshotKey = makeSnapshotKey(resolved.libraryId, resolved.componentId, resolved.commit)

        const store = useModelStore.getState()
        const currentBlocks = store.blocks
        const taken = new Set(currentBlocks.map((b) => b.name))
        const baseName = (doc.name || doc.id).replace(/[^a-zA-Z0-9_]+/g, '_') || 'Component'
        let name = baseName
        let n = 1
        while (taken.has(name)) {
          n++
          name = `${baseName}_${n}`
        }

        const inputPorts = (doc.inputPortSpecs || []).map((p) => p.name)
        const outputPorts = (doc.outputPortSpecs || []).map((p) => p.name)
        const targetType = doc.blockType || 'subsystem'

        const baseBlock = createBlock(targetType, {
          position: { x, y },
          existingBlockCount: currentBlocks.length + 1,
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
            inputPortSpecs: doc.inputPortSpecs || [],
            outputPortSpecs: doc.outputPortSpecs || [],
            parameters: JSON.parse(JSON.stringify(doc.parameters || [])),
            showEnableInput: doc.showEnableInput === true,
            showPortNames: true,
            codeGenStrategy: 'segregated_atomic',
            ...(doc.subsystemFunction ? { subsystemFunction: doc.subsystemFunction } : {}),
            ...(doc.category ? { category: doc.category } : {}),
            ...(doc.icon ? { icon: doc.icon } : {}),
            ...(doc.description ? { description: doc.description } : {}),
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
        store.addLibraryRequirement({
          id: resolved.libraryId,
          ...(resolved.repoUrl ? { repoUrl: resolved.repoUrl } : {}),
        })
        addBlock(newBlock)
        updateCurrentSheet({ blocks: [...useModelStore.getState().blocks] })
      } catch (err) {
        notifications.show({
          title: 'Failed to place component',
          message: err instanceof Error ? err.message : 'Could not load library component',
          color: 'red',
        })
      }
      return
    }

    // A model reference is a subsystem whose contents are another saved model
    const isModelRef = blockType === 'model_reference'
    // Use the unified block factory for consistent block creation
    // This handles all default parameters and special cases like subsystem sheet creation
    let newBlock = createBlock(isModelRef ? 'subsystem' : blockType, {
      position: { x, y },
      existingBlockCount: blocks.length + 1
    }) as BlockData
    if (isModelRef) {
      const taken = new Set(blocks.map(b => b.name))
      let n = 1
      while (taken.has(`ModelRef${n}`)) n++
      newBlock = {
        ...newBlock,
        name: `ModelRef${n}`,
        parameters: { ...newBlock.parameters, sheets: [], inputPorts: [], outputPorts: [], modelRef: { modelId: '', version: null } }
      }
    }

    addBlock(newBlock)
    updateCurrentSheet({ blocks: [...blocks, newBlock] })
    // Choose the model straight away
    if (isModelRef) setConfigBlock(newBlock)
  }

  const handleModelReferenceUpdate = async (parameters: Record<string, any>, opts: { dropMissingWires: boolean }) => {
    if (!configBlock) return
    const blockId = configBlock.id
    updateBlock(blockId, { parameters })
    saveCurrentSheetData()
    setIsDirty(true)
    // Load the (new) model, then take its ports; wires follow by port name
    const store = useModelStore.getState()
    await store.loadReferencedModels()
    const { removedWires } = store.applyReferencedInterfaces(opts.dropMissingWires ? blockId : undefined)
    if (removedWires > 0) {
      notifications.show({
        title: 'Wires removed',
        message: `${removedWires} wire${removedWires === 1 ? '' : 's'} used ports the referenced model no longer has.`,
        color: 'orange',
      })
    }
  }

  const handleBlockMove = (blockId: string, position: { x: number; y: number }) => {
    const blocksBefore = useModelStore.getState().blocks
    updateBlock(blockId, { position })
    // Waypoints are absolute: repair or clear those of the moved block's wires
    useModelStore.getState().repairWireRoutingAfterBlockChange(blocksBefore)
    saveCurrentSheetData()
    // Position changes should also mark as dirty
    setIsDirty(true)
  }

  // Feature 4: Handle multi-block move when dragging a selection
  // Auto-layout may resize subsystems so their ports line up with what they
  // connect to. Dimensions live in block.parameters, so merge rather than
  // replace to avoid dropping ports, sheets, or codegen settings.
  const handleBlocksResize = (resizes: Array<{ id: string; width: number; height: number }>) => {
    if (resizes.length === 0) return
    const current = useModelStore.getState().blocks
    const updates = resizes.flatMap(({ id, width, height }) => {
      const block = current.find(b => b.id === id)
      if (!block) return []
      return [{ id, updates: { parameters: { ...(block.parameters || {}), width, height } } }]
    })
    if (updates.length === 0) return
    const blocksBefore = useModelStore.getState().blocks
    updateBlocks(updates)
    useModelStore.getState().repairWireRoutingAfterBlockChange(blocksBefore)
    saveCurrentSheetData()
  }

  const handleBlocksMove = (moves: Array<{ id: string; position: { x: number; y: number } }>) => {
    console.log('[handleBlocksMove] moves:', moves)
    console.log('[handleBlocksMove] blocks before:', blocks.map(b => ({ id: b.id, pos: b.position })))

    // Use batch update to update all positions in a single state update
    const updates = moves.map(({ id, position }) => ({ id, updates: { position } }))
    const blocksBefore = useModelStore.getState().blocks
    updateBlocks(updates)
    // Waypoints are absolute: repair or clear those of the moved blocks' wires
    useModelStore.getState().repairWireRoutingAfterBlockChange(blocksBefore)

    // Check what the store has after update
    const storeBlocks = useModelStore.getState().blocks
    console.log('[handleBlocksMove] store blocks after updateBlocks:', storeBlocks.map(b => ({ id: b.id, pos: b.position })))

    saveCurrentSheetData()

    // Check sheets after save
    const sheets = useModelStore.getState().sheets
    const activeSheet = sheets.find(s => s.id === useModelStore.getState().activeSheetId)
    console.log('[handleBlocksMove] active sheet blocks after save:', activeSheet?.blocks.map(b => ({ id: b.id, pos: b.position })))
  }

  const handleBlockDelete = (blockIds: string[]) => {
    const ids = [...new Set(blockIds)].filter(id => blocks.some(b => b.id === id))
    if (ids.length === 0) return

    const confirmMessage =
      ids.length === 1
        ? `Delete block "${blocks.find(b => b.id === ids[0])!.name}" and all its connections?`
        : `Delete these ${ids.length} selected blocks and all their connections?`

    if (!window.confirm(confirmMessage)) {
      return
    }

    // Store deleteBlock also removes connected wires. Refuse deleting a
    // definition that still has subsystem references (user must resolve manually).
    const failed: string[] = []
    for (const blockId of ids) {
      const result = deleteBlock(blockId)
      if (result && result.success === false) {
        failed.push(result.error || 'Delete blocked')
      }
    }
    if (failed.length > 0) {
      notifications.show({
        title: 'Cannot delete',
        message: failed[0],
        color: 'red'
      })
    }

    if (selectedBlockId && ids.includes(selectedBlockId)) {
      setSelectedBlockId(null)
    }
    if (configBlock && ids.includes(configBlock.id)) {
      setConfigBlock(null)
    }
    clearSelection()
  }

  const handleWireCreate = (sourcePort: PortInfo, targetPort: PortInfo) => {
    // Get the source and target blocks
    const sourceBlock = blocks.find(b => b.id === sourcePort.blockId)
    const targetBlock = blocks.find(b => b.id === targetPort.blockId)
    
    if (!sourceBlock || !targetBlock) {
      console.error('Cannot create wire: source or target block not found')
      return
    }

    // Validation for No Connection blocks
    // Rule 1: If target is no_connection, source output must have no other connections
    if (targetBlock.type === 'no_connection') {
      const existingConnections = wires.filter(w =>
        w.sourceBlockId === sourcePort.blockId &&
        w.sourcePortIndex === sourcePort.portIndex
      )
      if (existingConnections.length > 0) {
        notifications.show({
          title: 'Invalid connection',
          message: `Cannot connect to No Connection block: ${sourceBlock.name} output already has other connections. Remove existing connections first.`,
          color: 'red',
          icon: <IconAlertCircle size={20} />
        })
        return
      }
    }

    // Rule 2: If source output is already connected to a no_connection block, prevent new connections
    const existingNoConnectionWire = wires.find(w =>
      w.sourceBlockId === sourcePort.blockId &&
      w.sourcePortIndex === sourcePort.portIndex &&
      blocks.find(b => b.id === w.targetBlockId)?.type === 'no_connection'
    )
    if (existingNoConnectionWire) {
      notifications.show({
        title: 'Invalid connection',
        message: `${sourceBlock.name} output is marked as "No Connection" and cannot have additional connections.`,
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      return
    }

    // Special validation for lookup blocks
    if (targetBlock.type === 'lookup_1d' || targetBlock.type === 'lookup_2d') {
      // Get the source block's output type
      const sourceType = sourceBlock.type === 'source' || sourceBlock.type === 'input_port' 
        ? sourceBlock.parameters?.dataType || 'double'
        : null // For other blocks, we'd need to run type propagation
      
      if (sourceType) {
        try {
          const parsed = parseType(sourceType)
          if (parsed.isArray) {
            // Show error message and prevent connection
            notifications.show({
              title: 'Invalid connection',
              message: `${targetBlock.name} requires scalar inputs but ${sourceBlock.name} outputs an array type: ${sourceType}`,
              color: 'red',
              icon: <IconAlertCircle size={20} />
            })
            return
          }
        } catch (error) {
          console.error('Error parsing source type:', error)
        }
      }
    }
    
    const newWire: WireData = {
      id: `wire_${Date.now()}`,
      sourceBlockId: sourcePort.blockId,
      sourcePortIndex: sourcePort.portIndex,
      targetBlockId: targetPort.blockId,
      targetPortIndex: targetPort.portIndex
    }

    addWire(newWire)
    const updatedWires = [...wires, newWire]
    updateCurrentSheet({ connections: updatedWires })
    console.log('Wire created:', newWire)

    // Update Demux block parameters when a wire connects to its input
    if (targetBlock.type === 'demux' && targetPort.portIndex === 0) {
      // Run type propagation to get the source type
      const propagationResult = propagateSignalTypes(blocks, updatedWires)
      const sourceKey = `${sourcePort.blockId}:${sourcePort.portIndex}`
      const sourceType = propagationResult.blockOutputTypes.get(sourceKey)

      if (sourceType) {
        try {
          const parsed = parseType(sourceType)
          let outputCount = 1
          let inputDimensions: number[] = [1]

          if (parsed.isMatrix && parsed.rows && parsed.cols) {
            // Matrix input: rows × cols outputs
            outputCount = parsed.rows * parsed.cols
            inputDimensions = [parsed.rows, parsed.cols]
          } else if (parsed.isArray && parsed.arraySize) {
            // Vector input: arraySize outputs
            outputCount = parsed.arraySize
            inputDimensions = [parsed.arraySize]
          }

          // Update the Demux block parameters
          if (outputCount > 1) {
            updateBlock(targetBlock.id, {
              parameters: {
                ...targetBlock.parameters,
                outputCount,
                inputDimensions
              }
            })
            console.log(`Updated Demux ${targetBlock.name}: outputCount=${outputCount}, inputDimensions=${JSON.stringify(inputDimensions)}`)
          }
        } catch (error) {
          console.error('Error parsing source type for Demux:', error)
        }
      }
    }
  }

  const handleWireDelete = (wireId: string) => {
    console.log('=== handleWireDelete called ===')
    console.log('Deleting wire:', wireId)
    console.log('Wires before delete:', wires.map(w => ({ id: w.id, source: w.sourceBlockId, target: w.targetBlockId })))

    // Check if the wire being deleted is connected to a Demux input
    const wireToDelete = wires.find(w => w.id === wireId)
    if (wireToDelete) {
      const targetBlock = blocks.find(b => b.id === wireToDelete.targetBlockId)
      if (targetBlock?.type === 'demux' && wireToDelete.targetPortIndex === 0) {
        // Reset Demux parameters to default
        updateBlock(targetBlock.id, {
          parameters: {
            ...targetBlock.parameters,
            outputCount: 1,
            inputDimensions: [1]
          }
        })
        console.log(`Reset Demux ${targetBlock.name} to single output`)
      }
    }

    deleteWire(wireId)
    setSelectedWireId(null)
    saveCurrentSheetData()
  }

  const handleSaveAs = async (newName: string) => {
    const settingsValidation = validateAndGetSimulationSettings()
    if (!settingsValidation.isValid) {
      return
    }

    const globalSettings = {
      simulationTimeStep: settingsValidation.timeStep,
      simulationDuration: settingsValidation.duration
    }

    const newModelId = await saveAsNewModel(newName, globalSettings)
    if (newModelId) {
      setShowSaveAsDialog(false)
      // Navigate to the new model (standard IDE "Save As" behavior)
      router.push(`/models/${newModelId}`)
    }
  }

  const handleExportModel = () => {
    if (!model) {
      notifications.show({
        title: 'Export failed',
        message: 'No model to export',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      return
    }
    
    // Save current sheet data first
    saveCurrentSheetData()

    // Match fixture / import format (schema 2.2 or 2.3 when component libraries are used)
    const timeStep = parseFloat(simulationSettings.timeStep)
    const duration = parseFloat(simulationSettings.duration)
    const storeState = useModelStore.getState()
    const hasLibraries =
      (storeState.libraries && storeState.libraries.length > 0) ||
      (storeState.componentSnapshots && Object.keys(storeState.componentSnapshots).length > 0)
    const exportData = {
      name: model.name,
      version: currentVersion,
      created: model.created_at,
      updated: model.updated_at,
      data: {
        version: hasLibraries ? '2.3' : '2.2',
        metadata: {
          created: new Date().toISOString(),
          description: `Exported from obliq-2 on ${new Date().toLocaleDateString()}`
        },
        sheets,
        parameters,
        dataStores: storeState.dataStores || [],
        ...(storeState.libraries && storeState.libraries.length > 0 ? { libraries: storeState.libraries } : {}),
        ...(storeState.componentSnapshots && Object.keys(storeState.componentSnapshots).length > 0
          ? { componentSnapshots: storeState.componentSnapshots }
          : {}),
        globalSettings: {
          simulationTimeStep: Number.isFinite(timeStep) ? timeStep : 0.01,
          simulationDuration: Number.isFinite(duration) ? duration : 10,
          integrationAlgorithm: simulationSettings.integrationAlgorithm || 'rk4',
          debugMath: !!simulationSettings.debugMath
        }
      }
    }
    
    // Pretty print the JSON
    const jsonString = JSON.stringify(exportData, null, 2)
    
    // Create blob and download
    const blob = new Blob([jsonString], { type: 'application/json' })
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${model.name}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)

    // The export does not carry the models this one references
    const refs = collectModelRefs(sheets)
    if (refs.length > 0) {
      const loaded = useModelStore.getState().referencedModels
      const names = [...new Set(refs.map(r => loaded[modelRefKey(r)]?.name || r.modelId))]
      notifications.show({
        title: 'Export the referenced models too',
        message: `This model references ${names.map(n => `"${n}"`).join(', ')}. ` +
          'Export and import those as well; after importing, choose them again in each Model Reference block.',
        color: 'yellow',
        autoClose: 10000
      })
    }
  }

  const handleRunSimulation = async () => {
    console.log('[handleRunSimulation] Starting. isDirty:', isDirty, 'compiledWasmData:', !!compiledWasmData, 'isCompiling:', isCompiling)

    const settingsValidation = validateAndGetSimulationSettings()
    if (!settingsValidation.isValid) {
      return
    }

    // Check if any sheet has blocks
    const totalBlocks = sheets.reduce((sum, sheet) => sum + sheet.blocks.length, 0)
    if (totalBlocks === 0) {
      notifications.show({
        title: 'Simulation failed',
        message: 'No blocks to simulate',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      return
    }

    // Save current sheet data first
    saveCurrentSheetData()

    // Validate ALL sheets together using multi-sheet validator
    const validationResult = validateMultiSheetTypeCompatibility(sheets.map(sheet => ({
      id: sheet.id,
      blocks: sheet.blocks,
      connections: sheet.connections
    })))

    const errors = validationResult.errors
    const warnings = validationResult.warnings

    // Block on errors - do not attempt WASM compilation if model has validation errors
    if (errors.length > 0) {
      const errorMessages = errors.slice(0, 5).map(e => {
        const sheetName = sheets.find(s => s.id === e.sheetId)?.name || 'Unknown Sheet'
        return `• [${sheetName}] ${e.message}`
      }).join('\n')

      notifications.show({
        title: 'This is not a valid Model so it will not be compiled',
        message: (
          <div>
            <div style={{ marginBottom: 8 }}>{errors.length} validation error{errors.length > 1 ? 's' : ''} found:</div>
            {errorMessages}
            {errors.length > 5 && <div>...and {errors.length - 5} more errors</div>}
            <div style={{ marginTop: 12, fontWeight: 500 }}>Correct the Model Validation errors and run the simulation again.</div>
            <div style={{ marginTop: 4, fontSize: '0.9em', color: '#666' }}>Use the &quot;Validate Model&quot; button to see all issues.</div>
          </div>
        ),
        color: 'red',
        icon: <IconAlertCircle size={20} />,
        autoClose: false
      })
      return
    }

    // Allow bypass for warnings
    if (warnings.length > 0) {
      const warningMessages = warnings.slice(0, 3).map(w => {
        const sheetName = sheets.find(s => s.id === w.sheetId)?.name || 'Unknown Sheet'
        return `• [${sheetName}] ${w.message}`
      }).join('\n')

      const proceed = window.confirm(
        `Found ${warnings.length} warning${warnings.length > 1 ? 's' : ''}:\n\n` +
        `${warningMessages}${warnings.length > 3 ? `\n\n...and ${warnings.length - 3} more warnings` : ''}\n\n` +
        'Continue with simulation anyway?'
      )
      if (!proceed) return
    }

    // Check if there are any blocks to simulate
    if (!hasTopLevelBlocks) {
      notifications.show({
        title: 'Nothing to simulate',
        message: 'Add blocks to your model before running a simulation',
        color: 'yellow',
        icon: <IconAlertTriangle size={20} />
      })
      return
    }

    setIsSimulating(true)
    setCompilationError(null)

    try {
      if (!model) {
        throw new Error('No model loaded')
      }

      const config = {
        timeStep: settingsValidation.timeStep,
        duration: settingsValidation.duration
      }

      let allResults: Map<string, any>
      // Assert results, and the steps actually run (fewer when an Assert stops the run)
      let assertResults: AssertResult[] = []
      const numSteps = simulationStepCount(config.duration, config.timeStep)
      let stepsRun = numSteps
      useModelStore.getState().setTestResults(null)

      // WASM execution path - always recompile before running

        // If model has unsaved changes, auto-save first
        if (isDirty) {
          console.log('[Run Simulation] Model is dirty, auto-saving before compilation')
          notifications.show({
            title: 'Saving changes...',
            message: 'Auto-saving model before compilation',
            color: 'blue',
            icon: <IconAlertCircle size={20} />,
            autoClose: 2000
          })

          const autoSaveSuccess = await saveAutoSave()
          if (!autoSaveSuccess) {
            notifications.show({
              title: 'Auto-save failed',
              message: 'Could not save changes before compilation',
              color: 'red',
              icon: <IconAlertCircle size={20} />,
              autoClose: 5000
            })
            setIsSimulating(false)
            return
          }
          console.log('[Run Simulation] Auto-save complete')
        }

        // Always compile before running - fetch fresh compilation
        console.log('[Run Simulation] Starting inline compilation')
        notifications.show({
          title: 'Compiling...',
          message: 'Compiling model to WebAssembly',
          color: 'blue',
          icon: <IconAlertCircle size={20} />,
          autoClose: 3000
        })

        let compiledWasmToUse = null;

        try {
          // Use version 0 (auto-save) if we just saved, otherwise latest version
          const versionToCompile = isDirty ? 0 : undefined
          const compileHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
          }

          const response = await fetch('/api/compile-wasm-stream', {
            method: 'POST',
            headers: compileHeaders,
            body: JSON.stringify({
              modelId: model.id,
              version: versionToCompile,
              optimizationLevel: 'O2',
              noCache: forceRecompile
            })
          })

          if (!response.ok) {
            let detail = `Compilation failed: ${response.status}`
            try {
              const errBody = await response.json()
              if (errBody?.error) detail = errBody.error
            } catch {
              /* ignore non-JSON error bodies */
            }
            throw new Error(detail)
          }

          // Read the SSE stream to get the result
          const reader = response.body?.getReader()
          const decoder = new TextDecoder()
          let wasmResult: { wasmData: string; jsData: string; metadata: any } | null = null
          let compilationError: string | null = null

          if (reader) {
            let buffer = ''
            while (true) {
              const { done, value } = await reader.read()
              if (done) break

              buffer += decoder.decode(value, { stream: true })
              const lines = buffer.split('\n')
              buffer = lines.pop() || ''

              for (const line of lines) {
                if (line.startsWith('data: ')) {
                  try {
                    const data = JSON.parse(line.substring(6))
                    if (data.wasmData && data.jsData) {
                      wasmResult = data
                    } else if (data.error) {
                      compilationError = data.error
                    }
                  } catch (e) {
                    // Ignore parse errors for progress events
                  }
                }
              }
            }
          }

          if (compilationError) {
            throw new Error(compilationError)
          }

          if (!wasmResult) {
            throw new Error('No compilation result received')
          }

          console.log('[Run Simulation] Compilation complete:', wasmResult.metadata)
          setCompiledWasmData(wasmResult)
          setCompilationTime(wasmResult.metadata.compilationTime || wasmResult.metadata.retrievalTime || 0)

          notifications.show({
            title: 'Compiled!',
            message: wasmResult.metadata.cacheHit
              ? `Loaded from cache (${wasmResult.metadata.retrievalTime || 0}ms)`
              : `Compiled in ${wasmResult.metadata.compilationTime || 0}ms`,
            color: 'green',
            icon: <IconCheck size={20} />,
            autoClose: 2000
          })

          // Use the fresh compilation result for simulation
          compiledWasmToUse = wasmResult

        } catch (error) {
          // Expected compile failures: toast only — avoid console.error (Next overlay).
          notifications.show({
            title: 'Compilation Failed',
            message: error instanceof Error ? error.message : 'Unknown error',
            color: 'red',
            icon: <IconAlertCircle size={20} />,
            autoClose: 5000
          })
          setIsSimulating(false)
          return
        }

        // Try worker-based simulation first (non-blocking)
        const useWorkerSim = useWorker && isWorkerSimulationAvailable()

        if (useWorkerSim) {
          // Worker-based simulation (recommended)
          let worker: SimulationWorkerManager | null = null

          try {
            worker = createWorkerSimulation()
            if (!worker) {
              throw new Error('Failed to create simulation worker')
            }

            setWorkerManager(worker)

            // Initialize worker with WASM module
            await worker.initialize(
              compiledWasmToUse.wasmData,
              compiledWasmToUse.jsData,
              compiledWasmToUse.metadata
            )

            // Run with progress updates
            setSimulationProgress({ step: 0, totalSteps: 0, progress: 0, time: 0 })

            const result = await worker.run(
              { timeStep: config.timeStep, duration: config.duration },
              (progress) => setSimulationProgress(progress)
            )

            if (result.wasStopped) {
              console.log('Simulation was stopped by user')
              notifications.show({
                title: 'Simulation stopped',
                message: 'Simulation was cancelled',
                color: 'yellow',
                icon: <IconAlertCircle size={20} />,
                autoClose: 3000
              })
              return
            }

            // Retrieve results
            const sampleData = await worker.getResults()
            assertResults = await worker.getAssertResults()
            stepsRun = result.totalSteps

            // Convert to UI format
            allResults = convertWasmToUIFormat(
              sampleData,
              sheets,
              config.timeStep,
              stepsRun * config.timeStep
            )

            // Cleanup
            await worker.cleanup()
            worker.terminate()
            setWorkerManager(null)
            setSimulationProgress(null)

            console.log('Worker WASM simulation completed:', {
              totalSheets: allResults.size,
              sheetsWithData: Array.from(allResults.keys()),
              collectorCount: sampleData.size,
              samplesPerCollector: Array.from(sampleData.values()).map(arr => arr.length)
            })

          } catch (error) {
            console.error('Worker simulation error:', error)
            if (worker) {
              worker.terminate()
              setWorkerManager(null)
            }
            setSimulationProgress(null)

            // Fall back to main thread WASM execution
            notifications.show({
              title: 'Worker simulation failed',
              message: 'Falling back to main thread execution',
              color: 'orange',
              icon: <IconAlertCircle size={20} />,
              autoClose: 5000
            })

            // Execute on main thread
            const wasmEngine = new WasmSimulationEngine(model.id)
            try {
              await wasmEngine.loadCompiledModule(
                compiledWasmToUse.wasmData,
                compiledWasmToUse.jsData,
                compiledWasmToUse.metadata
              )
              await wasmEngine.initialize(config.timeStep)
              stepsRun = wasmEngine.runSteps(numSteps)
              const sampleData = wasmEngine.getSampleData()
              assertResults = wasmEngine.getAssertResults()
              allResults = convertWasmToUIFormat(sampleData, sheets, config.timeStep, stepsRun * config.timeStep)
              wasmEngine.cleanup()
              wasmEngine.destroy()
            } catch (mainThreadError) {
              console.error('Main thread WASM error:', mainThreadError)
              wasmEngine.destroy()
              throw mainThreadError
            }
          }

        } else {
          // Main thread WASM execution (fallback)
          const wasmEngine = new WasmSimulationEngine(model.id)

          try {
            // Load compiled WASM module
            await wasmEngine.loadCompiledModule(
              compiledWasmToUse.wasmData,
              compiledWasmToUse.jsData,
              compiledWasmToUse.metadata
            )

            await wasmEngine.initialize(config.timeStep)

            // Run simulation (no data collection during steps)
            stepsRun = wasmEngine.runSteps(numSteps)

            // Retrieve all sample data at once from internal buffers
            const sampleData = wasmEngine.getSampleData()
            assertResults = wasmEngine.getAssertResults()

            // Convert to UI format
            allResults = convertWasmToUIFormat(
              sampleData,
              sheets,
              config.timeStep,
              stepsRun * config.timeStep
            )

            // Cleanup allocated memory
            wasmEngine.cleanup()
            wasmEngine.destroy()

            console.log('WASM simulation completed:', {
              totalSheets: allResults.size,
              sheetsWithData: Array.from(allResults.keys()),
              collectorCount: sampleData.size,
              samplesPerCollector: Array.from(sampleData.values()).map(arr => arr.length)
            })

          } catch (error) {
            console.error('WASM simulation error:', error)
            wasmEngine.destroy()
            throw error
          }
        }

      // Store ALL results globally
      setGlobalSimulationResults(allResults)

      console.log('Simulation completed for all sheets:', {
        totalSheets: allResults.size,
        sheetsWithData: Array.from(allResults.keys())
      })

      // Log summary of results for debugging
      for (const [sheetId, results] of allResults) {
        const sheet = sheets.find(s => s.id === sheetId)
        console.log(`Sheet "${sheet?.name || sheetId}":`, {
          displays: results.signalData.size,
          timePoints: results.timePoints.length
        })
      }

      const stoppedBy = findStoppingAssert(assertResults)
      if (assertResults.length > 0) {
        useModelStore.getState().setTestResults({ results: assertResults, stoppedBy, stepsRun })
      }
      const tests = summarizeAsserts(assertResults)
      if (stoppedBy) {
        notifications.show({
          title: 'Simulation stopped by an Assert',
          message: `Stopped at t = ${formatSimTime(stoppedBy.time)} s: Assert "${stoppedBy.name}" failed`,
          color: 'red',
          icon: <IconAlertCircle size={20} />,
          autoClose: 8000
        })
      } else if (tests.failed > 0 || tests.notChecked > 0) {
        notifications.show({
          title: 'Simulation completed',
          message: `Tests: ${tests.passed} passed, ${tests.failed} failed` +
            (tests.notChecked > 0 ? `, ${tests.notChecked} not checked` : ''),
          color: tests.failed > 0 ? 'red' : 'yellow',
          icon: <IconAlertCircle size={20} />,
          autoClose: 8000
        })
      } else {
        notifications.show({
          title: 'Simulation completed',
          message: assertResults.length > 0
            ? `All ${assertResults.length} tests passed`
            : 'Simulation ran successfully across all sheets',
          color: 'green',
          icon: <IconCircleCheck size={20} />
        })
      }

    } catch (error) {
      console.error('Simulation error:', error)
      setCompilationError(error instanceof Error ? error.message : 'Unknown error')
      notifications.show({
        title: 'Simulation failed',
        message: error instanceof Error ? error.message : 'Check console for details',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
    } finally {
      setIsSimulating(false)
      setIsCompiling(false)
    }
  }

  /**
   * Stop a running worker-based simulation
   */
  const handleStopSimulation = async () => {
    if (workerManager) {
      try {
        await workerManager.stop()
      } catch (error) {
        console.error('Error stopping simulation:', error)
      }
    }
  }

  const handleExportCSV = () => {
    // Post-run export must use stored SimulationResults — the WASM engine is
    // destroyed after the run and is never kept in the store.
    try {
      let csvContent: string | null = null

      if (globalSimulationResults && globalSimulationResults.size > 0) {
        csvContent = exportGlobalSimulationResultsAsCSV(
          globalSimulationResults,
          sheets.map(s => ({ id: s.id, name: s.name, blocks: s.blocks })),
          { includeLoggers: true, includeDisplays: true }
        )
      } else if (currentSheetSimulationResults) {
        csvContent = exportSimulationResultsAsCSV(
          currentSheetSimulationResults,
          blocks,
          { includeLoggers: true, includeDisplays: true }
        )
      }

      if (!csvContent) {
        notifications.show({
          title: 'Export failed',
          message:
            'No simulation data to export. Run a simulation first (results panel must show logger data).',
          color: 'red',
          icon: <IconAlertCircle size={20} />
        })
        return
      }

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${model?.name || 'simulation'}_data.csv`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)

      notifications.show({
        title: 'CSV exported',
        message: 'Logger and display time series saved as CSV.',
        color: 'green',
        icon: <IconCircleCheck size={20} />,
        autoClose: 4000
      })
    } catch (error) {
      console.error('Export error:', error)
      notifications.show({
        title: 'Export failed',
        message: 'Failed to export CSV. Check console for details.',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
    }
  }

  const handleGenerateCode = async () => {
    if (!model) {
      notifications.show({
        title: 'Code generation failed',
        message: 'No model loaded',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
      return
    }

    const settingsValidation = validateAndGetSimulationSettings()
    if (!settingsValidation.isValid) {
      return
    }

    try {
      // Save current work before generating code
      saveCurrentSheetData()

      const genHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      }

      const response = await fetch('/api/generate-code', {
        method: 'POST',
        headers: genHeaders,
        body: JSON.stringify({
          modelId: model.id,
          // Omit version for the latest so the server uses the current model file,
          // which may be newer than the latest snapshot (API/MCP edits write in place).
          version: isOlderVersion ? currentVersion : undefined
        }),
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(errorData.error || 'Code generation failed')
      }

      // Download the generated ZIP file
      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${model.name}_v${currentVersion}_library.zip`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)

      notifications.show({
        title: 'Code generated',
        message: 'C code library downloaded successfully',
        color: 'green',
        icon: <IconCircleCheck size={20} />
      })
    } catch (error) {
      console.error('Code generation error:', error)
      notifications.show({
        title: 'Code generation failed',
        message: error instanceof Error ? error.message : 'Unknown error',
        color: 'red',
        icon: <IconAlertCircle size={20} />
      })
    }
  }

  const handleBlockDoubleClick = (blockId: string) => {
    console.log('handleBlockDoubleClick called with:', blockId)
    const block = blocks.find(b => b.id === blockId)
    console.log('Block found:', block)
    
    if (!block) return
    
    // Open properties dialog for all block types that have configuration
    if (block && (
      block.type === 'input_port' ||
      block.type === 'output_port' ||
      block.type === 'source' ||
      block.type === 'scale' ||
      block.type === 'limit' ||
      block.type === 'relay' ||
      block.type === 'rate_limiter' ||
      block.type === 'quantizer' ||
      block.type === 'random_noise' ||
      block.type === 'notch_filter' ||
      block.type === 'spectrum_peaks' ||
      block.type === 'assert' ||
      block.type === 'selector' ||
      block.type === 'data_store_write' ||
      block.type === 'data_store_read' ||
      block.type === 'edge_detect' ||
      block.type === 'atmosphere' ||
      block.type === 'integrator' ||
      block.type === 'unit_delay' ||
      block.type === 'derivative' ||
      block.type === 'variable_transport_delay' ||
      block.type === 'transfer_function' ||
      block.type === 'discrete_transform' ||
      block.type === 'subsystem' ||
      block.type === 'for_iterator_subsystem' ||
      block.type === 'lookup_1d' ||
      block.type === 'lookup_2d' ||
      block.type === 'sheet_label_sink' ||
      block.type === 'sheet_label_source' ||
      block.type === 'sum' ||
      block.type === 'mux' ||
      block.type === 'demux' ||
      block.type === 'trig' ||
      block.type === 'condition' ||
      block.type === 'evaluate' ||
      block.type === 'orientation_conversion' ||
      block.type === 'units_conversion' ||
      block.type === 'comment'
    )) {
      console.log('Setting config block:', block)
      setConfigBlock(block)
    }
  }

  const handleBlockConfigUpdate = (parameters: Record<string, any>) => {
    if (configBlock) {
      console.log('[handleBlockConfigUpdate] Updating block:', configBlock.id, 'with parameters:', parameters)
      console.log('[handleBlockConfigUpdate] isDirty before update:', isDirty)
      // Keep the parameters that the canvas sets and the dialogs do not show
      // (flipped, showName, a subsystem's size and sample time)
      updateBlock(configBlock.id, { parameters: mergeDialogParameters(configBlock.type, configBlock.parameters, parameters) })
      saveCurrentSheetData()
      // updateBlock already sets isDirty, but ensure it's set
      setIsDirty(true)
      console.log('[handleBlockConfigUpdate] isDirty should now be true')
    }
  }

  const handleSimulationSettingsChange = useCallback((settings: { duration: string; timeStep: string; integrationAlgorithm?: 'euler' | 'rk4'; debugMath?: boolean }) => {
    setSimulationSettings(prev => ({
      ...prev,
      duration: settings.duration,
      timeStep: settings.timeStep,
      integrationAlgorithm: settings.integrationAlgorithm || prev.integrationAlgorithm,
      debugMath: settings.debugMath ?? prev.debugMath
    }))

    // The settings are part of the model: record them in the store (marks it dirty
    // when they change) so autosave, compile, and Save all see them. Fields still
    // being typed into an invalid value are left as they were.
    const duration = parseFloat(settings.duration)
    const timeStep = parseFloat(settings.timeStep)
    setGlobalSettings({
      ...(Number.isFinite(duration) && duration > 0 ? { simulationDuration: duration } : {}),
      ...(Number.isFinite(timeStep) && timeStep > 0 ? { simulationTimeStep: timeStep } : {}),
      ...(settings.integrationAlgorithm ? { integrationAlgorithm: settings.integrationAlgorithm } : {}),
      ...(settings.debugMath !== undefined ? { debugMath: settings.debugMath } : {})
    })
  }, [setGlobalSettings])

  // Feature 5: Clipboard handlers
  const handleCopy = useCallback(() => {
    const clipboardData = copySelection()
    if (clipboardData) {
      notifications.show({
        title: 'Copied',
        message: `${clipboardData.blocks.length} block${clipboardData.blocks.length !== 1 ? 's' : ''} copied to clipboard`,
        color: 'blue',
        autoClose: 2000,
      })
    }
  }, [copySelection])

  const handleCut = useCallback(() => {
    const clipboardData = cutSelection()
    if (clipboardData) {
      notifications.show({
        title: 'Cut',
        message: `${clipboardData.blocks.length} block${clipboardData.blocks.length !== 1 ? 's' : ''} cut to clipboard`,
        color: 'blue',
        autoClose: 2000,
      })
    } else if (useModelStore.getState().selectedBlockIds.length > 0) {
      notifications.show({
        title: 'Cut blocked',
        message:
          'Cannot cut a subsystem that still has references. Delete or retarget those references first.',
        color: 'red'
      })
    }
  }, [cutSelection])

  const runPaste = useCallback(
    (opts?: { subsystemPasteMode?: SubsystemPasteChoice }) => {
      const depCheck = checkClipboardDependencies()
      const result = pasteFromClipboard({
        importMissingParameters: !depCheck.allSatisfied,
        subsystemPasteMode: opts?.subsystemPasteMode
      })
      if (result.success) {
        notifications.show({
          title: opts?.subsystemPasteMode === 'reference' ? 'Pasted reference' : 'Pasted',
          message: `${result.pastedBlockIds.length} block${result.pastedBlockIds.length !== 1 ? 's' : ''} pasted`,
          color: 'green',
          autoClose: 2000
        })
      } else if (result.error && result.error !== 'Clipboard is empty') {
        notifications.show({
          title: 'Paste failed',
          message: result.error,
          color: 'red',
          icon: <IconAlertCircle size={20} />
        })
      }
    },
    [checkClipboardDependencies, pasteFromClipboard]
  )

  const handlePaste = useCallback(() => {
    const clip = getClipboardData()
    if (!clip || clip.blocks.length === 0) return
    const subs = clip.blocks.filter(isSubsystemLike)
    // Only subsystem blocks on clipboard → offer copy vs reference
    if (subs.length > 0 && subs.length === clip.blocks.length) {
      setSubsystemPasteNames(subs.map(s => s.name))
      setSubsystemPasteOpen(true)
      return
    }
    runPaste()
  }, [getClipboardData, runPaste])

  const handleAddSheet = () => {
    saveCurrentSheetData()
    const newSheetId = `sheet_${Date.now()}`
    const newSheet: Sheet = {
      id: newSheetId,
      name: `Sheet ${sheets.length + 1}`,
      blocks: [],
      connections: [],
      extents: {
        width: 1000,
        height: 800
      }
    }
    
    addSheet(newSheet)
    switchToSheet(newSheetId)
  }

  const isCurrentSheetInSubsystem = () => {
    // Check if the active sheet is a root sheet
    const isRootSheet = sheets.some(sheet => sheet.id === activeSheetId)
    return !isRootSheet
  }

  const handleTuneLayout = async (options: TuneLayoutOptions) => {
    // Flush the sheet on screen first: tuning reads the sheet tree, and the
    // active sheet's edits live in `blocks`/`wires` until they are written back.
    saveCurrentSheetData()
    const store = useModelStore.getState()

    // The ELK engine is asynchronous (and loads elkjs on first use)
    let result: Awaited<ReturnType<typeof tuneModelLayout>>
    try {
      result = await tuneModelLayout(store.sheets, store.activeSheetId, options)
    } catch (e) {
      notifications.show({
        title: 'Layout failed',
        message: e instanceof Error ? e.message : String(e),
        color: 'red',
      })
      return
    }
    // Do not write over an edit that the user made during the layout
    const now = useModelStore.getState()
    if (now.sheets !== store.sheets || now.blocks !== store.blocks || now.wires !== store.wires
      || now.activeSheetId !== store.activeSheetId) {
      notifications.show({
        title: 'Layout not applied',
        message: 'The model changed during the layout. Tune the layout again.',
        color: 'yellow',
      })
      return
    }
    const { sheets: tuned, summary } = result

    if (summary.sheetsAffected === 0) {
      notifications.show({
        title: 'Nothing to tune',
        message: 'No blocks in the selected scope needed adjusting.',
        color: 'gray',
      })
      return
    }

    setSheets(tuned)

    // Reload the active sheet so the canvas reflects its tuned contents.
    const findSheet = (list: any[]): any => {
      for (const sheet of list) {
        if (sheet.id === store.activeSheetId) return sheet
        for (const block of sheet.blocks || []) {
          if (isSubsystemLike(block) && Array.isArray(block.parameters?.sheets)) {
            const found = findSheet(block.parameters.sheets)
            if (found) return found
          }
        }
      }
      return null
    }
    const active = findSheet(tuned)
    if (active) {
      setBlocks(active.blocks || [])
      setWires(active.connections || [])
    }
    setIsDirty(true)

    const parts: string[] = []
    if (summary.blocksMoved) parts.push(`${summary.blocksMoved} moved`)
    if (summary.wiresRouted) parts.push(`${summary.wiresRouted} wire${summary.wiresRouted === 1 ? '' : 's'} routed`)
    if (summary.blocksResized) parts.push(`${summary.blocksResized} resized`)
    if (summary.blocksFlipped) parts.push(`${summary.blocksFlipped} flipped or unflipped`)
    if (summary.namesHidden) parts.push(`${summary.namesHidden} name${summary.namesHidden === 1 ? '' : 's'} hidden`)
    if (summary.portLabelsChanged) parts.push(`${summary.portLabelsChanged} port label${summary.portLabelsChanged === 1 ? '' : 's'} updated`)
    if (result.labelTidy) {
      const c = result.labelTidy.counts
      const kinds = [
        c['wire-to-pair'] ? `${c['wire-to-pair']} wire${c['wire-to-pair'] === 1 ? '' : 's'} replaced with Sheet Labels` : '',
        c['pair-to-wire'] ? `${c['pair-to-wire']} Sheet Label pair${c['pair-to-wire'] === 1 ? '' : 's'} replaced with wires` : '',
        c['split-source'] ? `${c['split-source']} Sheet Label Source${c['split-source'] === 1 ? '' : 's'} split` : '',
      ].filter(Boolean)
      parts.push(kinds.length ? kinds.join(', ') : 'no signal label edits')
      if (result.labelTidy.endpointFaults.length) {
        parts.push(`${result.labelTidy.endpointFaults.length} Sheet Label${result.labelTidy.endpointFaults.length === 1 ? ' is' : 's are'} not at the end of its wire`)
      }
    }
    notifications.show({
      title: 'Layout tuned',
      message: `${parts.join(', ')} across ${summary.sheetsAffected} sheet${summary.sheetsAffected === 1 ? '' : 's'}.`,
      color: 'green',
    })
  }

  const handleExportPdf = async (options: PdfExportOptions) => {
    setExportingPdf(true)
    try {
      // Persist the in-memory sheet before walking the tree, or edits to the
      // active sheet would be missing from the export.
      saveCurrentSheetData()
      const currentSheets = useModelStore.getState().sheets

      const plan = planModelPdf(currentSheets, options, activeSheetId)
      if (plan.sheets.length === 0) {
        notifications.show({
          title: 'Nothing to export',
          message: 'The selected scope contains no sheets.',
          color: 'yellow',
        })
        return
      }

      // The same render path as `npm run obliq:pdf` (src/lib/export/modelPdf.ts):
      // wire types from propagation over the whole model, and the Signal
      // Display plots of the last run when the dialog asks for them.
      const bytes = await renderModelPdf(plan, {
        sheets: currentSheets,
        modelName: model?.name || 'Untitled Model',
        options,
        printedAt: new Date(),
        rasterizeGlyph: createGlyphRasterizer(),
        simulationResults: globalSimulationResults ?? undefined,
      })

      downloadPdf(bytes, options.fileName)
      setShowExportPdfDialog(false)
      notifications.show({
        title: 'PDF exported',
        message: `${plan.sheets.length} sheet${plan.sheets.length === 1 ? '' : 's'} written to ${options.fileName}`,
        color: 'green',
      })
    } catch (err) {
      console.error('PDF export failed:', err)
      notifications.show({
        title: 'PDF export failed',
        message: err instanceof Error ? err.message : 'Unknown error',
        color: 'red',
      })
    } finally {
      setExportingPdf(false)
    }
  }

  const getParentSheetIdForCurrent = () => {
    if (isCurrentSheetInSubsystem()) {
      const { getParentSheetId } = useModelStore.getState()
      return getParentSheetId(activeSheetId)
    }
    return null
  }

  const handleNavigateToParent = () => {
    const parentId = getParentSheetIdForCurrent()
    if (parentId) {
      switchToSheet(parentId)
    }
  }

  if (!loading && !user) {
    return (
      <Center h="100vh">
        <Text c="red">{sessionError || 'Could not start local session'}</Text>
      </Center>
    )
  }

  if (loading || !user) {
    return (
      <Center h="100vh">
        <Loader size="lg" />
      </Center>
    )
  }

  // A save conflict keeps the editor open (with the user's edits) and shows the error in the header
  if (error && !saveConflict) {
    return (
      <Center h="100vh">
        <Stack align="center">
          <Title order={2}>Error</Title>
          <Text c="dimmed" mb="md">{error}</Text>
          <Button component={Link} href="/models" leftSection={<IconArrowLeft size={16} />}>
            Back to Models
          </Button>
        </Stack>
      </Center>
    )
  }

  if (modelLoading) {
    return (
      <Center h="100vh">
        <Stack align="center">
          <Loader size="lg" />
          <Text>Loading model...</Text>
        </Stack>
      </Center>
    )
  }

  if (!model) {
    return (
      <Center h="100vh">
        <Stack align="center">
          <Title order={2}>Model Not Found</Title>
          <Button component={Link} href="/models" leftSection={<IconArrowLeft size={16} />}>
            Back to Models
          </Button>
        </Stack>
      </Center>
    )
  }

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: 290, breakpoint: 'sm' }}
      aside={{ width: 400, breakpoint: 'md' }}
    >
      <AppShell.Header>
        {/* One row that never wraps: the title truncates and secondary actions live in menus. */}
        <Group h="100%" px="md" justify="space-between" wrap="nowrap" gap="md">
          <Group gap="sm" wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
            <Tooltip label="Back to Models" disabled={!compactHeader}>
              <Anchor component={Link} href="/models" c="blue" style={{ flexShrink: 0 }}>
                <Group gap={4} wrap="nowrap">
                  <IconArrowLeft size={16} />
                  {!compactHeader && <Text size="sm">Models</Text>}
                </Group>
              </Anchor>
            </Tooltip>
            <Tooltip label={model.name} openDelay={400}>
              <Title order={3} lineClamp={1} style={{ minWidth: 0, wordBreak: 'break-all' }}>
                {model.name}
              </Title>
            </Tooltip>
            {isOlderVersion && (
              <Badge color="yellow" variant="filled" style={{ flexShrink: 0 }}>
                Version {currentVersion} of {model.latest_version}
              </Badge>
            )}
            {error && !saveConflict && (
              <Tooltip label={error} multiline maw={400}>
                <Badge color="red" variant="filled" maw={260} style={{ flexShrink: 1, minWidth: 60 }}>
                  {error}
                </Badge>
              </Tooltip>
            )}
          </Group>

          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <AutoSaveStatusIndicator compact={compactHeader} />

            {(getWasmPreference() || compilationTime !== null) && (
              <Tooltip
                label={[
                  getWasmPreference() ? 'WebAssembly acceleration enabled' : null,
                  compilationTime !== null ? `Last compilation: ${compilationTime}ms` : null
                ].filter(Boolean).join(' · ')}
              >
                <Badge variant="light" color="blue" leftSection={compilationTime !== null ? <IconClock size={12} /> : '⚡'}>
                  {compilationTime !== null ? `${compilationTime}ms` : 'WASM'}
                </Badge>
              </Tooltip>
            )}

            {/* Save split button: Save, with Save as… in the dropdown */}
            <Group gap={0} wrap="nowrap">
              <Button
                onClick={handleSave}
                loading={saving}
                leftSection={<IconDeviceFloppy size={16} />}
                color="green"
                style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
              >
                {isOlderVersion ? 'Save as New Model' : 'Save'}
              </Button>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon
                    color="green"
                    variant="filled"
                    size={36}
                    aria-label="More save options"
                    style={{
                      borderTopLeftRadius: 0,
                      borderBottomLeftRadius: 0,
                      borderLeft: '1px solid var(--mantine-color-green-8)'
                    }}
                  >
                    <IconChevronDown size={16} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<IconCopy size={16} />} onClick={() => setShowSaveAsDialog(true)}>
                    Save as…
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Group>

            <ModelValidationButton
              blocks={blocks}
              wires={wires}
              label="Validate"
              iconOnly={compactHeader}
              showSummaryBadges={false}
              onNavigate={(item) => {
                // Switch sheets first if the item lives on a different one.
                if (item.sheetId && item.sheetId !== activeSheetId) {
                  switchToSheet(item.sheetId)
                }
                // Apply selection so the block/wire is highlighted.
                if (item.wireId) {
                  setSelectedWireId(item.wireId)
                } else if (item.blockId) {
                  setSelectedBlockId(item.blockId)
                }
                // Push a focus request; canvas will pan (preserving zoom).
                requestFocus({
                  blockId: item.blockId,
                  wireId: item.wireId,
                  sheetId: item.sheetId,
                })
              }}
            />

            {compactHeader ? (
              <Tooltip label="Parameters">
                <ActionIcon
                  onClick={() => setShowParametersDialog(true)}
                  variant="outline"
                  color="blue"
                  size={36}
                  aria-label="Parameters"
                >
                  <IconSettings size={16} />
                </ActionIcon>
              </Tooltip>
            ) : (
              <Button
                onClick={() => setShowParametersDialog(true)}
                leftSection={<IconSettings size={16} />}
                variant="outline"
                color="blue"
              >
                Parameters
              </Button>
            )}

            {/* Run/Stop Simulation buttons with progress indicator */}
            {isSimulating && simulationProgress && workerManager ? (
              <Button
                onClick={handleStopSimulation}
                color="red"
                leftSection={<IconPlayerStop size={16} />}
              >
                Stop ({simulationProgress.progress.toFixed(0)}%)
              </Button>
            ) : (
              <Button
                onClick={handleRunSimulation}
                loading={isSimulating || isCompiling}
                leftSection={<IconPlayerPlay size={16} />}
              >
                {isCompiling ? 'Compiling...' : isSimulating ? 'Running...' : compactHeader ? 'Run' : 'Run Simulation'}
              </Button>
            )}

            {/* Assert results of the last run (hidden when the model has no Asserts) */}
            <TestResultsButton
              iconOnly={compactHeader}
              onNavigate={({ blockId, sheetId }) => {
                if (sheetId && sheetId !== activeSheetId) {
                  switchToSheet(sheetId)
                }
                setSelectedBlockId(blockId)
                requestFocus({ blockId, sheetId })
              }}
            />

            <Menu position="bottom-end" withinPortal>
              <Menu.Target>
                <Button
                  color="violet"
                  leftSection={<IconFileExport size={16} />}
                  rightSection={<IconChevronDown size={14} />}
                >
                  Export
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item leftSection={<IconCode size={16} />} onClick={handleGenerateCode}>
                  Generate Code (C library)
                </Menu.Item>
                <Menu.Item leftSection={<IconFileExport size={16} />} onClick={handleExportModel}>
                  Export model JSON
                </Menu.Item>
                <Menu.Item leftSection={<IconFileTypePdf size={16} />} onClick={() => setShowExportPdfDialog(true)}>
                  Export as PDF…
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar>
        <BlockLibrarySidebar />
      </AppShell.Navbar>

      <AppShell.Main>
        <Box h="100vh" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {externalChange && (
            <ExternalChangeBanner
              kind={externalChange}
              filePath={model.storage_kind === 'linked' ? model.file_path : null}
              busy={resolvingExternal || saving}
              onReload={() => reloadFromDisk(false)}
              onOverwrite={handleOverwriteWithMine}
              onSaveAs={() => setShowSaveAsDialog(true)}
            />
          )}
          {missingLibraries.length > 0 && (
            <Alert color="violet" icon={<IconInfoCircle size={16} />} py="xs" radius={0}>
              <Group justify="space-between" wrap="wrap" gap="xs">
                <Text size="xs">
                  This model uses component {missingLibraries.length === 1 ? 'library' : 'libraries'}{' '}
                  <strong>{missingLibraries.map((l) => l.id).join(', ')}</strong> not installed locally. Simulation still works from embedded snapshots.
                </Text>
                <Group gap="xs">
                  {missingLibraries.map((req) =>
                    req.repoUrl ? (
                      <Button
                        key={req.id}
                        size="compact-xs"
                        variant="light"
                        color="violet"
                        loading={cloningLibraryId === req.id}
                        onClick={() => handleCloneMissingLibrary(req)}
                      >
                        Clone {req.id}
                      </Button>
                    ) : null
                  )}
                  <Button
                    component={Link}
                    href="/libraries"
                    size="compact-xs"
                    variant="subtle"
                    color="violet"
                  >
                    Open Library Manager
                  </Button>
                </Group>
              </Group>
            </Alert>
          )}
          {/* Sheet Tabs */}
          <SheetTabs
            sheets={sheets}
            activeSheetId={activeSheetId}
            onSheetChange={switchToSheet}
            onAddSheet={handleAddSheet}
            onRenameSheet={renameSheet}
            onDeleteSheet={deleteSheet}
            isInSubsystem={isCurrentSheetInSubsystem()}
            parentSheetId={getParentSheetIdForCurrent()}
            onNavigateToParent={handleNavigateToParent}
          />

          {/* Breadcrumbs */}
          <SheetBreadcrumbs
            breadcrumbs={getSheetPath(sheets, activeSheetId)}
            onNavigate={switchToSheet}
          />

          {/* Canvas Area */}
          <Box className="canvas-container" style={{ flex: 1, position: 'relative', minHeight: 0 }}>
            <CanvasReactFlow
              blocks={blocks}
              wires={wires}
              selectedBlockId={selectedBlockId}
              selectedBlockIds={selectedBlockIds}
              selectedWireId={selectedWireId}
              selectedWireIds={selectedWireIds}
              onDrop={handleCanvasDrop}
              onBlockMove={handleBlockMove}
              onBlocksMove={handleBlocksMove}
              onBlocksResize={handleBlocksResize}
              onTuneLayout={handleTuneLayout}
              insideSubsystem={isCurrentSheetInSubsystem()}
              onBlockSelect={setSelectedBlockId}
              onBlocksSelect={setSelectedBlocks}
              onBlockDoubleClick={handleBlockDoubleClick}
              onBlockDelete={handleBlockDelete}
              onExtractToLibrary={(blockId) => setExtractBlockId(blockId)}
              onPeekLibraryComponent={(blockId) => setPeekBlockId(blockId)}
              onWireCreate={handleWireCreate}
              onWireSelect={setSelectedWireId}
              onWireDelete={handleWireDelete}
              onWireRoutingChange={(wireId, routing) => {
                updateWireRouting(wireId, routing)
                saveCurrentSheetData()
              }}
              onSheetNavigate={switchToSheet}
              onClearSelection={clearSelection}
              onCopy={handleCopy}
              onCut={handleCut}
              onPaste={handlePaste}
              onBlockRename={(blockId, newName) => {
                const result = renameBlock(blockId, newName)
                if (result.success) {
                  saveCurrentSheetData()
                }
                return result
              }}
            />
          </Box>
        </Box>
      </AppShell.Main>

      <AppShell.Aside p="md">
        <Stack h="100%" gap="md">
          <Paper p="sm" withBorder>
            <Group justify="space-between" mb="xs">
              <Text fw={600}>Properties</Text>
              <Badge variant="light" color="gray">
                {sheets.find(s => s.id === activeSheetId)?.name || 'Unknown'}
              </Badge>
            </Group>
            {isOlderVersion && (
              <Alert color="yellow" variant="light" mt="xs">
                <Text size="sm">
                  Viewing older version - changes will create new model
                </Text>
              </Alert>
            )}
          </Paper>

          {/* Simulation Settings Panel */}
          <SimulationSettingsPanel
            // The panel copies its initial values once; remount it whenever the
            // editor content is (re)loaded so it shows the loaded settings.
            key={`${currentVersion}:${fileHash ?? 'snapshot'}`}
            initialDuration={parseFloat(simulationSettings.duration) || 10.0}
            initialTimeStep={parseFloat(simulationSettings.timeStep) || 0.01}
            initialIntegrationAlgorithm={simulationSettings.integrationAlgorithm}
            initialDebugMath={simulationSettings.debugMath}
            onChange={handleSimulationSettingsChange}
            useWorker={useWorker}
            onWorkerChange={setUseWorker}
            workerAvailable={isWorkerSimulationAvailable()}
            forceRecompile={forceRecompile}
            onForceRecompileChange={setForceRecompile}
          />

          {/* WASM Compilation Progress - for background pre-warming only */}
          {isCompiling && model && (
            <CompilationProgress
              modelId={model.id}
              optimizationLevel="O2"
              onComplete={(result) => {
                console.log('[Pre-warming] Compilation complete:', result)
                setCompilationTime(result.metadata.compilationTime || result.metadata.retrievalTime || 0)
                setCompiledWasmData(result)
                setIsCompiling(false)

                // Show subtle notification for background pre-warming
                notifications.show({
                  title: 'WASM Ready',
                  message: result.metadata.cacheHit
                    ? `Loaded from cache (${result.metadata.retrievalTime || 0}ms)`
                    : `Compiled in ${result.metadata.compilationTime || 0}ms`,
                  color: 'green',
                  icon: <IconCheck size={20} />,
                  autoClose: 3000
                })
              }}
              onError={(error, details) => {
                // Expected model compile failures are shown via WasmErrorDisplay +
                // toast — do not console.error (Next.js surfaces that as a noisy overlay).
                setCompilationError(error)
                setCompilationErrorDetails(details || null)
                setIsCompiling(false)

                notifications.show({
                  title: 'WASM Compilation Failed',
                  message: 'Check your model',
                  color: 'orange',
                  icon: <IconAlertCircle size={20} />,
                  autoClose: 5000
                })
              }}
            />
          )}

          {/* WASM Compilation Error */}
          {compilationError && !isCompiling && (
            <WasmErrorDisplay
              error={compilationError}
              details={compilationErrorDetails || undefined}
              onDismiss={() => {
                setCompilationError(null)
                setCompilationErrorDetails(null)
              }}
            />
          )}

          <ScrollArea style={{ flex: 1 }} offsetScrollbars>
            {currentSheetSimulationResults ? (
              <Stack gap="md" p="md">
                <Text fw={600}>Simulation Results</Text>
                <Stack gap="xs">
                  <Text size="sm" c="dimmed">
                    Duration: {currentSheetSimulationResults.finalTime.toFixed(2)}s
                  </Text>
                  <Text size="sm" c="dimmed">
                    Time Points: {currentSheetSimulationResults.timePoints.length}
                  </Text>
                  <Text size="sm" c="dimmed">
                    Display Blocks: {currentSheetSimulationResults.signalData.size}
                  </Text>
                  <Text size="xs" c="dimmed">
                    Sheet: {sheets.find(s => s.id === activeSheetId)?.name}
                  </Text>
                </Stack>
                
                <Divider />
                
                {/* Display Signal Charts */}
                {Array.from(currentSheetSimulationResults.signalData.entries()).map(([blockId, data]: [string, any[]]) => {
                  const block = blocks.find(b => b.id === blockId && b.type === 'signal_display')
                  if (!block) return null
                  
                  // The result arrays keep their identity between renders, so the
                  // plot is only rebuilt when a run produces new results
                  return (
                    <Box key={blockId}>
                      <SignalDisplay
                        block={block}
                        timePoints={currentSheetSimulationResults.timePoints}
                        values={data}
                        isRunning={false}
                      />
                    </Box>
                  )
                })}
                
                {/* Logger Block Data Summary */}
                {Array.from(currentSheetSimulationResults.signalData.entries()).map(([blockId, data]: [string, any[]]) => {
                  const block = blocks.find(b => b.id === blockId && b.type === 'signal_logger')
                  if (!block) return null
                  
                  // Get the last value for display
                  const lastValue = data[data.length - 1]
                  const displayValue = (() => {
                    if (typeof lastValue === 'number') {
                      return lastValue.toFixed(3)
                    } else if (typeof lastValue === 'boolean') {
                      return lastValue.toString()
                    } else if (Array.isArray(lastValue)) {
                      return `[${lastValue.map((v: any) => 
                        typeof v === 'number' ? v.toFixed(3) : v
                      ).join(', ')}]`
                    }
                    return 'N/A'
                  })()
                  
                  // Calculate min/max only for numeric data
                  const numericData = data.filter((d: any) => typeof d === 'number') as number[]
                  const minValue = numericData.length > 0 ? Math.min(...numericData).toFixed(3) : 'N/A'
                  const maxValue = numericData.length > 0 ? Math.max(...numericData).toFixed(3) : 'N/A'
                  
                  return (
                    <Paper key={blockId} p="sm" withBorder>
                      <Text fw={600} size="sm" mb="xs">{block.name} (Logger)</Text>
                      <Stack gap={4}>
                        <Text size="xs" c="dimmed">Final value: {displayValue}</Text>
                        <Text size="xs" c="dimmed">Samples: {data.length}</Text>
                        <Text size="xs" c="dimmed">Min: {minValue}</Text>
                        <Text size="xs" c="dimmed">Max: {maxValue}</Text>
                      </Stack>
                    </Paper>
                  )
                })}

                {/* Output Port Values */}
                {outputPortValues && outputPortValues.size > 0 && (
                  <>
                    <Text fw={600} mt="md">Output Port Values</Text>
                    {Array.from(outputPortValues.entries()).map(([portName, value]) => {
                      const displayValue = (() => {
                        if (typeof value === 'number') {
                          return value.toFixed(3)
                        } else if (typeof value === 'boolean') {
                          return value.toString()
                        } else if (Array.isArray(value)) {
                          return `[${value.map((v: any) => 
                            typeof v === 'number' ? v.toFixed(3) : v
                          ).join(', ')}]`
                        }
                        return 'N/A'
                      })()
                      
                      return (
                        <Paper key={portName} p="sm" withBorder bg="yellow.1">
                          <Text size="sm" fw={600} c="yellow.9">{portName}</Text>
                          <Text size="lg" fw="mono" c="yellow.9">{displayValue}</Text>
                        </Paper>
                      )
                    })}
                  </>
                )}

                {/* CSV Export Button */}
                {Array.from(currentSheetSimulationResults.signalData.entries()).some(([blockId]: [string, any]) => 
                  blocks.find(b => b.id === blockId && b.type === 'signal_logger')
                ) && (
                  <Button
                    onClick={handleExportCSV}
                    fullWidth
                    color="green"
                    leftSection={<IconDownload size={16} />}
                  >
                    Export Logger Data as CSV
                  </Button>
                )}
                
                {/* Show note if other sheets have results */}
                {globalSimulationResults && globalSimulationResults.size > 1 && (
                  <Alert color="blue" variant="light">
                    <Text size="sm">
                      Simulation data available for {globalSimulationResults.size} sheets. 
                      Switch sheets to view their results.
                    </Text>
                  </Alert>
                )}
              </Stack>
            ) : (
              <Text size="sm" c="dimmed">
                Run simulation to see signal displays and results
              </Text>
            )}
          </ScrollArea>
        </Stack>
      </AppShell.Aside>

      <SubsystemPasteDialog
        opened={subsystemPasteOpen}
        subsystemNames={subsystemPasteNames}
        onCancel={() => setSubsystemPasteOpen(false)}
        onConfirm={(mode) => {
          setSubsystemPasteOpen(false)
          runPaste({ subsystemPasteMode: mode })
        }}
      />

      {showSaveAsDialog && (
        <SaveAsDialog
          currentName={model.name}
          onSave={handleSaveAs}
          onClose={() => setShowSaveAsDialog(false)}
        />
      )}

      {showExportPdfDialog && (
        <ExportPdfDialog
          opened={showExportPdfDialog}
          modelName={model.name}
          defaultFileName={defaultPdfFileName(model.name)}
          insideSubsystem={isCurrentSheetInSubsystem()}
          hasPlotResults={!!globalSimulationResults && [...globalSimulationResults.values()].some(r => r.signalData.size > 0)}
          exporting={exportingPdf}
          onClose={() => setShowExportPdfDialog(false)}
          onExport={handleExportPdf}
        />
      )}

      <ModelParametersDialog
        opened={showParametersDialog}
        onClose={() => setShowParametersDialog(false)}
        disabled={isSimulating}
      />

      {/* Add Auto-save Recovery Dialog */}
      {showAutoSaveDialog && model && autoSaveInfo && (
        <AutoSaveRecoveryDialog
          modelName={model.name}
          autoSaveDate={autoSaveInfo.autoSaveDate}
          lastSavedVersion={autoSaveInfo.lastSavedVersion}
          lastSavedDate={autoSaveInfo.lastSavedDate}
          onRecover={handleRecoverAutoSave}
          onDiscard={handleDiscardAutoSave}
        />
      )}

      {/* Configuration Modals */}
      {configBlock && (
        <>
          {configBlock.type === 'condition' && (
            <ConditionConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}

          {configBlock.type === 'evaluate' && (
            <EvaluateConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {(configBlock.type === 'input_port' || configBlock.type === 'output_port') && (
            <InputPortConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'source' && (
            <SourceConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'sum' && (
            <SumConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'scale' && (
            <ScaleConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'limit' && (
            <LimitConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'relay' && (
            <RelayConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'rate_limiter' && (
            <RateLimiterConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'quantizer' && (
            <QuantizerConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'notch_filter' && (
            <NotchFilterConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'spectrum_peaks' && (
            <SpectrumPeaksConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'random_noise' && (
            <RandomNoiseConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'assert' && (
            <AssertConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'selector' && (
            <SelectorConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'data_store_write' && (
            <DataStoreWriteConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'data_store_read' && (
            <DataStoreReadConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'edge_detect' && (
            <EdgeDetectConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'atmosphere' && (
            <AtmosphereConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'integrator' && (
            <IntegratorConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'unit_delay' && (
            <UnitDelayConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'orientation_conversion' && (
            <OrientationConversionConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'units_conversion' && (
            <UnitsConversionConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'transfer_function' && (
            <TransferFunctionConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'discrete_transform' && (
            <DiscreteTransformConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'subsystem' && isModelReference(configBlock) && (
            <ModelReferenceConfig
              block={configBlock}
              currentModelId={model?.id}
              connectedPorts={{
                inputs: wires.filter(w => w.targetBlockId === configBlock.id).map(w => w.targetPortIndex),
                outputs: wires.filter(w => w.sourceBlockId === configBlock.id).map(w => w.sourcePortIndex),
              }}
              sheetBlocks={blocks}
              sheetWires={wires}
              onUpdate={handleModelReferenceUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {isSubsystemLike(configBlock) && isLibraryComponentRef(configBlock) && (
            <ComponentReferenceConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
              onPeekInside={(blockId) => setPeekBlockId(blockId)}
            />
          )}
          {isSubsystemLike(configBlock) && !isModelReference(configBlock) && !isLibraryComponentRef(configBlock) && (
            <SubsystemConfig
              block={configBlock}
              availableSheets={sheets.filter(s => s.id !== activeSheetId)}
              allBlocks={blocks}
              allWires={wires}
              onUpdate={handleBlockConfigUpdate}
              onRename={(newName) => renameBlock(configBlock.id, newName)}
              onClose={() => setConfigBlock(null)}
              onSyncReferences={(definitionId) => syncSubsystemReferences(definitionId)}
              onOpenDefinition={(definitionId) => {
                const def = blocks.find(b => b.id === definitionId)
                if (def) setConfigBlock(def)
              }}
              onSheetNavigate={(sheetId) => {
                switchToSheet(sheetId)
                setConfigBlock(null)
              }}
            />
          )}
          {configBlock.type === 'derivative' && (
            <DerivativeConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'variable_transport_delay' && (
            <VariableTransportDelayConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'lookup_1d' && (
            <Lookup1DConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'lookup_2d' && (
            <Lookup2DConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'mux' && (
            <MuxConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'demux' && (
            <DemuxConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
          {configBlock.type === 'sheet_label_sink' && (
            <SheetLabelSinkConfig
              block={configBlock}
              blocks={blocks}  // Current sheet blocks
              allSheetsBlocks={sheets.flatMap(sheet => sheet.blocks)}  // All top-level sheet blocks
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}

          {configBlock.type === 'sheet_label_source' && (
            <SheetLabelSourceConfig
              block={configBlock}
              blocks={blocks}  // Current sheet blocks  
              allSheetsBlocks={sheets.flatMap(sheet => sheet.blocks)}  // All top-level sheet blocks
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}

          {configBlock.type === 'trig' && (
            <TrigConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}

          {configBlock.type === 'comment' && (
            <CommentConfig
              block={configBlock}
              onUpdate={handleBlockConfigUpdate}
              onClose={() => setConfigBlock(null)}
            />
          )}
        </>
      )}

      {/* Read-only Peek Inside modal for library component snapshots */}
      {peekBlockId && (() => {
        const target = blocks.find((b) => b.id === peekBlockId)
        return target ? (
          <ComponentPeekModal
            block={target}
            onClose={() => setPeekBlockId(null)}
          />
        ) : null
      })()}

      {/* Extract Subsystem to Library Component wizard */}
      {extractBlockId && (() => {
        const target = blocks.find((b) => b.id === extractBlockId)
        return target ? (
          <ExtractComponentModal
            block={target}
            onClose={() => setExtractBlockId(null)}
          />
        ) : null
      })()}
    </AppShell>
  )
}
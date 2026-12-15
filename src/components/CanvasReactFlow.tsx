// components/CanvasReactFlow.tsx - Updated to handle enable port connections

'use client'

import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import ReactFlow, {
  ReactFlowProvider,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  Controls,
  Background,
  BackgroundVariant,
  Connection,
  Edge,
  Node,
  NodeDragHandler,
  OnConnect,
  OnEdgesChange,
  OnNodesChange,
  OnSelectionChangeFunc,
  Panel,
  useStoreApi,
  MarkerType,
  useViewport,
  SelectionMode,
} from 'reactflow'
import 'reactflow/dist/style.css'
import { useComputedColorScheme } from '@mantine/core'
import SheetOverview from './SheetOverview'

import BlockNode, { nodeTypes, blockDataToNode, wireDataToEdge, BlockNodeData } from './BlockNode'
import { edgeTypes, createCustomEdge, updateEdgeData, CustomEdgeData, CustomEdgeWrapper } from './CustomEdge'
import { BlockData, PortInfo } from './BlockNode'
import { WireData } from './Wire'
import { validateConnection, detectAlgebraicLoop } from '@/lib/connectionValidation'
import { propagateSignalTypesMultiSheet } from '@/lib/signalTypePropagation'
import { useModelStore } from '@/lib/modelStore'
import { validateWireConnection, TypeCompatibilityError } from '@/lib/typeCompatibilityValidator'
import BlockContextMenu from './BlockContextMenu'
import type { LibraryComponentDragPayload } from './BlockLibrarySidebar'
import WireContextMenu from './WireContextMenu'
import PaneContextMenu from './PaneContextMenu'
import TuneLayoutDialog from './TuneLayoutDialog'
import { expandNetViaSheetLabels } from '@/lib/sheetLabelUtils'
import { countSheetsInScope, type TuneLayoutOptions, type TuneScope } from '@/lib/layout/tuneModelLayout'
import { computeWireDecorations, sheetDecorationWires, wireLineCount } from '@/lib/wireDecorations'

interface CanvasReactFlowProps {
  blocks?: BlockData[]
  wires?: WireData[]
  selectedBlockId?: string | null
  selectedBlockIds?: string[]  // Feature 4: Multiple block selection
  selectedWireId?: string | null
  selectedWireIds?: string[]   // Feature 4: Connections between selected blocks
  sheets?: Array<{ id: string; name: string }>
  onDrop?: (x: number, y: number, blockType: string, componentRef?: LibraryComponentDragPayload) => void
  onBlockMove?: (id: string, position: { x: number; y: number }) => void
  onBlocksMove?: (moves: Array<{ id: string; position: { x: number; y: number } }>) => void  // Feature 4: Multi-block move
  onBlocksResize?: (resizes: Array<{ id: string; width: number; height: number }>) => void   // Auto-layout subsystem resizing
  /** Tune Model Layout dialog. The dialog shows work in progress until the returned promise settles. */
  onTuneLayout?: (options: TuneLayoutOptions) => void | Promise<void>
  /** True when the active sheet sits inside a subsystem. */
  insideSubsystem?: boolean
  /** Read-only preview mode (disables editing, keyboard shortcuts, and parent store mutations). */
  readOnly?: boolean
  /** Optional explicit sheets for multi-sheet signal type propagation (used in read-only previews). */
  propagationSheets?: Array<{ blocks: BlockData[]; connections: WireData[] }>
  onBlockSelect?: (id: string | null) => void
  onBlocksSelect?: (ids: string[]) => void  // Feature 4: Multi-selection callback
  onBlockDoubleClick?: (id: string) => void
  /** Delete one or more blocks (e.g. Delete key on a multi-selection). */
  onBlockDelete?: (ids: string[]) => void
  onWireCreate?: (sourcePort: PortInfo, targetPort: PortInfo) => void
  onWireSelect?: (wireId: string | null) => void
  onWireDelete?: (wireId: string) => void
  onWireRoutingChange?: (wireId: string, routing: { midpointOffset?: number; waypoints?: { x: number; y: number }[] } | undefined) => void
  onSheetNavigate?: (sheetId: string) => void
  onClearSelection?: () => void  // Feature 4: Clear selection callback
  // Feature 5: Clipboard callbacks
  onCopy?: () => void
  onCut?: () => void
  onPaste?: (position?: { x: number; y: number }) => void
  // Feature 7: Block rename callback
  onBlockRename?: (blockId: string, newName: string) => { success: boolean; error?: string }
  /** Extract a local subsystem into a reusable library component. */
  onExtractToLibrary?: (blockId: string) => void
  /** Peek inside a library component's snapshot (read-only). */
  onPeekLibraryComponent?: (blockId: string) => void
}

// Context menu state type
type ContextMenu = {
  nodeId: string
  top?: number
  left?: number
  right?: number
  bottom?: number
}

// Wire context menu state type
type WireContextMenu = {
  wireId: string
  top?: number
  left?: number
  right?: number
  bottom?: number
}

// Pane (empty canvas) context menu state type
type PaneContextMenuState = {
  top?: number
  left?: number
  right?: number
  bottom?: number
}

// A highlighted "net" spans one or more source ports on the current sheet,
// including ports reached transitively via Sheet Label sink/source pairs.
// `originWireId` remembers which wire opened the highlight so re-clicking
// that same wire toggles it off.
type HighlightedNet = {
  originWireId: string
  sourcePorts: Set<string>  // keys of the form `${blockId}:${portIndex}`
} | null

// Stable empty defaults so omitted optional array props do not allocate a new
// reference on every render and re-trigger sync effects in an infinite loop.
const EMPTY_BLOCKS: BlockData[] = []
const EMPTY_WIRES: WireData[] = []
const EMPTY_STRING_IDS: string[] = []
const EMPTY_SHEETS: Array<{ id: string; name: string }> = []

// Inner component that has access to ReactFlow instance
function CanvasReactFlowInner({
  blocks = EMPTY_BLOCKS,
  wires = EMPTY_WIRES,
  selectedBlockId = null,
  selectedBlockIds = EMPTY_STRING_IDS,  // Feature 4
  selectedWireId = null,
  selectedWireIds = EMPTY_STRING_IDS,   // Feature 4
  sheets = EMPTY_SHEETS,
  onDrop,
  onBlockMove,
  onBlocksMove,           // Feature 4: Multi-block move
  onBlocksResize,         // Auto-layout subsystem resizing
  onTuneLayout,
  insideSubsystem = false,
  readOnly = false,
  propagationSheets,
  onBlockSelect,
  onBlocksSelect,         // Feature 4
  onBlockDoubleClick,
  onBlockDelete,
  onWireCreate,
  onWireSelect,
  onWireDelete,
  onWireRoutingChange,
  onSheetNavigate,
  onClearSelection,       // Feature 4
  onCopy,                 // Feature 5
  onCut,                  // Feature 5
  onPaste,                // Feature 5
  onBlockRename,          // Feature 7
  onExtractToLibrary,
  onPeekLibraryComponent,
}: CanvasReactFlowProps) {
  const reactFlowWrapper = useRef<HTMLDivElement>(null)
  const { project, getNode, setCenter, getZoom } = useReactFlow()
  const store = useStoreApi()
  const viewport = useViewport()
  const [connectionError, setConnectionError] = useState<string | null>(null)

  // Get color scheme from Mantine for ReactFlow theming
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })

  // Get all sheets and embedded component snapshots from model store for multi-sheet type propagation
  const modelSheets = useModelStore(state => state.sheets)
  const activeSheetId = useModelStore(state => state.activeSheetId)
  const modelComponentSnapshots = useModelStore(state => state.componentSnapshots)

  // Resize mode state (which block, if any, is showing corner resize handles)
  const resizingBlockId = useModelStore(state => state.resizingBlockId)
  const setResizingBlockId = useModelStore(state => state.setResizingBlockId)
  const updateBlock = useModelStore(state => state.updateBlock)
  const saveCurrentSheetData = useModelStore(state => state.saveCurrentSheetData)
  const setBlocksFlipped = useModelStore(state => state.setBlocksFlipped)

  // Focus request: pan the viewport to a specific block or wire when the
  // validation modal (or anything else) pushes a request.
  const focusRequest = useModelStore(state => state.focusRequest)

  // Context menu state - following ReactFlow pattern
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null)

  // Wire context menu state
  const [wireContextMenu, setWireContextMenu] = useState<WireContextMenu | null>(null)

  // Pane context menu state (empty canvas right-click)
  const [paneContextMenu, setPaneContextMenu] = useState<PaneContextMenuState | null>(null)

  // Highlighted net state - tracks which source port's connections are highlighted
  const [highlightedNet, setHighlightedNet] = useState<HighlightedNet>(null)

  // Selecting blocks clears a net highlight: showing both at once reads as one
  // combined selection. Keyed on the selection's contents (not array identity)
  // so it only fires when the selection actually changes; clicking a block that
  // is already selected is handled in onNodeClick.
  const blockSelectionKey = (selectedBlockIds.length > 0 ? selectedBlockIds : selectedBlockId ? [selectedBlockId] : [])
    .slice().sort().join('|')
  useEffect(() => {
    if (blockSelectionKey) setHighlightedNet(null)
  }, [blockSelectionKey])

  // Feature 7: Rename dialog state
  const [renameDialog, setRenameDialog] = useState<{
    blockId: string
    currentName: string
    newName: string
    error: string | null
  } | null>(null)

  // Signal type propagation for the whole model.
  //
  // This is the most expensive thing the canvas does -- on a large model
  // (~3300 blocks across ~160 nested sheets) a single call costs seconds. It
  // used to run unmemoised in the component body on *every* render, and its
  // result was only ever read to seed useNodesState/useEdgesState on mount, so
  // every render after the first recomputed it and discarded it. A second copy
  // ran in the edge-building effect, whose dependencies included `highlightedNet`
  // -- so merely hovering a wire re-propagated the entire model.
  //
  // Now it runs once per actual model change and is shared by both consumers.
  const propagationResult = useMemo(() => {
    void modelComponentSnapshots
    const sheetsForPropagation = propagationSheets && propagationSheets.length > 0
      ? propagationSheets
      : !readOnly && modelSheets && modelSheets.length > 0
        ? modelSheets.map(s => ({ blocks: s.blocks, connections: s.connections }))
        : [{ blocks, connections: wires }]
    return propagateSignalTypesMultiSheet(sheetsForPropagation)
  }, [blocks, wires, modelSheets, modelComponentSnapshots, readOnly, propagationSheets])

  // Hop marks and junction dots of the sheet (wireDecorations.ts), computed
  // once for all wires from the model geometry. The blocks and wires props
  // change on a drop, not while a block moves, so a drag does not recompute
  // this; see `draggingNodeIds` for what the drag hides.
  const sheetDecorations = useMemo(() => computeWireDecorations(
    sheetDecorationWires(blocks, wires, id => wireLineCount(propagationResult.signalTypes.get(id)?.type)),
  ), [blocks, wires, propagationResult])

  // Blocks that the user is dragging now (null when no drag is in progress).
  const [draggingNodeIds, setDraggingNodeIds] = useState<Set<string> | null>(null)

  // Wire endpoints in the shape BlockNode needs for port-name labels.
  const wiresForNodes = useMemo(() => wires.map(w => ({
    id: w.id,
    sourceBlockId: w.sourceBlockId,
    sourcePortIndex: w.sourcePortIndex,
    targetBlockId: w.targetBlockId,
    targetPortIndex: w.targetPortIndex,
  })), [wires])

  // ReactFlow state.
  //
  // Nodes are seeded with a real conversion because the `fitView` prop fits at
  // initial render; seeding empty would fit against nothing and never re-fit
  // once the sync effect populates them. Computed exactly once via a ref --
  // useNodesState only reads its argument on mount, so recomputing per render
  // would be pure waste. Edges are seeded empty because building them requires
  // type propagation, and the effect below fills them in immediately.
  const initialNodesRef = useRef<ReturnType<typeof blockDataToNode>[] | null>(null)
  if (initialNodesRef.current === null) {
    initialNodesRef.current = blocks.map(block => blockDataToNode(block, wiresForNodes, blocks))
  }
  const [nodes, setNodes, onNodesChangeInternal] = useNodesState<BlockNodeData>(
    initialNodesRef.current as any
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<CustomEdgeData>([])

  // Track dragging state to detect when multi-node drag ends
  const isDraggingRef = useRef(false)
  const draggedNodePositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map())

  // Custom onNodesChange handler that detects multi-node drag completion
  // This is a workaround for ReactFlow bug where onSelectionDragStop doesn't fire
  // when onSelectionChange is also set (see https://github.com/xyflow/xyflow/issues/4945)
  const onNodesChange = useCallback((changes: any[]) => {
    // First apply changes to ReactFlow's internal state
    onNodesChangeInternal(changes)

    // Check for position changes (dragging)
    const positionChanges = changes.filter(
      (c: any) => c.type === 'position' && c.dragging !== undefined
    )

    if (positionChanges.length > 0) {
      const isDragging = positionChanges.some((c: any) => c.dragging === true)
      const stoppedDragging = positionChanges.some((c: any) => c.dragging === false)

      if (isDragging && !isDraggingRef.current) {
        // Drag started
        isDraggingRef.current = true
        draggedNodePositionsRef.current.clear()
        setDraggingNodeIds(new Set(positionChanges.filter((c: any) => c.dragging === true).map((c: any) => c.id)))
      }

      // Track positions during drag
      positionChanges.forEach((c: any) => {
        if (c.position) {
          draggedNodePositionsRef.current.set(c.id, c.position)
        }
      })

      if (stoppedDragging && isDraggingRef.current) {
        // Drag ended - save all moved positions
        isDraggingRef.current = false
        const moves = Array.from(draggedNodePositionsRef.current.entries()).map(
          ([id, position]) => ({ id, position })
        )

        console.log('[onNodesChange] Drag ended, moves:', moves)

        if (moves.length > 1 && onBlocksMove) {
          // Multi-node move
          console.log('[onNodesChange] Calling onBlocksMove for', moves.length, 'nodes')
          onBlocksMove(moves)
        } else if (moves.length === 1 && onBlockMove) {
          // Single node move
          console.log('[onNodesChange] Calling onBlockMove for single node')
          onBlockMove(moves[0].id, moves[0].position)
        }

        draggedNodePositionsRef.current.clear()
        setDraggingNodeIds(null)
      }
    }
  }, [onNodesChangeInternal, onBlockMove, onBlocksMove])

  // Sync external blocks with ReactFlow state
  useEffect(() => {
    // Convert wires to the format needed for port name rendering
    const currentWiresForNodes = wires.map(w => ({
      id: w.id,
      sourceBlockId: w.sourceBlockId,
      sourcePortIndex: w.sourcePortIndex,
      targetBlockId: w.targetBlockId,
      targetPortIndex: w.targetPortIndex,
    }))

    setNodes(blocks.map(block => ({
      ...blockDataToNode(block, currentWiresForNodes, blocks),
      // Feature 4: Support both single and multi-selection
      selected: selectedBlockIds.length > 0
        ? selectedBlockIds.includes(block.id)
        : block.id === selectedBlockId
    })))
  }, [blocks, wires, selectedBlockId, selectedBlockIds, setNodes])

  // Handler for wire routing changes from editable edges.
  // Keep the latest prop in a ref so inline callbacks from callers never
  // re-trigger the edge-building effect on every render.
  const onWireRoutingChangeRef = useRef(onWireRoutingChange)
  onWireRoutingChangeRef.current = onWireRoutingChange
  const handleWireRoutingChange = useCallback((wireId: string, routing: CustomEdgeData['routing']) => {
    onWireRoutingChangeRef.current?.(wireId, routing)
  }, [])

  useEffect(() => {
    // Index by id so the per-wire loop below stays linear; these used to be
    // Array.find calls inside the map, i.e. O(wires x errors) and O(wires x blocks).
    const errorByWireId = new Map<string, typeof propagationResult.errors[number]>()
    for (const e of propagationResult.errors) {
      if (e.wireId && !errorByWireId.has(e.wireId)) errorByWireId.set(e.wireId, e)
    }
    const blockById = new Map(blocks.map(b => [b.id, b]))

    // While blocks move, hide the hops and dots of the nets that touch them:
    // the decorations are recomputed on the drop.
    const movingNets = new Set<string>()
    if (draggingNodeIds) {
      for (const w of wires) {
        if (draggingNodeIds.has(w.sourceBlockId) || draggingNodeIds.has(w.targetBlockId)) {
          movingNets.add(`${w.sourceBlockId}:${w.sourcePortIndex}`)
        }
      }
    }

    const newEdges = wires.map(wire => {
      const signalType = propagationResult.signalTypes.get(wire.id)

      const edgeData: CustomEdgeData = {}

      if (signalType) {
        // Check for type errors
        const wireError = errorByWireId.get(wire.id)
        if (wireError) {
          edgeData.typeError = {
            message: wireError.message,
            severity: wireError.severity,
            details: signalType ? {
              actualType: signalType.type,
              expectedType: undefined
            } : undefined
          }
        }

        edgeData.sourceType = signalType.type
        edgeData.targetType = signalType.type

        // A wire's "port name" for the hover popup is the label the reader
        // needs to identify what the signal *is*. For subsystems that's the
        // specific output port the wire leaves from; for Input/Output Port
        // blocks it's the port's own name; for sources it's the block name
        // (a source has no separate port identity).
        const sourceBlock = blockById.get(wire.sourceBlockId)
        if (sourceBlock) {
          if (sourceBlock.type === 'subsystem' || sourceBlock.type === 'for_iterator_subsystem') {
            const ports = sourceBlock.parameters?.outputPorts
            const idx = Math.max(0, wire.sourcePortIndex)
            edgeData.signalName = (Array.isArray(ports) && ports[idx]) || sourceBlock.name
          } else if (sourceBlock.type === 'input_port' || sourceBlock.type === 'output_port') {
            edgeData.signalName = sourceBlock.parameters?.portName
              || sourceBlock.parameters?.signalName
              || sourceBlock.name
          } else if (sourceBlock.type === 'source') {
            edgeData.signalName = sourceBlock.name
          }
        }
      }

      // Special styling for enable connections
      if (wire.targetPortIndex === -1) {
        edgeData.sourceType = 'bool' // Enable ports always expect boolean
        edgeData.isEnableConnection = true
      }

      // Special styling for reset connections
      if (wire.targetPortIndex === -2) {
        edgeData.sourceType = 'bool' // Reset ports always expect boolean
        edgeData.isResetConnection = true
      }

      // Add routing data and callback for editable edges
      edgeData.routing = wire.routing
      edgeData.onRoutingChange = handleWireRoutingChange

      // Hop marks and junction dots (none for a net that moves now)
      const net = `${wire.sourceBlockId}:${wire.sourcePortIndex}`
      if (!movingNets.has(net)) {
        const hops = sheetDecorations.hops.get(wire.id)
        edgeData.hops = movingNets.size === 0 ? hops : hops?.filter(h => !(h.nets ?? []).some(n => movingNets.has(n)))
        edgeData.junctionDots = sheetDecorations.dots.get(wire.id)
      }

      // Highlight the wire if its source port is in the extended net (which
      // may span multiple ports via Sheet Label sink/source pairs).
      if (highlightedNet &&
          highlightedNet.sourcePorts.has(`${wire.sourceBlockId}:${wire.sourcePortIndex}`)) {
        edgeData.isHighlighted = true
      }

      return {
        ...wireDataToEdge(wire),
        type: 'editableStep',
        data: edgeData,
      }
    })
    // Draw highlighted wires last. Where segments are stacked on top of each
    // other, the wire drawn last receives the pointer, so a highlighted net's
    // segment is the one picked for dragging. The sort is stable, so all
    // other wires keep their order.
    newEdges.sort((a, b) => Number(!!a.data?.isHighlighted) - Number(!!b.data?.isHighlighted))
    setEdges(newEdges)
  }, [wires, blocks, propagationResult, setEdges, handleWireRoutingChange, highlightedNet, sheetDecorations, draggingNodeIds])

  // Handle connection validation
  const isValidConnection = useCallback((connection: Connection) => {
    //console.log('=== isValidConnection called ===')
    //console.log('Connection attempt:', connection)
    
    if (!connection.source || !connection.target || 
        connection.sourceHandle === null || connection.targetHandle === null) {
      return false
    }

    // Extract port indices from handle IDs
    let sourcePortIndex = 0
    let targetPortIndex = 0
    
    // Parse source port index
    if (connection.sourceHandle.startsWith('output-')) {
      sourcePortIndex = parseInt(connection.sourceHandle.split('-')[1])
    }

    // Parse target port index
    // Special control ports: -1 = enable (top), -2 = reset (bottom)
    // x(0) is a normal left-side data port (input-1), not a control port
    if (connection.targetHandle === '_enable_') {
      targetPortIndex = -1 // Special enable port (top edge)
    } else if (connection.targetHandle === '_reset_') {
      targetPortIndex = -2 // Special reset port (bottom edge)
    } else if (connection.targetHandle.startsWith('input-')) {
      targetPortIndex = parseInt(connection.targetHandle.split('-')[1])
    }

    // Create PortInfo objects
    const sourcePort: PortInfo = {
      blockId: connection.source,
      portIndex: sourcePortIndex,
      isOutput: true,
    }

    const targetPort: PortInfo = {
      blockId: connection.target,
      portIndex: targetPortIndex,
      isOutput: false,
    }

    // Get the current edges from ReactFlow state instead of props
    // Map special handle IDs to port indices: -1 = enable, -2 = reset
    const currentWires = edges.map(edge => ({
      id: edge.id,
      sourceBlockId: edge.source,
      sourcePortIndex: parseInt(edge.sourceHandle?.split('-')[1] || '0'),
      targetBlockId: edge.target,
      targetPortIndex: edge.targetHandle === '_enable_' ? -1 :
                       edge.targetHandle === '_reset_' ? -2 :
                       parseInt(edge.targetHandle?.split('-')[1] || '0'),
    }))
    
    //console.log('Current wires for validation:', currentWires)
    //console.log('Props wires:', wires)
    
    // Validate connection using currentWires instead of wires prop
    const validation = validateConnection(sourcePort, targetPort, blocks, currentWires)
    
    //console.log('Validation result:', validation)
    
    if (!validation.isValid) {
      setConnectionError(validation.errorMessage || 'Invalid connection')
      setTimeout(() => setConnectionError(null), 3000)
      return false
    }

    // Check for algebraic loops (unless it's an enable or reset control connection)
    if (targetPortIndex !== -1 && targetPortIndex !== -2) {
      const newWire: WireData = {
        id: 'temp',
        sourceBlockId: connection.source,
        sourcePortIndex,
        targetBlockId: connection.target,
        targetPortIndex,
      }

      const loopValidation = detectAlgebraicLoop(newWire, wires)
      if (!loopValidation.isValid) {
        setConnectionError(loopValidation.errorMessage || 'Would create algebraic loop')
        setTimeout(() => setConnectionError(null), 3000)
        return false
      }
    }

    return true
  }, [blocks, wires, edges])

  // Handle new connections
  const onConnect: OnConnect = useCallback((connection) => {
    if (!connection.source || !connection.target || 
        connection.sourceHandle === null || connection.targetHandle === null) {
      return
    }

    // Extract port indices
    let sourcePortIndex = 0
    let targetPortIndex = 0
    
    // Parse source port index
    if (connection.sourceHandle.startsWith('output-')) {
      sourcePortIndex = parseInt(connection.sourceHandle.split('-')[1])
    }

    // Parse target port index
    // Special control ports: -1 = enable (top), -2 = reset (bottom)
    if (connection.targetHandle === '_enable_') {
      targetPortIndex = -1 // Special enable port (top edge)
    } else if (connection.targetHandle === '_reset_') {
      targetPortIndex = -2 // Special reset port (bottom edge)
    } else if (connection.targetHandle.startsWith('input-')) {
      targetPortIndex = parseInt(connection.targetHandle.split('-')[1])
    }

    if (onWireCreate) {
      onWireCreate(
        {
          blockId: connection.source,
          portIndex: sourcePortIndex,
          isOutput: true,
        },
        {
          blockId: connection.target,
          portIndex: targetPortIndex,
          isOutput: false,
        }
      )
    }
  }, [onWireCreate])

const handleEdgesChange = useCallback((changes: any[]) => {
  console.log('=== handleEdgesChange called ===')
  console.log('Changes:', changes)
  console.log('Current edges before change:', edges.map(e => ({ id: e.id, source: e.source, target: e.target })))
  
  // First apply the changes to ReactFlow's internal state
  onEdgesChange(changes)
  
  // Then handle deletions to update our external state
  const deletions = changes.filter(change => change.type === 'remove')
  console.log('Deletions detected:', deletions)
  
  deletions.forEach(deletion => {
    console.log(`Calling onWireDelete for wire: ${deletion.id}`)
    if (onWireDelete) {
      onWireDelete(deletion.id)
    }
  })
}, [onEdgesChange, onWireDelete, edges])

  // Handle node context menu - following ReactFlow example pattern
  const onNodeContextMenu = useCallback(
    (event: React.MouseEvent, node: Node) => {
      event.preventDefault()

      if (!reactFlowWrapper.current) return

      const pane = reactFlowWrapper.current.getBoundingClientRect()

      setPaneContextMenu(null)
      setContextMenu({
        nodeId: node.id,
        top: event.clientY - pane.top,
        left: event.clientX - pane.left,
      })
    },
    [setContextMenu]
  )

  // Handle pane (empty canvas) context menu
  const onPaneContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent) => {
      event.preventDefault()
      if (!reactFlowWrapper.current) return
      const pane = reactFlowWrapper.current.getBoundingClientRect()
      setContextMenu(null)
      setWireContextMenu(null)
      setPaneContextMenu({
        top: event.clientY - pane.top,
        left: event.clientX - pane.left,
      })
    },
    []
  )

  // Handle edge/wire context menu
  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      event.preventDefault()

      if (!reactFlowWrapper.current) return

      const pane = reactFlowWrapper.current.getBoundingClientRect()

      // Close any open block context menu
      setContextMenu(null)
      setPaneContextMenu(null)

      setWireContextMenu({
        wireId: edge.id,
        top: event.clientY - pane.top,
        left: event.clientX - pane.left,
      })
    },
    [setWireContextMenu, setContextMenu]
  )

  // Handle highlight connections toggle
  const handleHighlightConnections = useCallback((wireId: string) => {
    const wire = wires.find(w => w.id === wireId)
    if (!wire) return

    // Re-clicking the wire that opened the current highlight toggles it off.
    if (highlightedNet && highlightedNet.originWireId === wireId) {
      setHighlightedNet(null)
      return
    }

    // Expand across Sheet Label sink/source pairs so the highlight follows
    // the logical net, not just direct fan-out.
    const sourcePorts = expandNetViaSheetLabels(wire, blocks, wires)
    setHighlightedNet({ originWireId: wireId, sourcePorts })
  }, [wires, blocks, highlightedNet])

  // Handle remove custom routing
  const handleRemoveCustomRouting = useCallback((wireId: string) => {
    if (onWireRoutingChange) {
      onWireRoutingChange(wireId, undefined)
    }
  }, [onWireRoutingChange])

  // Layout tuning is driven by the Tune Model Layout dialog; the page owns
  // the store mutation because the chosen scope can reach sheets that are not
  // currently mounted on the canvas.
  const [tuneDialogOpen, setTuneDialogOpen] = useState(false)
  const [tuning, setTuning] = useState(false)

  // Close context menu when clicking on the pane - Feature 4: Clear all selection
  const onPaneClick = useCallback(() => {
    setContextMenu(null)
    setWireContextMenu(null)
    setPaneContextMenu(null)
    setResizingBlockId(null)
    // Feature 4: Use clearSelection if available, otherwise fall back to individual clears
    if (onClearSelection) {
      onClearSelection()
    } else {
      if (onBlocksSelect) {
        onBlocksSelect([])
      } else if (onBlockSelect) {
        onBlockSelect(null)
      }
      if (onWireSelect) {
        onWireSelect(null)
      }
    }
  }, [onBlockSelect, onBlocksSelect, onWireSelect, onClearSelection, setResizingBlockId])

  // Exit resize mode on Escape
  useEffect(() => {
    if (!resizingBlockId) return
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setResizingBlockId(null)
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [resizingBlockId, setResizingBlockId])

  // React to focusRequest: pan the viewport (preserving zoom) so the requested
  // block/wire is centered. The request may arrive right after switchToSheet
  // swaps blocks/wires into the store, so we resolve the target against the
  // current blocks/wires props.
  useEffect(() => {
    if (readOnly || !focusRequest) return

    // Resolve target position from current blocks/wires. If the sheet just
    // switched, the props may not have arrived yet — wait a tick.
    const resolve = (): { x: number; y: number } | null => {
      if (focusRequest.blockId) {
        const b = blocks.find(bb => bb.id === focusRequest.blockId)
        if (!b) return null
        const node = getNode(b.id)
        // Prefer the rendered node's measured size if available, else fall
        // back to block.position with a small default offset.
        const w = node?.width ?? 80
        const h = node?.height ?? 64
        return { x: b.position.x + w / 2, y: b.position.y + h / 2 }
      }
      if (focusRequest.wireId) {
        const w = wires.find(ww => ww.id === focusRequest.wireId)
        if (!w) return null
        const src = blocks.find(bb => bb.id === w.sourceBlockId)
        const tgt = blocks.find(bb => bb.id === w.targetBlockId)
        if (!src || !tgt) return null
        const srcNode = getNode(src.id)
        const tgtNode = getNode(tgt.id)
        const srcW = srcNode?.width ?? 80
        const srcH = srcNode?.height ?? 64
        const tgtW = tgtNode?.width ?? 80
        const tgtH = tgtNode?.height ?? 64
        const sx = src.position.x + srcW / 2
        const sy = src.position.y + srcH / 2
        const tx = tgt.position.x + tgtW / 2
        const ty = tgt.position.y + tgtH / 2
        return { x: (sx + tx) / 2, y: (sy + ty) / 2 }
      }
      return null
    }

    const attempt = (retries: number) => {
      const p = resolve()
      if (p) {
        setCenter(p.x, p.y, { zoom: getZoom(), duration: 400 })
      } else if (retries > 0) {
        // Sheet swap may not have propagated yet; try again on the next frame.
        requestAnimationFrame(() => attempt(retries - 1))
      }
    }
    attempt(6)
    // Intentionally not depending on blocks/wires: we only re-run when a new
    // focus request is issued (nonce changes). The retry loop handles the
    // brief window while a sheet switch is settling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce])

  // Handle node drag
  const onNodeDrag: NodeDragHandler = useCallback((event, node) => {
    // Close context menus when dragging starts
    setContextMenu(null)
    setWireContextMenu(null)
  }, [])

  // Note: We handle drag stop through onNodesChange instead of onNodeDragStop/onSelectionDragStop
  // due to ReactFlow bug where onSelectionDragStop doesn't fire when onSelectionChange is set
  // See: https://github.com/xyflow/xyflow/issues/4945

  // Handle selection changes - Feature 4: Support multi-selection
  const onSelectionChange: OnSelectionChangeFunc = useCallback(({ nodes, edges }) => {
    if (nodes.length > 0) {
      // Feature 4: Use multi-selection callback if available
      if (onBlocksSelect) {
        onBlocksSelect(nodes.map(n => n.id))
      } else if (onBlockSelect) {
        // Fallback to single selection for backward compatibility
        onBlockSelect(nodes[0].id)
      }
      onWireSelect?.(null)
    } else if (edges.length > 0) {
      onWireSelect?.(edges[0].id)
      if (onBlocksSelect) {
        onBlocksSelect([])
      } else {
        onBlockSelect?.(null)
      }
    } else {
      if (onBlocksSelect) {
        onBlocksSelect([])
      } else {
        onBlockSelect?.(null)
      }
      onWireSelect?.(null)
    }
  }, [onBlockSelect, onBlocksSelect, onWireSelect])

  // Handle node double click
  const onNodeDoubleClick = useCallback((event: React.MouseEvent, node: Node) => {
    if (onBlockDoubleClick) {
      onBlockDoubleClick(node.id)
    }
  }, [onBlockDoubleClick])

  // Handle drag over
  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  // Handle drop
  const onDropHandler = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()

      if (!reactFlowWrapper.current) return

      const blockType = event.dataTransfer.getData('application/reactflow') || 
                       event.dataTransfer.getData('text/plain')
      const componentRaw = event.dataTransfer.getData('application/obliq-component')
      let componentRef: LibraryComponentDragPayload | undefined
      if (componentRaw) {
        try {
          componentRef = JSON.parse(componentRaw)
        } catch {
          // Ignore malformed drag payload
        }
      }
      
      if (!blockType && !componentRef) {
        return
      }

      const bounds = reactFlowWrapper.current.getBoundingClientRect()
      const position = project({
        x: event.clientX - bounds.left,
        y: event.clientY - bounds.top,
      })

      if (onDrop) {
        onDrop(position.x, position.y, blockType || 'library_component', componentRef)
      }
    },
    [project, onDrop]
  )

  // Handle keyboard shortcuts - Feature 4: Added Escape and Ctrl+A
  useEffect(() => {
    if (readOnly) return
    const handleKeyDown = (event: KeyboardEvent) => {
      // Check if user is typing in an input field
      const target = event.target as HTMLElement
      if (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable) {
        return
      }

      // Feature 4: Escape - Clear selection
      if (event.key === 'Escape') {
        event.preventDefault()
        if (onClearSelection) {
          onClearSelection()
        } else if (onBlocksSelect) {
          onBlocksSelect([])
        } else if (onBlockSelect) {
          onBlockSelect(null)
        }
        if (onWireSelect) {
          onWireSelect(null)
        }
        return
      }

      // Feature 4: Ctrl+A - Select all blocks on current sheet
      if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
        event.preventDefault()
        if (onBlocksSelect && blocks.length > 0) {
          onBlocksSelect(blocks.map(b => b.id))
        }
        return
      }

      // Feature 5: Ctrl+C - Copy selection
      if ((event.ctrlKey || event.metaKey) && event.key === 'c') {
        event.preventDefault()
        if (onCopy && selectedBlockIds.length > 0) {
          onCopy()
        }
        return
      }

      // Feature 5: Ctrl+X - Cut selection
      if ((event.ctrlKey || event.metaKey) && event.key === 'x') {
        event.preventDefault()
        if (onCut && selectedBlockIds.length > 0) {
          onCut()
        }
        return
      }

      // Feature 5: Ctrl+V - Paste
      if ((event.ctrlKey || event.metaKey) && event.key === 'v') {
        event.preventDefault()
        if (onPaste) {
          onPaste()
        }
        return
      }

      // Delete selected nodes/edges
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()

        const selectedNodes = nodes.filter((n: Node) => n.selected)
        const selectedEdges = edges.filter((e: Edge) => e.selected)

        if (selectedNodes.length > 0 && onBlockDelete) {
          // One batch call so the host can show a single confirmation dialog
          onBlockDelete(selectedNodes.map((node: Node) => node.id))
        }

        if (selectedEdges.length > 0 && onWireDelete) {
          console.log('Deleting selected edges:', selectedEdges.map(e => e.id))
          selectedEdges.forEach((edge: Edge) => onWireDelete(edge.id))
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [readOnly, nodes, edges, blocks, selectedBlockIds, onBlockDelete, onWireDelete, onBlockSelect, onBlocksSelect, onWireSelect, onClearSelection, onCopy, onCut, onPaste])
  

  // Get the block data for context menu
  const contextMenuBlock = contextMenu ? blocks.find(b => b.id === contextMenu.nodeId) : null

  // Get available sheets for the current block
  const getAvailableSheets = useCallback((block: BlockData) => {
    if (block.type !== 'subsystem' && block.type !== 'for_iterator_subsystem') {
      return []
    }
    
    // Get sheets from the subsystem's parameters instead of searching all sheets
    return block.parameters?.sheets || []
  }, [])

  return (
    <div className={`w-full h-full ${colorScheme === 'dark' ? 'react-flow-dark' : ''}`} ref={reactFlowWrapper}>
      <CustomEdgeWrapper />
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={readOnly ? undefined : onConnect}
        onNodeDrag={readOnly ? undefined : onNodeDrag}
        onSelectionChange={readOnly ? undefined : onSelectionChange}
        onNodeDoubleClick={readOnly ? undefined : onNodeDoubleClick}
        onNodeContextMenu={readOnly ? undefined : onNodeContextMenu}
        onEdgeContextMenu={readOnly ? undefined : onEdgeContextMenu}
        onPaneContextMenu={readOnly ? undefined : onPaneContextMenu}
        onDragOver={readOnly ? undefined : onDragOver}
        onDrop={readOnly ? undefined : onDropHandler}
        onPaneClick={readOnly ? undefined : onPaneClick}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        isValidConnection={readOnly ? undefined : isValidConnection}
        // Feature 4: Multi-selection configuration
        multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
        selectionKeyCode="Alt"  // Alt+Drag to draw selection rectangle
        selectionOnDrag={!readOnly}  // Enable drag selection
        selectionMode={SelectionMode.Partial}  // Select nodes that intersect with selection box
        panOnDrag={readOnly ? true : [1, 2]}      // Pan with left/middle/right in read-only, or middle/right in editor
        fitView
        attributionPosition="top-right"
        className="react-flow-drop-target"
        selectNodesOnDrag={false}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        elementsSelectable={!readOnly}
        onNodeClick={readOnly ? undefined : (event, node) => {
          setHighlightedNet(null)
          // Feature 4: Handle Shift+Click for toggle selection
          if (event.shiftKey && onBlocksSelect) {
            const currentSelection = selectedBlockIds || []
            if (currentSelection.includes(node.id)) {
              // Remove from selection
              onBlocksSelect(currentSelection.filter(id => id !== node.id))
            } else {
              // Add to selection
              onBlocksSelect([...currentSelection, node.id])
            }
          } else if (onBlocksSelect) {
            // Single click replaces selection
            onBlocksSelect([node.id])
          } else if (onBlockSelect) {
            onBlockSelect(node.id)
          }
        }}
      >
        <Background 
          variant={BackgroundVariant.Dots} 
          gap={20} 
          size={1}
        />
        
        <Controls 
          position="top-right"
          showInteractive={false}
        />

        {/* Connection Error Display */}
        {connectionError && (
          <Panel position="top-center" className="bg-red-500 dark:bg-red-600 text-white px-4 py-2 rounded-lg shadow-lg">
            {connectionError}
          </Panel>
        )}

        {/* Custom Controls Panel */}
        <Panel position="bottom-right" className="bg-white dark:bg-gray-800 rounded-md shadow-md px-2 py-1 text-xs text-gray-400">
          <div className="flex items-center gap-2">
            <span>Zoom: {Math.round(viewport.zoom * 100)}%</span>
          </div>
        </Panel>

        {/* Overview map, shown while the view covers less than the whole sheet */}
        <SheetOverview dark={colorScheme === 'dark'} />

        {/* Instructions Panel */}
        <Panel position="bottom-left" className="bg-blue-500 dark:bg-blue-600 text-white px-4 py-2 rounded-lg shadow-lg text-sm">
          {readOnly
            ? 'Read-only preview • Drag to pan • Scroll to zoom'
            : resizingBlockId
              ? 'Resize mode: drag any corner handle • Esc or click canvas to exit'
              : 'Drag blocks from library • Alt+Drag to select • Shift+Click to add • Ctrl+A select all • Delete removes selection'}
        </Panel>
      </ReactFlow>

      {/* Render context menu as sibling to ReactFlow */}
      {contextMenu && contextMenuBlock && (
        <BlockContextMenu
          nodeId={contextMenu.nodeId}
          top={contextMenu.top}
          left={contextMenu.left}
          right={contextMenu.right}
          bottom={contextMenu.bottom}
          block={contextMenuBlock}
          availableSheets={getAvailableSheets(contextMenuBlock)}
          onClose={() => setContextMenu(null)}
          onPropertiesClick={(blockId) => {
            console.log('Properties clicked for:', blockId)
            if (onBlockDoubleClick) {
              onBlockDoubleClick(blockId)
            }
            setContextMenu(null)
          }}
          onRenameClick={(blockId) => {
            const block = blocks.find(b => b.id === blockId)
            if (block) {
              setRenameDialog({
                blockId,
                currentName: block.name,
                newName: block.name,
                error: null
              })
            }
            setContextMenu(null)
          }}
          onResizeClick={(blockId) => {
            setResizingBlockId(blockId)
            setContextMenu(null)
          }}
          onToggleShowName={(blockId) => {
            const target = blocks.find(b => b.id === blockId)
            if (target) {
              // Merge, so toggling the name cannot drop a subsystem's sheets
              // or any other parameters the block carries.
              updateBlock(blockId, {
                parameters: {
                  ...(target.parameters || {}),
                  showName: target.parameters?.showName === false,
                },
              })
              saveCurrentSheetData()
            }
            setContextMenu(null)
          }}
          onToggleFlip={(blockId) => {
            const target = blocks.find(b => b.id === blockId)
            if (target) {
              setBlocksFlipped([blockId], target.parameters?.flipped !== true)
              saveCurrentSheetData()
            }
            setContextMenu(null)
          }}
          onSheetNavigate={(sheetId) => {
            if (onSheetNavigate) {
              onSheetNavigate(sheetId)
            }
            setContextMenu(null)
          }}
          onExtractToLibrary={onExtractToLibrary ? (blockId) => {
            onExtractToLibrary(blockId)
            setContextMenu(null)
          } : undefined}
          onPeekLibraryComponent={onPeekLibraryComponent ? (blockId) => {
            onPeekLibraryComponent(blockId)
            setContextMenu(null)
          } : undefined}
        />
      )}

      {/* Wire context menu */}
      {wireContextMenu && (
        <WireContextMenu
          wireId={wireContextMenu.wireId}
          top={wireContextMenu.top}
          left={wireContextMenu.left}
          right={wireContextMenu.right}
          bottom={wireContextMenu.bottom}
          isHighlighted={
            highlightedNet !== null &&
            (() => {
              const wire = wires.find(w => w.id === wireContextMenu.wireId)
              return wire !== undefined &&
                highlightedNet.sourcePorts.has(`${wire.sourceBlockId}:${wire.sourcePortIndex}`)
            })()
          }
          hasCustomRouting={
            (() => {
              const wire = wires.find(w => w.id === wireContextMenu.wireId)
              return wire !== undefined && wire.routing !== undefined &&
                (wire.routing.midpointOffset !== undefined ||
                 (wire.routing.waypoints !== undefined && wire.routing.waypoints.length > 0))
            })()
          }
          onClose={() => setWireContextMenu(null)}
          onHighlightConnections={handleHighlightConnections}
          onRemoveCustomRouting={handleRemoveCustomRouting}
          onDelete={(wireId) => {
            if (onWireDelete) {
              onWireDelete(wireId)
            }
            setWireContextMenu(null)
          }}
        />
      )}

      {/* Pane (empty canvas) context menu */}
      {paneContextMenu && (
        <PaneContextMenu
          top={paneContextMenu.top}
          left={paneContextMenu.left}
          right={paneContextMenu.right}
          bottom={paneContextMenu.bottom}
          onClose={() => setPaneContextMenu(null)}
          onTuneLayout={() => {
            setPaneContextMenu(null)
            setTuneDialogOpen(true)
          }}
        />
      )}

      {/* Tune Model Layout dialog - a sibling of the menu, since it outlives it */}
      {tuneDialogOpen && (
        <TuneLayoutDialog
          opened={tuneDialogOpen}
          insideSubsystem={insideSubsystem}
          tuning={tuning}
          onClose={() => { if (!tuning) setTuneDialogOpen(false) }}
          onTune={async (tuneOptions) => {
            if (tuning) return
            setTuning(true)
            try {
              // The layout can hold the main thread. Let the browser draw the
              // progress state before the layout starts.
              await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
              await onTuneLayout?.(tuneOptions)
            } finally {
              setTuning(false)
              setTuneDialogOpen(false)
            }
          }}
        />
      )}

      {/* Feature 7: Rename Dialog */}
      {renameDialog && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-xl p-6 w-96">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
              Rename Block
            </h3>
            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Block Name
              </label>
              <input
                type="text"
                value={renameDialog.newName}
                onChange={(e) => setRenameDialog({
                  ...renameDialog,
                  newName: e.target.value,
                  error: null
                })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && renameDialog.newName.trim()) {
                    handleRenameSubmit()
                  } else if (e.key === 'Escape') {
                    setRenameDialog(null)
                  }
                }}
                className={`w-full px-3 py-2 border rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white ${
                  renameDialog.error ? 'border-red-500' : 'border-gray-300 dark:border-gray-600'
                }`}
                autoFocus
              />
              {renameDialog.error && (
                <p className="mt-1 text-sm text-red-500">{renameDialog.error}</p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRenameDialog(null)}
                className="px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md"
              >
                Cancel
              </button>
              <button
                onClick={handleRenameSubmit}
                disabled={!renameDialog.newName.trim()}
                className="px-4 py-2 text-sm bg-blue-500 text-white hover:bg-blue-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Rename
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )

  function handleRenameSubmit() {
    if (!renameDialog || !renameDialog.newName.trim()) return

    if (onBlockRename) {
      const result = onBlockRename(renameDialog.blockId, renameDialog.newName.trim())
      if (result.success) {
        setRenameDialog(null)
      } else {
        setRenameDialog({
          ...renameDialog,
          error: result.error || 'Failed to rename block'
        })
      }
    } else {
      setRenameDialog(null)
    }
  }
}

// Main component wrapped with ReactFlowProvider
export default function CanvasReactFlow(props: CanvasReactFlowProps) {
  return (
    <ReactFlowProvider>
      <CanvasReactFlowInner {...props} />
    </ReactFlowProvider>
  )
}
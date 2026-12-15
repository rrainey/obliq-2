// components/BlockNode.tsx - Simplified without custom context menu handling

'use client'

import { memo, CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { Handle, Position, NodeProps, useStore, useUpdateNodeInternals } from 'reactflow'
import { PortCountAdapter } from '@/lib/validation/PortCountAdapter'
import { BlockModuleFactory } from '@/lib/blocks/BlockModuleFactory'
import { IconMathIntegral, IconMathMaxMin, IconFileTypeCsv, IconChartCovariate, IconCube, IconClockCog, IconActivity, IconChecklist, IconPackageImport, IconX } from '@tabler/icons-react'
import { useComputedColorScheme } from '@mantine/core'
import CommentNode from './CommentNode'
import { useModelStore } from '@/lib/modelStore'
import AssertStatusBadge from './AssertStatusBadge'
import ModelReferenceBadge from './ModelReferenceBadge'
import { isModelReference } from '@/lib/modelReferences'
import { isLibraryComponentRef } from '@/lib/externalReferences'
import { isResizable, RESIZE_MIN_WIDTH, RESIZE_SNAP } from '@/lib/blocks/resizableBlocks'
import * as BlockGeometry from '@/lib/layout/blockGeometry'
import { SATURATION_DYNAMIC_INPUTS, SATURATION_DYNAMIC_PORT_NAME_PX, SATURATION_DYNAMIC_SYMBOL } from '@/lib/blocks/SaturationDynamicBlockModule'

export interface BlockData {
  id: string
  type: string
  name: string
  position: { x: number; y: number }
  parameters?: Record<string, any>
  inputs?: string[]   // Input port names for this block
  outputs?: string[]  // Output port names for this block
}

export interface PortInfo {
  blockId: string
  portIndex: number
  isOutput: boolean
}

export interface BlockNodeProps {
  data: BlockData & Partial<Pick<BlockNodeData, 'allWires' | 'allBlocks'>>
  selected?: boolean
}

// Wire data interface (imported from Wire.tsx but redefined here to avoid circular deps)
interface WireDataRef {
  id: string
  sourceBlockId: string
  sourcePortIndex: number
  targetBlockId: string
  targetPortIndex: number
}

// Define custom node data structure that extends BlockData
export interface BlockNodeData extends Omit<BlockData, 'position'> {
  // Additional data for port name rendering
  allWires?: WireDataRef[]
  allBlocks?: BlockData[]
}

// Port spacing configuration (shared with the auto-layout engine)
const { PORT_SPACING, MIN_HEIGHT, TERMINATOR_HEIGHT } = BlockGeometry

// Calculate port position helper. Delegates to the shared geometry module so
// auto-layout and the renderer can never disagree about where a port sits.
const calculatePortPosition = (index: number, count: number, blockHeight: number = MIN_HEIGHT): number =>
  BlockGeometry.portOffsetY(index, count, blockHeight)

/**
 * Get the name of a connected Input/Output Port block for port label display
 * @param blockId - The current block's ID
 * @param portIndex - The port index on the current block
 * @param isInput - Whether this is an input port (true) or output port (false)
 * @param wires - All wires in the sheet
 * @param allBlocks - All blocks in the sheet
 * @returns The port name if connected to an input_port or output_port block, null otherwise
 */
const getConnectedPortName = (
  blockId: string,
  portIndex: number,
  isInput: boolean,
  wires: WireDataRef[],
  allBlocks: BlockData[]
): string | null => {
  if (!wires || !allBlocks) return null

  // Find the wire connected to this port
  const wire = wires.find(w => {
    if (isInput) {
      // For inputs: find wire where this block is the target
      return w.targetBlockId === blockId && w.targetPortIndex === portIndex
    } else {
      // For outputs: find wire where this block is the source
      return w.sourceBlockId === blockId && w.sourcePortIndex === portIndex
    }
  })

  if (!wire) return null

  // Get the connected block
  const connectedBlockId = isInput ? wire.sourceBlockId : wire.targetBlockId
  const connectedBlock = allBlocks.find(b => b.id === connectedBlockId)

  if (!connectedBlock) return null

  // Only return name if connected to an input_port or output_port block
  if (connectedBlock.type === 'input_port' || connectedBlock.type === 'output_port') {
    return connectedBlock.parameters?.portName || connectedBlock.parameters?.signalName || connectedBlock.name
  }

  return null
}


// Helper to render 1D lookup curve
const render1DLookupCurve = (parameters?: Record<string, any>) => {
  const inputValues = parameters?.inputValues || [0, 1, 2]
  const outputValues = parameters?.outputValues || [0, 1, 4]
  
  // Find min/max for scaling
  const xMin = Math.min(...inputValues)
  const xMax = Math.max(...inputValues)
  const yMin = Math.min(...outputValues)
  const yMax = Math.max(...outputValues)
  
  // Add padding
  const padding = 4
  const width = 60
  const height = 40
  const plotWidth = width - 2 * padding
  const plotHeight = height - 2 * padding
  
  // Scale values to SVG coordinates
  const xScale = (x: number) => padding + ((x - xMin) / (xMax - xMin)) * plotWidth
  const yScale = (y: number) => padding + plotHeight - ((y - yMin) / (yMax - yMin)) * plotHeight
  
  // Create path
  const pathPoints = inputValues.map((x: number, i: number) => {
    const y = outputValues[i] || 0
    return `${i === 0 ? 'M' : 'L'} ${xScale(x)} ${yScale(y)}`
  }).join(' ')
  
  return (
    <svg width={width} height={height} className="block">
      {/* Axes */}
      <line x1={padding} y1={padding} x2={padding} y2={height - padding} stroke="#9ca3af" strokeWidth="1" />
      <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="#9ca3af" strokeWidth="1" />
      
      {/* Curve */}
      <path d={pathPoints} fill="none" stroke="#6b7280" strokeWidth="1.5" />
    </svg>
  )
}

// Helper to render 2D lookup curves
const render2DLookupCurves = (parameters?: Record<string, any>) => {
  const input1Values = parameters?.input1Values || [0, 1, 2]
  const input2Values = parameters?.input2Values || [0, 1]
  const outputTable = parameters?.outputTable || [[0, 1, 4], [1, 2, 5]]
  
  // Find min/max for scaling
  const xMin = Math.min(...input1Values)
  const xMax = Math.max(...input1Values)
  let yMin = Infinity
  let yMax = -Infinity
  outputTable.forEach((row: number[]) => {
    row.forEach(val => {
      yMin = Math.min(yMin, val)
      yMax = Math.max(yMax, val)
    })
  })
  
  // Add padding
  const padding = 4
  const width = 60
  const height = 40
  const plotWidth = width - 2 * padding
  const plotHeight = height - 2 * padding
  
  // Scale values to SVG coordinates
  const xScale = (x: number) => padding + ((x - xMin) / (xMax - xMin)) * plotWidth
  const yScale = (y: number) => padding + plotHeight - ((y - yMin) / (yMax - yMin)) * plotHeight
  
  // Create paths for each input2 value
  const paths = input2Values.map((input2Val: number, rowIdx: number) => {
    const row = outputTable[rowIdx] || []
    const pathPoints = input1Values.map((x: number, i: number) => {
      const y = row[i] || 0
      return `${i === 0 ? 'M' : 'L'} ${xScale(x)} ${yScale(y)}`
    }).join(' ')
    
    return <path key={rowIdx} d={pathPoints} fill="none" stroke="#6b7280" strokeWidth="1.5" opacity={0.7} />
  })
  
  return (
    <svg width={width} height={height} className="block">
      {/* Axes */}
      <line x1={padding} y1={padding} x2={padding} y2={height - padding} stroke="#9ca3af" strokeWidth="1" />
      <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="#9ca3af" strokeWidth="1" />
      
      {/* Curves */}
      {paths}
    </svg>
  )
}

// Get block symbol based on type
const getBlockSymbol = (data: BlockNodeData) => {
  // Handle transfer function special case
  if (data.type === 'transfer_function') {
    return renderTransferFunction(data.parameters)
  }

  // Handle discrete transfer function (z-transform) special case
  if (data.type === 'notch_filter') {
    return <span style={{ fontSize: '11px' }}>{`N(f), Q ${data.parameters?.q ?? 5}`}</span>
  }

  if (data.type === 'spectrum_peaks') {
    return <span style={{ fontSize: '11px' }}>{`peaks: ${data.parameters?.count ?? 3}`}</span>
  }

  if (data.type === 'discrete_transform') {
    return renderDiscreteTransform(data.parameters)
  }

  // Handle signal_logger with Tabler icon
  if (data.type === 'signal_logger') {
    return <IconFileTypeCsv size={24} stroke={1.5} />
  }

  // Handle signal_display with Tabler icon
  if (data.type === 'signal_display') {
    return <IconChartCovariate size={24} stroke={1.5} />
  }

  // Assert: a checklist
  if (data.type === 'assert') {
    return <IconChecklist size={24} stroke={1.5} />
  }

  // Library component reference: reusable component from a component library
  if (isLibraryComponentRef(data)) {
    return <IconPackageImport size={24} stroke={1.5} color="#7950f2" />
  }

  // Model reference: another saved model, embedded
  if (isModelReference(data)) {
    return <IconPackageImport size={24} stroke={1.5} />
  }

  // Handle subsystem with Tabler icon
  if (data.type === 'subsystem') {
    return <IconCube size={24} stroke={1.5} />
  }

  // Handle For Iterator Subsystem
  if (data.type === 'for_iterator_subsystem') {
    const n = data.parameters?.iterationLimit ?? 1
    return (
      <div className="text-xs font-mono font-semibold">
        For {n}
      </div>
    )
  }

  // Handle 1D lookup block
  if (data.type === 'lookup_1d') {
    return render1DLookupCurve(data.parameters)
  }

  // Handle 2D lookup block
  if (data.type === 'lookup_2d') {
    return render2DLookupCurves(data.parameters)
  }

  if (data.type === 'transpose') {
    return (
      <div className="text-sm font-mono">
        Aᵀ
      </div>
    )
  }

  // Handle integrator block with Tabler icon
  if (data.type === 'integrator') {
    return <IconMathIntegral size={24} stroke={1.5} />
  }

  // Handle limit block with Tabler icon
  if (data.type === 'limit') {
    return <IconMathMaxMin size={24} stroke={1.5} />
  }

  // Saturation Dynamic: a saturation characteristic on two axes. The port
  // names (up, u, lo) are inside the block, next to the input ports.
  if (data.type === 'saturation_dynamic') {
    const S = SATURATION_DYNAMIC_SYMBOL
    return (
      <svg width={S.width} height={S.height} viewBox={`0 0 ${S.width} ${S.height}`} fill="none" stroke="currentColor" aria-label="Saturation Dynamic">
        {S.axes.map(d => <path key={d} d={d} strokeWidth={0.75} opacity={0.5} />)}
        <path d={S.curve} strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
    )
  }

  // Handle clock block with Tabler icon
  if (data.type === 'clock') {
    return <IconClockCog size={24} stroke={1.5} />
  }

  // Random noise: a jagged trace
  if (data.type === 'random_noise') {
    return <IconActivity size={24} stroke={1.5} />
  }

  // Handle no_connection block with Tabler icon
  if (data.type === 'no_connection') {
    return <IconX size={20} stroke={2} />
  }

  // Handle source blocks with constant values
  if (data.type === 'source' && data.parameters?.value !== undefined) {
    // Check if this source uses a parameter reference
    if (data.parameters.useParameter && data.parameters.parameterName) {
      return (
        <div className="text-sm font-mono px-1 text-purple-700 font-semibold">
          {data.parameters.parameterName}
        </div>
      )
    }

    const value = data.parameters.value
    // Check if it's a matrix
    if (Array.isArray(value) && value.length > 0 && Array.isArray(value[0])) {
      const rows = value.length
      const cols = value[0].length
      return (
        <div className="text-sm font-mono px-1">
          {rows}×{cols} matrix
        </div>
      )
    }
    // Regular array or scalar
    return (
      <div className="text-sm font-mono px-1">
        {Array.isArray(value) ? `[${value.join(', ')}]` : String(value)}
      </div>
    )
  }

  // Handle input/output port blocks - show port name
  if (data.type === 'input_port' || data.type === 'output_port') {
    const portName = data.parameters?.portName || data.parameters?.signalName || data.name
    return (
      <div className="text-sm font-medium text-gray-900 px-2 text-center">
        {portName}
      </div>
    )
  }

  // Handle sheet label blocks
  if (data.type === 'sheet_label_sink' || data.type === 'sheet_label_source') {
    const signalName = data.parameters?.signalName || ''
    if (signalName) {
      return (
        <div className="flex flex-col items-center justify-center">
          <div className="text-lg font-bold">
            {data.type === 'sheet_label_sink' ? '↓' : '↑'}
          </div>
          <div className="text-xs text-gray-600 mt-0.5">
            {signalName.length > 8 ? signalName.substring(0, 8) + '...' : signalName}
          </div>
        </div>
      )
    }
  }

  // Handle mux block - show dimensions
  if (data.type === 'mux') {
    const rows = data.parameters?.rows || 2
    const cols = data.parameters?.cols || 2
    return (
      <div className="flex flex-col items-center justify-center">
        <div className="text-lg font-bold">▦</div>
        <div className="text-xs text-gray-600 mt-0.5">
          {rows}×{cols}
        </div>
      </div>
    )
  }

  // Handle evaluate block - show expression with truncation
  if (data.type === 'evaluate') {
    const expression = data.parameters?.expression || 'in(0)'
    const displayExpression = truncateExpression(expression, 30)
    return (
      <div 
        className="text-xs font-mono px-2 text-center"
        title={expression} // Show full expression on hover
      >
        {displayExpression}
      </div>
    )
  }

  // Handle condition block - show condition with truncation
  if (data.type === 'condition') {
    const condition = data.parameters?.condition || '> 0'
    const fullText = `x1 ${condition}`
    const displayText = truncateExpression(fullText, 20)
    return (
      <div 
        className="text-xs font-mono px-2 text-center"
        title={fullText}
      >
        {displayText}
      </div>
    )
  }

  if (data.type === 'trig') {
    type TrigFunc = 'sin' | 'cos' | 'tan' | 'atan' | 'atan2' | 'sincos'
    const func: string = data.parameters?.function || 'sin'
    const funcDisplay: Record<TrigFunc, string> = {
      'sin': 'sin(x)',
      'cos': 'cos(x)',
      'tan': 'tan(x)',
      'atan': 'atan(x)',
      'atan2': 'atan2(y,x)',
      'sincos': 'sincos(x)'
    }
    return (
      <div className="text-sm font-mono">
        { funcDisplay[func as TrigFunc] || func }
      </div>
    )
  }

  // Handle orientation conversion block
  if (data.type === 'orientation_conversion') {
    type ConversionType = 'euler_to_dcm' | 'dcm_to_euler' | 'euler_to_quat' | 'dcm_to_quat' | 'quat_to_euler' | 'quat_to_dcm'
    const convType: string = data.parameters?.conversionType || 'euler_to_dcm'
    const convDisplay: Record<ConversionType, string> = {
      'euler_to_dcm': 'E→DCM',
      'dcm_to_euler': 'DCM→E',
      'euler_to_quat': 'E→q',
      'dcm_to_quat': 'DCM→q',
      'quat_to_euler': 'q→E',
      'quat_to_dcm': 'q→DCM'
    }
    return (
      <div className="text-xs font-mono">
        { convDisplay[convType as ConversionType] || convType }
      </div>
    )
  }

  // Handle units conversion block - display the conversion label
  if (data.type === 'units_conversion') {
    const convType: string = data.parameters?.conversionType || 'deg_to_rad'
    // Display labels for common conversions
    const convDisplay: Record<string, string> = {
      // Angle
      'deg_to_rad': 'deg→rad',
      'rad_to_deg': 'rad→deg',
      'rev_to_rad': 'rev→rad',
      'rev_to_deg': 'rev→deg',
      // Temperature
      'c_to_f': 'C→F',
      'f_to_c': 'F→C',
      'c_to_k': 'C→K',
      'k_to_c': 'K→C',
      'f_to_r': 'F→R',
      'r_to_f': 'R→F',
      // Length
      'm_to_ft': 'm→ft',
      'ft_to_m': 'ft→m',
      'm_to_in': 'm→in',
      'in_to_m': 'in→m',
      'km_to_mi': 'km→mi',
      'mi_to_km': 'mi→km',
      'km_to_nmi': 'km→nmi',
      'nmi_to_km': 'nmi→km',
      // Velocity
      'mps_to_fps': 'm/s→ft/s',
      'fps_to_mps': 'ft/s→m/s',
      'mps_to_kts': 'm/s→kts',
      'kts_to_mps': 'kts→m/s',
      'mps_to_mph': 'm/s→mph',
      'mph_to_mps': 'mph→m/s',
      'kmh_to_mph': 'km/h→mph',
      'mph_to_kmh': 'mph→km/h',
      // Angular velocity
      'radps_to_degps': 'rad/s→deg/s',
      'degps_to_radps': 'deg/s→rad/s',
      'radps_to_rpm': 'rad/s→rpm',
      'rpm_to_radps': 'rpm→rad/s',
      // Acceleration
      'mps2_to_fps2': 'm/s2→ft/s2',
      'fps2_to_mps2': 'ft/s2→m/s2',
      'mps2_to_g': 'm/s2→g',
      'g_to_mps2': 'g→m/s2',
      // Mass
      'kg_to_lbm': 'kg→lbm',
      'lbm_to_kg': 'lbm→kg',
      'kg_to_slug': 'kg→slug',
      'slug_to_kg': 'slug→kg',
      // Force
      'n_to_lbf': 'N→lbf',
      'lbf_to_n': 'lbf→N',
      // Pressure
      'pa_to_psi': 'Pa→psi',
      'psi_to_pa': 'psi→Pa',
      'pa_to_atm': 'Pa→atm',
      'atm_to_pa': 'atm→Pa',
      'pa_to_inhg': 'Pa→inHg',
      'inhg_to_pa': 'inHg→Pa',
      'pa_to_mbar': 'Pa→mbar',
      'mbar_to_pa': 'mbar→Pa',
      // Area
      'm2_to_ft2': 'm2→ft2',
      'ft2_to_m2': 'ft2→m2',
      'm2_to_in2': 'm2→in2',
      'in2_to_m2': 'in2→m2',
      'km2_to_mi2': 'km2→mi2',
      'mi2_to_km2': 'mi2→km2',
      'ha_to_acre': 'ha→acre',
      'acre_to_ha': 'acre→ha',
      // Volume
      'm3_to_ft3': 'm3→ft3',
      'ft3_to_m3': 'ft3→m3',
      'l_to_gal': 'L→gal',
      'gal_to_l': 'gal→L',
      'm3_to_in3': 'm3→in3',
      'in3_to_m3': 'in3→m3',
      // Energy
      'j_to_btu': 'J→BTU',
      'btu_to_j': 'BTU→J',
      'j_to_ftlbf': 'J→ft-lbf',
      'ftlbf_to_j': 'ft-lbf→J',
      // Power
      'w_to_hp': 'W→hp',
      'hp_to_w': 'hp→W',
      'w_to_btuh': 'W→BTU/h',
      'btuh_to_w': 'BTU/h→W',
      // Torque
      'nm_to_lbft': 'N-m→lb-ft',
      'lbft_to_nm': 'lb-ft→N-m',
      'nm_to_lbin': 'N-m→lb-in',
      'lbin_to_nm': 'lb-in→N-m',
      // Density
      'kgm3_to_lbft3': 'kg/m3→lb/ft3',
      'lbft3_to_kgm3': 'lb/ft3→kg/m3',
      'kgm3_to_slugft3': 'kg/m3→slug/ft3',
      'slugft3_to_kgm3': 'slug/ft3→kg/m3',
      // Flow rate
      'm3s_to_cfm': 'm3/s→CFM',
      'cfm_to_m3s': 'CFM→m3/s',
      'lpm_to_gpm': 'L/min→GPM',
      'gpm_to_lpm': 'GPM→L/min',
    }
    return (
      <div className="text-xs font-mono">
        { convDisplay[convType] || convType }
      </div>
    )
  }

  // Handle body to quaternion rates block
  if (data.type === 'body2quaternion_rates') {
    return (
      <div className="text-xs font-mono">
        ω→q̇
      </div>
    )
  }

  // Regular symbols for other blocks
  const symbols: Record<string, string> = {
    'sum': '∑',
    'multiply': '×',
    'divide': '÷',
    'scale': data.parameters?.gain || 'K',
    'abs': '|x|',
    'square': 'x²',
    'uminus': '-x',
    'sign': 'sgn',
    'input_port': '▶',
    'output_port': '▶',
    'source': '~',
    'lookup_1d': '1D',
    'lookup_2d': '2D',
    'sheet_label_sink': '↓',
    'sheet_label_source': '↑',
    'matrix_multiply': '⊗',
    'mux': '▦',
    'demux': '▥',
    'trig': 'sin(x)',
    'cross': 'A×B',
    'dot': 'A·B',
    'mag': '‖v‖',
    'if': '?:',
    'transpose': 'Aᵀ',
    'evaluate': 'f(x)', // Fallback if no expression
    'condition': 'x1?', // Fallback if no condition
    'orientation_conversion': 'E↔DCM', // Fallback for orientation conversion
    'units_conversion': 'Units', // Fallback for units conversion
    'body2quaternion_rates': 'ω→q̇', // Body rates to quaternion rates
    'integrator': '∫',
    'unit_delay': 'z⁻¹',
    'derivative': 'du/dt',
    'variable_transport_delay': 'u(t-d)',
    'iteration_index': 'i',
    'for_iterator_subsystem': 'For',
    'relay': 'Relay',
    'rate_limiter': 'd/dt⊏',
    'quantizer': 'Q',
    'selector': 'Sel',
    'data_store_write': 'DS↓',
    'data_store_read': 'DS↑',
    'edge_detect': '⌃',
    'atmosphere': 'Atm',
  }

  return symbols[data.type] || '?'
}

// Helper to render transfer function polynomial
const renderTransferFunction = (parameters?: Record<string, any>) => {
  const numerator = parameters?.numerator || [1]
  const denominator = parameters?.denominator || [1, 1]
  
  const formatPolynomial = (coeffs: number[]) => {
    const terms: React.ReactNode[] = []
    const degree = coeffs.length - 1
    
    coeffs.forEach((coeff, index) => {
      if (coeff === 0) return
      
      const power = degree - index
      const isFirst = terms.length === 0
      const sign = coeff >= 0 && !isFirst ? '+' : ''
      const absCoeff = Math.abs(coeff)
      const coeffStr = (absCoeff === 1 && power > 0) ? '' : absCoeff.toString()
      
      if (power === 0) {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{absCoeff}
          </span>
        )
      } else if (power === 1) {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{coeffStr}s
          </span>
        )
      } else {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{coeffStr}s<sup>{power}</sup>
          </span>
        )
      }
    })
    
    if (terms.length === 0) {
      return <span>0</span>
    }
    
    return <>{terms}</>
  }
  
  return (
    <div className="flex flex-col items-center justify-center text-xs">
      <div className="border-b border-gray-800 px-1 pb-0.5">
        {formatPolynomial(numerator)}
      </div>
      <div className="px-1 pt-0.5">
        {formatPolynomial(denominator)}
      </div>
    </div>
  )
}

// Helper to render discrete transfer function (z-transform) polynomial
// Uses highest power first ordering (same as Transfer Function block)
const renderDiscreteTransform = (parameters?: Record<string, any>) => {
  const numerator = parameters?.numerator || [1]
  const denominator = parameters?.denominator || [1, -0.5]

  const formatPolynomial = (coeffs: number[]) => {
    const terms: React.ReactNode[] = []
    const degree = coeffs.length - 1

    coeffs.forEach((coeff, index) => {
      if (coeff === 0) return

      const power = degree - index  // Highest power first: z^n, z^(n-1), ..., z^0
      const isFirst = terms.length === 0
      const sign = coeff >= 0 && !isFirst ? '+' : ''
      const absCoeff = Math.abs(coeff)
      const coeffStr = (absCoeff === 1 && power > 0) ? '' : absCoeff.toString()

      if (power === 0) {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{absCoeff}
          </span>
        )
      } else if (power === 1) {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{coeffStr}z
          </span>
        )
      } else {
        terms.push(
          <span key={index}>
            {sign}{coeff < 0 && isFirst ? '-' : ''}{coeffStr}z<sup>{power}</sup>
          </span>
        )
      }
    })

    if (terms.length === 0) {
      return <span>0</span>
    }

    return <>{terms}</>
  }

  return (
    <div className="flex flex-col items-center justify-center text-xs">
      <div className="border-b border-gray-800 px-1 pb-0.5">
        {formatPolynomial(numerator)}
      </div>
      <div className="px-1 pt-0.5">
        {formatPolynomial(denominator)}
      </div>
    </div>
  )
}

// Calculate block width based on type and content. Delegates to the shared
// geometry module (see blockGeometry.ts) so auto-layout sees the same sizes.
const getBlockWidth = (data: BlockNodeData): number => BlockGeometry.getBlockWidth(data)

const truncateExpression = (expr: string, maxLength: number = 30): string => {
  if (expr.length <= maxLength) return expr
  return expr.substring(0, maxLength - 3) + '...'
}

// Add this CSS for port signs
const portSignStyles = `
  .port-sign {
    position: absolute;
    font-size: 0.60rem;
    font-weight: bold;
    pointer-events: none;
  }

  .port-sign.positive {
    color: #555555; /* green */
  }

  .port-sign.negative {
    color: #555555; /* red */
  }

  .port-name-label {
    position: absolute;
    font-size: 0.5rem;
    line-height: 0.625rem;
    color: #374151;
    pointer-events: none;
    white-space: nowrap;
  }

  /* Port names go outside the edge that holds the port: inputs on the left
     and outputs on the right, or the opposite for a flipped block */
  .port-name-label.side-left {
    right: 100%;
    text-align: right;
    margin-right: 12px;  /* 6px base + 6px (0.75 char) additional spacing */
  }

  .port-name-label.side-right {
    left: 100%;
    text-align: left;
    margin-left: 12px;  /* 6px base + 6px (0.75 char) additional spacing */
  }
`

const getBlockStyle = (data: BlockNodeData, selected: boolean | undefined, isDark: boolean = false) => {
    // Using Mantine's dark palette: dark.6 = #25262B, dark.4 = #373A40
    const isLibComp = isLibraryComponentRef(data)
    const borderClass = isLibComp
      ? (isDark ? 'bg-[#25262B] border-violet-500' : 'bg-white border-violet-500')
      : (isDark ? 'bg-[#25262B] border-[#373A40]' : 'bg-white border-gray-400')
    const baseStyle = `
      relative rounded-lg border-2 flex items-center justify-center
      ${borderClass}
      ${selected ? 'ring-2 ring-blue-500 ring-offset-2' : ''}
      transition-shadow
    `

    // Add special styling for expression-based blocks
    if (data.type === 'evaluate' || data.type === 'condition') {
      return `${baseStyle} overflow-hidden` // Prevent text overflow
    }

    return baseStyle
  }

// Custom node component
export const BlockNode: React.FC<BlockNodeProps> = ({ data, selected }) => {
  const colorScheme = useComputedColorScheme('light', { getInitialValueInEffect: true })
  const isDark = colorScheme === 'dark'

  const getPortCounts = () => {
    const x = PortCountAdapter.getPortCounts(data)
    if (data.type === 'output_port' ) {
      // spacial case: Output Block Node reports that it has an output; override that here.
      x.outputCount = 0
    }
    return x
  }

  const getPortLabels = () => {
    return {
      inputs: PortCountAdapter.getInputPortLabels(data),
      outputs: PortCountAdapter.getOutputPortLabels(data)
    }
  }

  const { inputCount, outputCount } = getPortCounts()
  const portLabels = getPortLabels()
  const isTerminator = data.type === 'input_port' || data.type === 'output_port'
  const isSubsystem = data.type === 'subsystem' || data.type === 'for_iterator_subsystem'

  // Stored dimensions for resized subsystems are handled inside getBlockWidth.
  const blockWidth = getBlockWidth(data)
  const minHeight = BlockGeometry.getBlockHeight(data, inputCount, outputCount)
  // A flipped block has its inputs on the right edge and its outputs on the
  // left edge (BlockGeometry.dataPortGeometry). Text and icons stay as they are.
  const inputSide = BlockGeometry.dataPortSide(data, 'input')
  const outputSide = BlockGeometry.dataPortSide(data, 'output')
  const sidePosition = (side: BlockGeometry.PortSide) => (side === 'left' ? Position.Left : Position.Right)
  const sideOffset = (side: BlockGeometry.PortSide) => (side === 'left' ? { left: -6 } : { right: -6 })
  // React Flow measures the handle positions when a node changes size. A flip
  // moves the handles without a change of size, so ask it to measure again.
  const updateNodeInternals = useUpdateNodeInternals()
  const flippedNow = BlockGeometry.isFlipped(data)
  const firstFlipRender = useRef(true)
  useEffect(() => {
    if (firstFlipRender.current) { firstFlipRender.current = false; return }
    updateNodeInternals(data.id)
  }, [flippedNow, data.id, updateNodeInternals])
  const [updateTrigger, setUpdateTrigger] = useState(0);

  // --- Resize mode wiring ---------------------------------------------------
  const resizingBlockId = useModelStore(state => state.resizingBlockId)
  const updateBlock = useModelStore(state => state.updateBlock)
  const zoom = useStore(state => state.transform[2])
  // Subscribe to this block's canonical position from the store so drag start
  // reads the current x/y rather than a stale snapshot.
  const blockPosition = useModelStore(state =>
    state.blocks.find(b => b.id === data.id)?.position
  )
  const isResizing = isResizable(data.type) && resizingBlockId === data.id

  // Minimums enforced during resize
  const minResizeWidth = Math.max(RESIZE_MIN_WIDTH, 40)
  // A subsystem also keeps room for its name at the current width
  const minResizeHeight = Math.max(
    MIN_HEIGHT,
    Math.max(inputCount, outputCount) * PORT_SPACING + 20,
    BlockGeometry.subsystemNameContentHeight(data, blockWidth)
  )

  type Corner = 'nw' | 'ne' | 'sw' | 'se'
  const dragRef = useRef<{
    corner: Corner
    startX: number
    startY: number
    startW: number
    startH: number
    startPosX: number
    startPosY: number
    zoom: number
  } | null>(null)

  const snap = (v: number) => Math.round(v / RESIZE_SNAP) * RESIZE_SNAP

  const handleResizeMouseDown = useCallback(
    (corner: Corner) => (e: React.MouseEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      // The sheet's blocks before the resize, to repair wire waypoints after it
      const blocksBefore = useModelStore.getState().blocks
      dragRef.current = {
        corner,
        startX: e.clientX,
        startY: e.clientY,
        startW: blockWidth,
        startH: minHeight,
        startPosX: blockPosition?.x ?? 0,
        startPosY: blockPosition?.y ?? 0,
        zoom: zoom || 1,
      }

      const onMove = (ev: MouseEvent) => {
        const s = dragRef.current
        if (!s) return
        const dx = (ev.clientX - s.startX) / s.zoom
        const dy = (ev.clientY - s.startY) / s.zoom

        let newW = s.startW
        let newH = s.startH
        let newX = s.startPosX
        let newY = s.startPosY

        // East/west
        if (s.corner === 'se' || s.corner === 'ne') {
          newW = Math.max(minResizeWidth, s.startW + dx)
        } else {
          // west corners: shrinking moves the origin right
          const cappedDx = Math.min(dx, s.startW - minResizeWidth)
          newW = s.startW - cappedDx
          newX = s.startPosX + cappedDx
        }

        // North/south
        if (s.corner === 'se' || s.corner === 'sw') {
          newH = Math.max(minResizeHeight, s.startH + dy)
        } else {
          // north corners: shrinking moves the origin down
          const cappedDy = Math.min(dy, s.startH - minResizeHeight)
          newH = s.startH - cappedDy
          newY = s.startPosY + cappedDy
        }

        // Snap to grid
        newW = Math.max(minResizeWidth, snap(newW))
        newH = Math.max(minResizeHeight, snap(newH))
        newX = snap(newX)
        newY = snap(newY)

        updateBlock(data.id, {
          position: { x: newX, y: newY },
          parameters: {
            ...(data.parameters || {}),
            width: newW,
            height: newH,
          },
        })
      }

      const onUp = () => {
        dragRef.current = null
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
        // Waypoints are absolute: repair or clear those of this block's wires
        useModelStore.getState().repairWireRoutingAfterBlockChange(blocksBefore)
      }

      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
    },
    [blockWidth, minHeight, blockPosition, zoom, updateBlock, data.id, data.parameters, minResizeWidth, minResizeHeight]
  )
  // --- end resize wiring ----------------------------------------------------

  // Get sum block signs
  const getSumSigns = () => {
    if (data.type === 'sum' && data.parameters?.signs) {
      return data.parameters.signs.split('')
    }
    return null
  }

  const sumSigns = getSumSigns()

  // Handle styles for ReactFlow node
  const handleStyle: CSSProperties = {
    width: 12,
    height: 12,
    borderRadius: '50%',
    backgroundColor: '#374151',
    border: '2px solid #ffffff',
    cursor: 'crosshair',
  }

  const handleHoverStyle: CSSProperties = {
    backgroundColor: '#3b82f6',
    boxShadow: '0 0 0 2px #93bbfc',
  }

  // Special style for enable handle
  const enableHandleStyle: CSSProperties = {
    width: 12,
    height: 12,
    borderRadius: '50%',
    backgroundColor: '#7c3aed', // Purple color for enable
    border: '2px solid #ffffff',
    cursor: 'crosshair',
  }

  const enableHandleHoverStyle: CSSProperties = {
    backgroundColor: '#9333ea',
    boxShadow: '0 0 0 2px #c4b5fd',
  }

  // Special style for reset handle
  const resetHandleStyle: CSSProperties = {
    width: 12,
    height: 12,
    borderRadius: '50%',
    backgroundColor: '#dc2626', // Red color for reset
    border: '2px solid #ffffff',
    cursor: 'crosshair',
  }

  const resetHandleHoverStyle: CSSProperties = {
    backgroundColor: '#ef4444',
    boxShadow: '0 0 0 2px #fca5a5',
  }

  // CSS additions for port labels
  const blockNodeStyles = `
    .port-labels {
      position: absolute;
      font-size: 0.7rem;
      color: #6b7280;
    }
    
    .output-labels {
      right: -60px;
      top: 0;
    }
    
    .port-label {
      height: 20px;
      line-height: 20px;
    }
  `

  const expressionBlockStyles = `
    .expression-block {
      font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    
    .expression-block:hover {
      background-color: #f3f4f6;
      cursor: help;
    }
  `

  // Function to render input ports with labels
  const renderInputPorts = () => {
    const ports = []
    for (let i = 0; i < inputCount; i++) {
      const label = portLabels.inputs?.[i]
      ports.push(
        <Handle
          key={`input-${i}`}
          type="target"
          position={sidePosition(inputSide)}
          id={`input-${i}`}
          style={{
            top: `${((i + 1) / (inputCount + 1)) * 100}%`,
            background: '#374151',
            width: 12,
            height: 12,
            border: '2px solid white',
          }}
          title={label || `Input ${i + 1}`}
        />
      )
    }
    return ports
  }

  // Function to render output ports with labels
  const renderOutputPorts = () => {
    const ports = []
    for (let i = 0; i < outputCount; i++) {
      const label = portLabels.outputs?.[i]
      ports.push(
        <Handle
          key={`output-${i}`}
          type="source"
          position={sidePosition(outputSide)}
          id={`output-${i}`}
          style={{
            top: `${((i + 1) / (outputCount + 1)) * 100}%`,
            background: '#374151',
            width: 12,
            height: 12,
            border: '2px solid white',
          }}
          title={label || `Output ${i + 1}`}
        />
      )
    }
    return ports
  }

  // Special handling for subsystem enable port
  const renderEnablePort = () => {
    if ((data.type === 'subsystem' || data.type === 'for_iterator_subsystem') && data.parameters?.showEnableInput) {
      return (
        <Handle
          type="target"
          position={Position.Top}
          id="enable"
          style={{
            left: '50%',
            background: '#374151',
            width: 12,
            height: 12,
            border: '2px solid white',
          }}
          title="Enable"
        />
      )
    }
    return null
  }

  const proposedNewRender= () => {
    <div className={`block-node ${data.type} ${selected ? 'selected' : ''}`}>
      {/* Block content */}
      <div className="block-name">{data.name}</div>
      
      {/* Port labels for special blocks */}
      {data.type === 'demux' && portLabels.outputs && (
        <div className="port-labels output-labels">
          {portLabels.outputs.map((label, i) => (
            <div key={i} className="port-label">{label}</div>
          ))}
        </div>
      )}
      
      {/* Render ports */}
      {renderInputPorts()}
      {renderOutputPorts()}
      {renderEnablePort()}
    </div>
  }

  const oldRender = () => {
    return (
      <>
        <style>
          {portSignStyles}
        </style>

        {/* Block Name - positioned above the block (hidden for no_connection
            blocks, and for any block whose showName is explicitly off).
            A missing showName means "show": blocks saved before the setting
            existed must keep looking the way they always have. */}
        {data.type !== 'no_connection' && data.parameters?.showName !== false && !BlockGeometry.hasSubsystemName(data) && (
          <div
            className={`absolute left-0 right-0 text-center font-medium pointer-events-none ${isDark ? 'text-gray-200' : 'text-gray-800'}`}
            style={{
              width: blockWidth,
              fontSize: '0.5rem',
              lineHeight: '0.75rem',
              top: isTerminator ? '-0.7rem' : '-0.75rem'
            }}
          >
            {data.name}
            {/* Signal name indicator for sheet labels */}
            {(data.type === 'sheet_label_sink' || data.type === 'sheet_label_source') &&
            data.parameters?.signalName && (
              <div className={`mt-0.5 ${isDark ? 'text-purple-400' : 'text-purple-600'}`} style={{ fontSize: '0.5rem' }}>
                &quot;{data.parameters.signalName}&quot;
              </div>
            )}
          </div>
        )}

        {/* Enable port indicator for blocks with showEnableInput (subsystem, integrator) */}
        {(data.type === 'subsystem' || data.type === 'for_iterator_subsystem' || data.type === 'integrator') && data.parameters?.showEnableInput && (
          <div
            className="absolute text-purple-700 font-bold pointer-events-none"
            style={{
              top: -8,
              left: blockWidth / 2 - 6,
              fontSize: '0.75rem',
              transform: 'translateX(-50%)',
            }}
          >
            ▼
          </div>
        )}

        {/* Reset port indicator for integrator blocks with showResetInput */}
        {data.type === 'integrator' && data.parameters?.showResetInput && (
          <div
            className="absolute text-red-600 font-bold pointer-events-none"
            style={{
              bottom: -8,
              left: blockWidth / 2 - 6,
              fontSize: '0.75rem',
              transform: 'translateX(-50%)',
            }}
          >
            ▲
          </div>
        )}



        {/* Main block body */}
        {(data.type === 'input_port' || data.type === 'output_port') ? (
          // Terminator shape for input/output ports
          <div style={{ position: 'relative', width: blockWidth, height: minHeight }}>
            <svg
              width={blockWidth}
              height={minHeight}
              style={{ position: 'absolute', top: 0, left: 0 }}
              className={`${selected ? 'ring-2 ring-blue-500 ring-offset-2' : ''}`}
            >
              {/* Terminator shape path - stadium/pill shape */}
              <path
                d={`
                  M ${minHeight/2} 2
                  L ${blockWidth - minHeight/2} 2
                  A ${minHeight/2 - 2} ${minHeight/2 - 2} 0 0 1 ${blockWidth - minHeight/2} ${minHeight - 2}
                  L ${minHeight/2} ${minHeight - 2}
                  A ${minHeight/2 - 2} ${minHeight/2 - 2} 0 0 1 ${minHeight/2} 2
                  Z
                `}
                fill={isDark ? '#25262B' : 'white'}
                stroke={isDark ? '#373A40' : '#9ca3af'}
                strokeWidth="2"
              />
            </svg>
            
            {/* Port name text overlay */}
            <div 
              className="absolute inset-0 flex items-center justify-center pointer-events-none"
              style={{ width: blockWidth, height: minHeight }}
            >
              {getBlockSymbol(data)}
            </div>
          </div>
        ) : (
          /* Regular rectangular block */
          <div
            className={getBlockStyle(data, selected, isDark)}
            style={{
              width: blockWidth,
              height: minHeight,
            }}
          >
            {/* Block Symbol; a subsystem shows its name, large and bold, below the icon */}
            {BlockGeometry.hasSubsystemName(data) ? (
              <div
                className={`pointer-events-none flex flex-col items-center justify-center w-full h-full overflow-hidden ${isDark ? 'text-gray-100' : 'text-gray-900'}`}
                style={{ padding: BlockGeometry.SUBSYSTEM_NAME_LABEL.paddingPx, gap: BlockGeometry.SUBSYSTEM_NAME_LABEL.gapPx }}
              >
                {getBlockSymbol(data)}
                <div
                  className="w-full text-center font-bold"
                  style={{
                    fontSize: BlockGeometry.SUBSYSTEM_NAME_LABEL.fontPx,
                    lineHeight: `${BlockGeometry.SUBSYSTEM_NAME_LABEL.lineHeightPx}px`,
                    overflowWrap: 'anywhere',
                  }}
                >
                  {data.name}
                </div>
              </div>
            ) : (
              <div className={`text-xl pointer-events-none flex items-center justify-center w-full h-full ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>
                {getBlockSymbol(data)}
              </div>
            )}
          </div>
        )}

        {/* Assert pass/fail mark from the last run */}
        {data.type === 'assert' && <AssertStatusBadge blockId={data.id} />}
        {/* Model reference or library component: version / ref / missing badge */}
        {(isModelReference(data) || isLibraryComponentRef(data)) && <ModelReferenceBadge data={data} />}

        {/* Sum block input signs */}
        {data.type === 'sum' && sumSigns && sumSigns.map((sign: any, index: number) => (
          <div
            key={`sign-${index}`}
            className={`port-sign ${sign === '+' ? 'positive' : 'negative'}`}
            style={{
              top: calculatePortPosition(index, inputCount, minHeight) - 8,
              // Next to the input ports: the right edge of a flipped block
              ...(inputSide === 'left' ? { left: 8 } : { right: 8 }),
            }}
          >
            {sign}
          </div>
        ))}

        {/* Saturation Dynamic: the names of its input ports, inside the block
            next to each port, so that the signal and the two limits are
            clear. They are inside the body, so the layout reserves no space. */}
        {data.type === 'saturation_dynamic' && SATURATION_DYNAMIC_INPUTS.slice(0, inputCount).map((port, index) => (
          <div
            key={`sat-port-${index}`}
            className={`absolute pointer-events-none font-mono ${isDark ? 'text-gray-300' : 'text-gray-600'}`}
            style={{
              top: calculatePortPosition(index, inputCount, minHeight) - SATURATION_DYNAMIC_PORT_NAME_PX / 2 - 1,
              fontSize: SATURATION_DYNAMIC_PORT_NAME_PX,
              lineHeight: `${SATURATION_DYNAMIC_PORT_NAME_PX + 2}px`,
              ...(inputSide === 'left' ? { left: 4 } : { right: 4 }),
            }}
          >
            {port.label}
          </div>
        ))}

        {/* Port Name Labels - shown when showPortNames is enabled or for blocks that always show port names */}
        {/* Skip multiply blocks entirely, skip enable/reset ports */}
        {data.type !== 'multiply' && (data.parameters?.showPortNames || data.type === 'body2quaternion_rates') && (
          <>
            {/* Input port name labels */}
            {Array.from({ length: inputCount }).map((_, index) => {
              // For subsystems, use the port labels from parameters directly
              let portName: string | null = null
              if (isSubsystem) {
                const inputPorts = data.parameters?.inputPorts || []
                portName = inputPorts[index] || null
              } else if (data.type === 'body2quaternion_rates') {
                // Body2QuaternionRates always shows predefined port names
                const portNames = ['q', 'P', 'Q', 'R']
                portName = portNames[index] || null
              } else {
                portName = getConnectedPortName(
                  data.id,
                  index,
                  true, // isInput
                  data.allWires || [],
                  data.allBlocks || []
                )
              }
              if (!portName) return null
              return (
                <div
                  key={`input-label-${index}`}
                  className={`port-name-label input side-${inputSide}`}
                  style={{
                    // Shift the label down within its port slot so it visually
                    // groups with its own wire (Gestalt proximity) — more
                    // whitespace above the label than below.
                    top: calculatePortPosition(index, inputCount, minHeight) - 12,
                  }}
                >
                  {portName}
                </div>
              )
            })}

            {/* Output port name labels - skip for sum blocks */}
            {data.type !== 'sum' && Array.from({ length: outputCount }).map((_, index) => {
              // For subsystems, use the port labels from parameters directly
              let portName: string | null = null
              if (isSubsystem) {
                const outputPorts = data.parameters?.outputPorts || []
                portName = outputPorts[index] || null
              } else if (data.type === 'body2quaternion_rates') {
                // Body2QuaternionRates always shows predefined port names
                portName = 'q̇'
              } else {
                portName = getConnectedPortName(
                  data.id,
                  index,
                  false, // isOutput
                  data.allWires || [],
                  data.allBlocks || []
                )
              }
              if (!portName) return null
              return (
                <div
                  key={`output-label-${index}`}
                  className={`port-name-label output side-${outputSide}`}
                  style={{
                    // Same rebalancing as input labels; the 2 px extra shift
                    // vs. the input side is preserved from the prior layout.
                    top: calculatePortPosition(index, outputCount, minHeight) - 14,
                  }}
                >
                  {portName}
                </div>
              )
            })}
          </>
        )}

        {/* Enable Handle - Special port at top center for blocks with showEnableInput (subsystem, integrator) */}
        {(data.type === 'subsystem' || data.type === 'for_iterator_subsystem' || data.type === 'integrator') && data.parameters?.showEnableInput && (
          <Handle
            type="target"
            position={Position.Top}
            id="_enable_"
            style={{
              ...enableHandleStyle,
              top: -6,
              left: blockWidth / 2,
              transform: 'translateX(-50%)',
            }}
            onMouseEnter={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, enableHandleHoverStyle)
            }}
            onMouseLeave={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, enableHandleStyle)
            }}
          />
        )}

        {/* Reset Handle - Special control port at bottom for integrator blocks with showResetInput */}
        {data.type === 'integrator' && data.parameters?.showResetInput && (
          <Handle
            type="target"
            position={Position.Bottom}
            id="_reset_"
            style={{
              ...resetHandleStyle,
              bottom: -6,
              left: blockWidth / 2,
              transform: 'translateX(-50%)',
            }}
            onMouseEnter={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, resetHandleHoverStyle)
            }}
            onMouseLeave={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, resetHandleStyle)
            }}
          />
        )}

        {/* Input Handles (left edge data ports, or right edge when flipped; including integrator x(0) when shown) */}
        {Array.from({ length: inputCount }).map((_, index) => (
          <Handle
            key={`input-${index}`}
            type="target"
            position={sidePosition(inputSide)}
            id={`input-${index}`}
            style={{
              ...handleStyle,
              top: calculatePortPosition(index, inputCount, minHeight),
              ...sideOffset(inputSide),
            }}
            title={(() => {
              if (data.type === 'sum' && sumSigns && sumSigns[index]) {
                return `Input ${index + 1} (${sumSigns[index] === '+' ? 'Add' : 'Subtract'})`
              }
              if (data.type === 'integrator' && data.parameters?.showInitPort && index === 1) {
                return 'x(0) initial condition'
              }
              if (data.type === 'saturation_dynamic' && SATURATION_DYNAMIC_INPUTS[index]) {
                return `${SATURATION_DYNAMIC_INPUTS[index].label}: ${SATURATION_DYNAMIC_INPUTS[index].description}`
              }
              const spec = Array.isArray(data.parameters?.inputPortSpecs) ? data.parameters.inputPortSpecs[index] : undefined
              if (spec) {
                const parts = [spec.name]
                if (spec.dataType) parts.push(`(${spec.dataType})`)
                if (spec.unit) parts.push(`[${spec.unit}]`)
                if (spec.defaultValue !== undefined) parts.push(`default=${JSON.stringify(spec.defaultValue)}`)
                if (spec.description) parts.push(`— ${spec.description}`)
                return parts.join(' ')
              }
              return `Input ${index + 1}`
            })()}
            onMouseEnter={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, handleHoverStyle)
            }}
            onMouseLeave={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, handleStyle)
            }}
          />
        ))}

        {/* Output Handles (right edge, or left edge when flipped) */}
        {Array.from({ length: outputCount }).map((_, index) => (
          <Handle
            key={`output-${index}`}
            type="source"
            position={sidePosition(outputSide)}
            id={`output-${index}`}
            style={{
              ...handleStyle,
              top: calculatePortPosition(index, outputCount, minHeight),
              ...sideOffset(outputSide),
            }}
            title={(() => {
              const spec = Array.isArray(data.parameters?.outputPortSpecs) ? data.parameters.outputPortSpecs[index] : undefined
              if (spec) {
                const parts = [spec.name]
                if (spec.dataType) parts.push(`(${spec.dataType})`)
                if (spec.unit) parts.push(`[${spec.unit}]`)
                if (spec.description) parts.push(`— ${spec.description}`)
                return parts.join(' ')
              }
              return `Output ${index + 1}`
            })()}
            onMouseEnter={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, handleHoverStyle)
            }}
            onMouseLeave={(e) => {
              const target = e.target as HTMLElement
              Object.assign(target.style, handleStyle)
            }}
          />
        ))}

        {/* Corner resize handles - only when this block is in resize mode */}
        {isResizing && (() => {
          const HANDLE = 10
          const off = -HANDLE / 2
          const common: CSSProperties = {
            position: 'absolute',
            width: HANDLE,
            height: HANDLE,
            backgroundColor: '#3b82f6',
            border: '1.5px solid #ffffff',
            borderRadius: 2,
            zIndex: 20,
          }
          return (
            <>
              <div
                className="nodrag"
                style={{ ...common, top: off, left: off, cursor: 'nwse-resize' }}
                onMouseDown={handleResizeMouseDown('nw')}
              />
              <div
                className="nodrag"
                style={{ ...common, top: off, right: off, cursor: 'nesw-resize' }}
                onMouseDown={handleResizeMouseDown('ne')}
              />
              <div
                className="nodrag"
                style={{ ...common, bottom: off, left: off, cursor: 'nesw-resize' }}
                onMouseDown={handleResizeMouseDown('sw')}
              />
              <div
                className="nodrag"
                style={{ ...common, bottom: off, right: off, cursor: 'nwse-resize' }}
                onMouseDown={handleResizeMouseDown('se')}
              />
            </>
          )
        })()}
      </>
    )
  }

  // Update effect to re-render when parameters change (for dynamic ports)
  useEffect(() => {
    if (PortCountAdapter.hasDynamicPorts(data)) {
      // Force re-render when parameters change
      setUpdateTrigger(prev => prev + 1)
    }
  }, [data.parameters])

  return (
    <>
      {oldRender()}
    </>
  )
}

BlockNode.displayName = 'BlockNode'

export default BlockNode

// Export node types configuration for ReactFlow
export const nodeTypes = {
  customBlock: BlockNode,
  comment: CommentNode,
} as const

// Helper function to convert BlockData to ReactFlow node format
export const blockDataToNode = (
  block: BlockData,
  allWires?: WireDataRef[],
  allBlocks?: BlockData[]
) => {
  // Use 'comment' node type for comment blocks (special rendering)
  const nodeType = block.type === 'comment' ? 'comment' : 'customBlock'

  return {
    id: block.id,
    type: nodeType,
    position: block.position,
    data: {
      id: block.id,
      type: block.type,
      name: block.name,
      parameters: block.parameters,
      allWires,
      allBlocks,
    },
  }
}

// Helper function to convert WireData to ReactFlow edge format
export const wireDataToEdge = (wire: any) => {
  // Map special control port indices to handle IDs
  // -1 = enable (top), -2 = reset (bottom)
  // Legacy: -3 was bottom x(0); remap to left data port input-1
  let targetHandle: string
  if (wire.targetPortIndex === -1) {
    targetHandle = '_enable_'
  } else if (wire.targetPortIndex === -2) {
    targetHandle = '_reset_'
  } else if (wire.targetPortIndex === -3) {
    // Migrate old bottom x(0) wiring to left-side data port 1
    targetHandle = 'input-1'
  } else {
    targetHandle = `input-${wire.targetPortIndex}`
  }

  const edge = {
    id: wire.id,
    source: wire.sourceBlockId,
    target: wire.targetBlockId,
    sourceHandle: `output-${wire.sourcePortIndex}`,
    targetHandle,
    type: 'default',
  }

  // Important: ReactFlow needs the targetHandle to be accessible for our custom edge
  // to detect enable/reset connections
  return edge
}



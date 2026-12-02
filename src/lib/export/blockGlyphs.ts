// Block symbol handling for PDF export.
//
// The canvas draws block symbols as JSX — Tabler icon components, inline SVG,
// and Unicode text. None of that is reusable in a PDF, so each block type is
// classified here into how it should be drawn:
//
//   'text'   the label is WinAnsi-safe and Helvetica can draw it directly
//   'raster' the label needs glyphs Helvetica lacks, so it is rendered to a
//            canvas bitmap and embedded (see `GlyphRasterizer`)
//   'icon'   the canvas uses a Tabler icon component; approximated by a text
//            stand-in until real vector glyphs are authored
//   'draw'   a custom vector drawing the renderer performs itself
//
// The 'raster' and 'icon' entries are the migration work list: replacing them
// with authored SVG glyphs removes the bitmap fallback entirely.

import type { BlockData } from '@/components/BlockNode'

export type GlyphKind = 'text' | 'raster' | 'icon' | 'draw'

export interface GlyphSpec {
  kind: GlyphKind
  /** Text to draw or rasterize. Unused for 'draw'. */
  text?: string
  /** Point size hint. */
  fontSize?: number
  /** Monospace suits expressions and numeric literals. */
  mono?: boolean
}

/**
 * Characters outside WinAnsiEncoding, which is all the PDF standard-14
 * Helvetica can represent. Anything containing one of these must be
 * rasterized (or, eventually, drawn from an authored glyph).
 */
const NON_WINANSI = /[^\x00-\xff]/

export function needsRaster(text: string): boolean {
  return NON_WINANSI.test(text)
}

/** Tabler icons used as block symbols, with the text stand-in used meanwhile. */
export const ICON_BLOCKS: Record<string, { icon: string; standIn: string }> = {
  signal_logger: { icon: 'IconFileTypeCsv', standIn: 'CSV' },
  signal_display: { icon: 'IconChartCovariate', standIn: 'Scope' },
  assert: { icon: 'IconChecklist', standIn: 'Assert' },
  integrator: { icon: 'IconMathIntegral', standIn: '∫' },
  limit: { icon: 'IconMathMaxMin', standIn: 'Limit' },
  clock: { icon: 'IconClockCog', standIn: 'Clock' },
  no_connection: { icon: 'IconX', standIn: 'X' },
}

/** Block types the canvas draws with bespoke SVG rather than a glyph (none remain unported). */
export const CUSTOM_DRAW_BLOCKS = new Set<string>([])

/**
 * Block types that the PDF renderer draws as vector paths, the same paths as
 * the canvas. They need no glyph, so they are not on the migration work list.
 */
export const VECTOR_DRAW_BLOCKS = new Set([
  'subsystem',
  'transfer_function',
  'discrete_transform',
  'lookup_1d',
  'lookup_2d',
  'saturation_dynamic',
])

/**
 * Block types whose label is built at runtime from parameters and can contain
 * characters the static fallback table does not reveal. Listed explicitly so
 * the work list stays honest about them.
 */
const DYNAMIC_LABEL_BLOCKS: Record<string, string> = {
  units_conversion: 'deg→rad, m/s→kts, … (U+2192); ~90 conversion labels',
  orientation_conversion: 'E→DCM, q→DCM, … (U+2192)',
}

/** Fallback symbol table, mirroring BlockNode's `symbols` map. */
const SYMBOLS: Record<string, string> = {
  sum: '∑',
  multiply: '×',
  divide: '÷',
  abs: '|x|',
  square: 'x²',
  uminus: '-x',
  sign: 'sgn',
  source: '~',
  matrix_multiply: '⊗',
  mux: '▦',
  demux: '▥',
  trig: 'sin(x)',
  cross: 'A×B',
  dot: 'A·B',
  mag: '‖v‖',
  if: '?:',
  transpose: 'Aᵀ',
  evaluate: 'f(x)',
  condition: 'x1?',
  orientation_conversion: 'E↔DCM',
  units_conversion: 'Units',
  body2quaternion_rates: 'ω→q̇',
  unit_delay: 'z⁻¹',
  derivative: 'du/dt',
  variable_transport_delay: 'u(t-d)',
  iteration_index: 'i',
  for_iterator_subsystem: 'For',
  relay: 'Relay',
  rate_limiter: 'd/dt⊏',
  quantizer: 'Q',
  selector: 'Sel',
  data_store_write: 'DS↓',
  data_store_read: 'DS↑',
  edge_detect: '⌃',
  atmosphere: 'Atm',
  sheet_label_sink: '↓',
  sheet_label_source: '↑',
}

function textGlyph(text: string, fontSize = 10, mono = false): GlyphSpec {
  return { kind: needsRaster(text) ? 'raster' : 'text', text, fontSize, mono }
}

/**
 * Decide how a block's symbol should be drawn in the PDF. Mirrors the
 * branching in BlockNode's getBlockSymbol, minus the JSX.
 */
export function getGlyphSpec(block: BlockData): GlyphSpec {
  const type = block.type
  const params = block.parameters || {}

  if (CUSTOM_DRAW_BLOCKS.has(type) || VECTOR_DRAW_BLOCKS.has(type)) return { kind: 'draw' }

  if (ICON_BLOCKS[type]) {
    const standIn = ICON_BLOCKS[type].standIn
    return { kind: 'icon', text: standIn, fontSize: standIn.length > 3 ? 8 : 12 }
  }

  // Input / output ports show the port name.
  if (type === 'input_port' || type === 'output_port') {
    const name = params.portName || params.signalName || block.name || ''
    return textGlyph(String(name), 9)
  }

  // Sheet labels: arrow over the signal name.
  if (type === 'sheet_label_sink' || type === 'sheet_label_source') {
    const arrow = type === 'sheet_label_sink' ? '↓' : '↑'
    const signal = String(params.signalName || '')
    const label = signal ? `${arrow} ${signal}` : arrow
    return textGlyph(label, 8)
  }

  // Constant sources display their value, or the parameter they reference.
  if (type === 'source' && params.value !== undefined) {
    if (params.useParameter && params.parameterName) {
      return textGlyph(String(params.parameterName), 9, true)
    }
    const value = params.value
    if (Array.isArray(value) && value.length > 0 && Array.isArray(value[0])) {
      return textGlyph(`${value.length}×${value[0].length} matrix`, 8, true)
    }
    return textGlyph(Array.isArray(value) ? `[${value.join(', ')}]` : String(value), 9, true)
  }

  if (type === 'scale') return textGlyph(String(params.gain ?? 'K'), 11)

  if (type === 'for_iterator_subsystem') {
    const n = params.iterationLimit ?? 1
    return textGlyph(`For ${n}`, 9, true)
  }

  if (type === 'mux' || type === 'demux') {
    const rows = params.rows ?? 2
    const cols = params.cols ?? 2
    return textGlyph(`${rows}×${cols}`, 9)
  }

  // Expressions are returned in full. Shortening is the renderer's decision,
  // gated on the export's allowTruncation setting -- and an ellipsis here also
  // forced these glyphs down the rasterisation path, U+2026 being outside
  // WinAnsiEncoding.
  if (type === 'evaluate') {
    return textGlyph(String(params.expression || 'in(0)'), 7, true)
  }

  if (type === 'condition') {
    return textGlyph(`x1 ${params.condition || '> 0'}`, 7, true)
  }

  if (type === 'trig') {
    const fn = String(params.function || 'sin')
    const display: Record<string, string> = {
      sin: 'sin(x)', cos: 'cos(x)', tan: 'tan(x)',
      atan: 'atan(x)', atan2: 'atan2(y,x)', sincos: 'sincos(x)',
    }
    return textGlyph(display[fn] || fn, 9, true)
  }

  if (type === 'orientation_conversion') {
    const t = String(params.conversionType || 'euler_to_dcm')
    const display: Record<string, string> = {
      euler_to_dcm: 'E→DCM', dcm_to_euler: 'DCM→E',
      euler_to_quat: 'E→q', dcm_to_quat: 'DCM→q',
      quat_to_euler: 'q→E', quat_to_dcm: 'q→DCM',
    }
    return textGlyph(display[t] || t, 8, true)
  }

  if (type === 'units_conversion') {
    // The canvas maps ~90 conversion ids to arrow labels; the id itself is a
    // faithful and WinAnsi-safe stand-in, so derive the label from it.
    const t = String(params.conversionType || 'deg_to_rad')
    const [from, to] = t.split('_to_')
    return textGlyph(from && to ? `${from}→${to}` : t, 8, true)
  }

  return textGlyph(SYMBOLS[type] ?? '?', 11)
}

// --- Migration work list --------------------------------------------------

export interface GlyphWorkItem {
  blockType: string
  reason: 'icon' | 'non-winansi' | 'custom-svg' | 'dynamic-label'
  detail: string
}

/**
 * Block types that still depend on a bitmap or stand-in rather than a real
 * vector glyph. This is the checklist for moving every block to authored SVG.
 */
export function glyphWorkList(): GlyphWorkItem[] {
  const items: GlyphWorkItem[] = []

  for (const [blockType, { icon }] of Object.entries(ICON_BLOCKS)) {
    items.push({ blockType, reason: 'icon', detail: `Tabler ${icon}` })
  }
  for (const blockType of CUSTOM_DRAW_BLOCKS) {
    items.push({ blockType, reason: 'custom-svg', detail: 'bespoke SVG on canvas' })
  }
  for (const [blockType, detail] of Object.entries(DYNAMIC_LABEL_BLOCKS)) {
    items.push({ blockType, reason: 'dynamic-label', detail })
  }
  for (const [blockType, symbol] of Object.entries(SYMBOLS)) {
    if (ICON_BLOCKS[blockType] || CUSTOM_DRAW_BLOCKS.has(blockType)) continue
    if (DYNAMIC_LABEL_BLOCKS[blockType]) continue
    if (!needsRaster(symbol)) continue
    const codepoints = [...symbol]
      .filter(ch => needsRaster(ch))
      .map(ch => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)
      .join(' ')
    items.push({ blockType, reason: 'non-winansi', detail: `${symbol} (${codepoints})` })
  }

  return items.sort((a, b) => a.blockType.localeCompare(b.blockType))
}

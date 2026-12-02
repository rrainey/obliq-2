// Renders a model to a printable PDF.
//
// Draws directly from model data rather than capturing the canvas DOM. That
// keeps output vector (essential at blueprint page sizes, where a 300 DPI
// raster of ARCH E would be ~10800 x 14400 px), and lets sheets that are not
// currently mounted in React Flow be exported.
//
// Block sizes and port offsets come from blockGeometry.ts, the same module the
// canvas renders from, so PDF coordinates cannot drift from what is on screen.

import {
  PDFDocument, PDFFont, PDFPage, StandardFonts, rgb,
  pushGraphicsState, popGraphicsState, rectangle, clip, endPath,
} from 'pdf-lib'
import type { BlockData } from '@/components/BlockNode'
import type { WireData } from '@/components/Wire'
import { PortCountAdapter } from '@/lib/validation/PortCountAdapter'
import {
  getBlockWidth,
  getBlockHeight,
  dataPortGeometry,
  wireEndAt,
  defaultWirePath,
  HANDLE_OUTSET,
  hasSubsystemName,
  SUBSYSTEM_NAME_LABEL,
} from '@/lib/layout/blockGeometry'
import { getGlyphSpec, needsRaster } from './blockGlyphs'
import {
  SATURATION_DYNAMIC_INPUTS, SATURATION_DYNAMIC_PORT_NAME_PX, SATURATION_DYNAMIC_SYMBOL,
} from '@/lib/blocks/SaturationDynamicBlockModule'
import {
  computeWireDecorations, polylineWithHops, wireLineCount, type DecorationWire,
} from '@/lib/wireDecorations'
import { resolvePageSize, type PageOrientation } from './pageSizes'
import type { ExportPlan, ExportSheet, ExportSubsystem, PrintScope } from './sheetTree'
import { drawPdfPlotColumn, plotsPerColumn, type PdfPlot } from './pdfPlot'

export type PdfScaling = '100' | '50' | 'fit'

export interface PdfExportOptions {
  fileName: string
  orientation: PageOrientation
  pageSizeId: string
  scaling: PdfScaling
  /** Shrink oversized sheets to the printable area regardless of `scaling`. */
  fitLargeSheets: boolean
  scope: PrintScope
  includeSubsystemSummaries: boolean
  /**
   * Put each sheet's Signal Display plots (from the last run, see
   * PdfRenderContext.plotResults) in a column on the right of its page.
   */
  includePlotResults?: boolean
  /**
   * Text the user permits to be shortened with an ellipsis. Both off by
   * default: truncated text cannot be found by a reader searching the PDF.
   */
  allowTruncation: {
    blockNames: boolean
    /** Port-name labels and in-block expression/symbol text. */
    inBlockText: boolean
  }
}

export const DEFAULT_PDF_OPTIONS: Omit<PdfExportOptions, 'fileName'> = {
  orientation: 'landscape',
  pageSizeId: 'letter',
  scaling: '100',
  fitLargeSheets: false,
  scope: 'model',
  includeSubsystemSummaries: false,
  includePlotResults: false,
  allowTruncation: { blockNames: false, inBlockText: false },
}

export interface PdfRenderContext {
  modelName: string
  /** The print date: the PDF's creation and modification dates, and the footer date. */
  printedAt: Date
  /**
   * The footer's date text. When absent, printedAt is formatted for the
   * runtime's locale and time zone (the editor). The command line gives a
   * fixed text with --date, so that the file does not depend on the locale.
   */
  footerDate?: string
  /**
   * Wire signal types, keyed by wire id. Wires whose type is known are drawn
   * as bundles: single line for scalars, double for vectors/1D arrays, triple
   * for matrices. Wires without an entry render as scalars. Callers should
   * populate this with propagateSignalTypesMultiSheet's output.
   */
  signalTypes?: Map<string, { type: string }>
  /** Signal Display plots from the last run, by sheet id (for includePlotResults). */
  plotResults?: Map<string, PdfPlot[]>
  /**
   * Rasterises a string that Helvetica cannot draw, returning PNG bytes plus
   * pixel dimensions. Supplied by the browser (canvas-backed); omit in tests
   * and such glyphs fall back to a WinAnsi transliteration.
   */
  rasterizeGlyph?: (text: string, fontSizePt: number) => Promise<{
    png: Uint8Array
    width: number
    height: number
  } | null>
}

const MARGIN = 36           // 0.5in page margin
/** Footer height with only the single info line present. */
const FOOTER_HEIGHT = 24
const FOOTER_FONT_SIZE = 8
/** Vertical advance between footer lines. */
const FOOTER_LINE_HEIGHT = 11

// Mirrors the canvas palette and stroke weights so print matches screen.
const GRAY = rgb(0.45, 0.45, 0.45)
const BLACK = rgb(0.1, 0.1, 0.1)
/** Medium gray for wires (Tailwind gray-500). */
const WIRE = rgb(0.42, 0.45, 0.50)
/** Block border, matching Tailwind border-gray-400 (#9ca3af). */
const BLOCK_BORDER = rgb(0.61, 0.64, 0.69)
/** Port-name labels, matching the canvas' #374151. */
const LABEL = rgb(0.22, 0.25, 0.32)

const BLOCK_BORDER_WIDTH = 2   // Tailwind border-2
const BLOCK_CORNER_RADIUS = 8  // Tailwind rounded-lg
const WIRE_WIDTH = 2           // CustomEdge default strokeWidth
/**
 * How far apart parallel wire copies sit, in multiples of the line thickness.
 * 1.75x thickness reads as clearly distinct lines rather than one thick line.
 */
const WIRE_BUNDLE_SPACING = 1.75

/** How many parallel lines a wire's data type gets on the page (wireDecorations.ts). */
export { wireLineCount }
const PORT_LABEL_GAP = 12      // canvas margin between block edge and label
const NAME_FONT_SIZE = 8       // canvas block name is 0.5rem
const PORT_LABEL_FONT_SIZE = 8 // canvas .port-name-label is 0.5rem
// The canvas lifts port labels clear of their wire (see the `top` offsets on
// .port-name-label in BlockNode); mirror that so labels never sit on a line.
const PORT_LABEL_RISE = 7      // input labels
const PORT_LABEL_RISE_OUT = 9  // output labels

/** SVG path for a rounded rectangle anchored at the origin. */
export function roundedRectPath(w: number, h: number, r: number): string {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  if (radius === 0) return `M 0 0 H ${w} V ${h} H 0 Z`
  return [
    `M ${radius} 0`,
    `H ${w - radius}`,
    `A ${radius} ${radius} 0 0 1 ${w} ${radius}`,
    `V ${h - radius}`,
    `A ${radius} ${radius} 0 0 1 ${w - radius} ${h}`,
    `H ${radius}`,
    `A ${radius} ${radius} 0 0 1 0 ${h - radius}`,
    `V ${radius}`,
    `A ${radius} ${radius} 0 0 1 ${radius} 0`,
    'Z',
  ].join(' ')
}

/**
 * Stadium / pill outline used for Input and Output Port blocks, matching the
 * terminator path BlockNode draws (2px inset, semicircular ends).
 */
export function terminatorPath(w: number, h: number): string {
  const r = h / 2
  const ar = Math.max(0.1, r - 2)
  return [
    `M ${r} 2`,
    `L ${w - r} 2`,
    `A ${ar} ${ar} 0 0 1 ${w - r} ${h - 2}`,
    `L ${r} ${h - 2}`,
    `A ${ar} ${ar} 0 0 1 ${r} 2`,
    'Z',
  ].join(' ')
}

/** Filled triangular arrowhead pointing right, tip at the origin. */
export function arrowHeadPath(length: number, halfWidth: number): string {
  return `M 0 0 L ${-length} ${-halfWidth} L ${-length} ${halfWidth} Z`
}

const TERMINATOR_TYPES = new Set(['input_port', 'output_port'])

/** Last-resort mapping so a missing rasterizer still yields readable output. */
const TRANSLITERATE: Record<string, string> = {
  '∑': 'SUM', '∫': 'INT', '⊗': '(x)', '▦': '[#]', '▥': '[=]',
  '‖': '||', 'ᵀ': 'T', '⁻': '-', '¹': '1', '⊏': '[', '⌃': '^',
  '↓': 'v', '↑': '^', '→': '->', '↔': '<->', 'ω': 'w', '̇': '.',
  '…': '...', '×': 'x', '·': '.',
}

function transliterate(text: string): string {
  return [...text].map(ch => TRANSLITERATE[ch] ?? (needsRaster(ch) ? '?' : ch)).join('')
}

/**
 * Draws the 1D / 2D lookup-table plot inside a block body, mirroring the SVG
 * BlockNode renders on the canvas: light-gray L-shaped axes with the curve(s)
 * plotted in a darker gray. For 2D, one polyline per row of the output table,
 * all sharing a common y-scale so they can be compared. Coordinates come in as
 * unscaled block dimensions and PDF anchor; the function applies the page
 * scale itself so the plot tracks the block outline.
 */
export function drawLookupPlot(
  p: PDFPage,
  block: BlockData,
  x: number,
  yTop: number,
  bodyWidth: number,
  bodyHeight: number,
  scale: number,
): void {
  // Canvas SVG is 60x40 with 4px padding inside an 80x60 body. Reuse those
  // numbers when there is room; otherwise shrink to fit a resized block.
  const plotW = Math.min(60, Math.max(0, bodyWidth - 8))
  const plotH = Math.min(40, Math.max(0, bodyHeight - 8))
  if (plotW < 12 || plotH < 12) return

  const parameters = block.parameters || {}
  const originX = x + ((bodyWidth - plotW) / 2) * scale
  const originYTop = yTop - ((bodyHeight - plotH) / 2) * scale

  const pxAt = (v: number) => originX + v * scale
  const pyFromTop = (v: number) => originYTop - v * scale

  const AXIS = rgb(0.615, 0.639, 0.686)  // #9ca3af
  const CURVE = rgb(0.42, 0.44, 0.50)    // #6b7280
  const axisThickness = Math.max(0.25, 1 * scale)
  const curveThickness = Math.max(0.4, 1.5 * scale)

  const pad = 4
  const innerW = plotW - 2 * pad
  const innerH = plotH - 2 * pad

  // L-shaped axes at the left/bottom of the plot.
  p.drawLine({
    start: { x: pxAt(pad), y: pyFromTop(pad) },
    end:   { x: pxAt(pad), y: pyFromTop(plotH - pad) },
    thickness: axisThickness, color: AXIS,
  })
  p.drawLine({
    start: { x: pxAt(pad), y: pyFromTop(plotH - pad) },
    end:   { x: pxAt(plotW - pad), y: pyFromTop(plotH - pad) },
    thickness: axisThickness, color: AXIS,
  })

  const plotPolyline = (
    xs: number[], ys: number[],
    xMin: number, xMax: number, yMin: number, yMax: number,
  ) => {
    if (xs.length < 2) return
    const xR = xMax - xMin || 1
    const yR = yMax - yMin || 1
    let prev: { x: number; y: number } | null = null
    for (let i = 0; i < xs.length; i++) {
      const yv = ys[i] ?? 0
      const localX = pad + ((xs[i] - xMin) / xR) * innerW
      const localY = pad + innerH - ((yv - yMin) / yR) * innerH
      const pt = { x: pxAt(localX), y: pyFromTop(localY) }
      if (prev) {
        p.drawLine({ start: prev, end: pt, thickness: curveThickness, color: CURVE })
      }
      prev = pt
    }
  }

  if (block.type === 'lookup_1d') {
    const inputValues = Array.isArray(parameters.inputValues)
      ? (parameters.inputValues as number[]) : [0, 1, 2]
    const outputValues = Array.isArray(parameters.outputValues)
      ? (parameters.outputValues as number[]) : [0, 1, 4]
    if (inputValues.length < 2) return
    plotPolyline(
      inputValues, outputValues,
      Math.min(...inputValues), Math.max(...inputValues),
      Math.min(...outputValues), Math.max(...outputValues),
    )
    return
  }

  if (block.type === 'lookup_2d') {
    const input1Values = Array.isArray(parameters.input1Values)
      ? (parameters.input1Values as number[]) : [0, 1, 2]
    const input2Values = Array.isArray(parameters.input2Values)
      ? (parameters.input2Values as number[]) : [0, 1]
    const outputTable = Array.isArray(parameters.outputTable)
      ? (parameters.outputTable as number[][]) : [[0, 1, 4], [1, 2, 5]]
    if (input1Values.length < 2) return
    // Curves share a y-scale so they can be compared, matching the canvas.
    let yMin = Infinity, yMax = -Infinity
    for (const row of outputTable) {
      if (!Array.isArray(row)) continue
      for (const v of row) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue
        if (v < yMin) yMin = v
        if (v > yMax) yMax = v
      }
    }
    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) return
    const xMin = Math.min(...input1Values), xMax = Math.max(...input1Values)
    for (let rowIdx = 0; rowIdx < input2Values.length; rowIdx++) {
      const row = outputTable[rowIdx]
      if (!Array.isArray(row)) continue
      plotPolyline(input1Values, row, xMin, xMax, yMin, yMax)
    }
  }
}

/**
 * Coefficient list -> flat sequence of text chunks in the same order and form
 * that BlockNode's renderTransferFunction / renderDiscreteTransform lays out
 * on the canvas: coefficient (with sign) plus variable, followed by an
 * exponent chunk drawn smaller and lifted. Unit coefficients drop the "1"
 * except at power 0. An all-zero polynomial becomes a single "0".
 */
interface PolyChunk {
  text: string
  /** Font size in points (superscripts are smaller). */
  size: number
  /** Baseline offset in points above the row baseline (0 for regular). */
  rise: number
}

export function polynomialChunks(
  coeffs: number[], variable: 's' | 'z', size: number,
): PolyChunk[] {
  const chunks: PolyChunk[] = []
  const degree = coeffs.length - 1
  let placed = 0

  coeffs.forEach((coeff, index) => {
    if (coeff === 0) return
    const power = degree - index
    const isFirst = placed === 0
    placed++

    const absCoeff = Math.abs(coeff)
    // Hide a unit coefficient except when it is the whole term.
    const coeffStr = (absCoeff === 1 && power > 0) ? '' : String(absCoeff)

    // Sign / leading minus. Negatives always get a '-', positives get '+' only
    // when they follow another term. (BlockNode's canvas version drops the '-'
    // on a non-first negative, which is a rendering bug we deliberately fix
    // here — an unsigned mid-term negative reads as a positive.)
    let prefix = ''
    if (coeff < 0) prefix = '-'
    else if (!isFirst) prefix = '+'

    const mainText = prefix + coeffStr + (power >= 1 ? variable : '')
    if (mainText) chunks.push({ text: mainText, size, rise: 0 })
    if (power >= 2) {
      chunks.push({ text: String(power), size: size * 0.65, rise: size * 0.45 })
    }
  })

  if (chunks.length === 0) chunks.push({ text: '0', size, rise: 0 })
  return chunks
}

/**
 * Renders a Saturation Dynamic block as the canvas does: the saturation
 * characteristic on two axes in the centre (vector paths), and the names of
 * the input ports (up, u, lo) inside the body, next to each input port. On a
 * flipped block the inputs, and thus the names, are on the right edge.
 */
export function drawSaturationDynamic(
  p: PDFPage, block: BlockData, font: PDFFont,
  x: number, yTop: number, bodyWidth: number, bodyHeight: number, inputs: number, scale: number,
): void {
  const S = SATURATION_DYNAMIC_SYMBOL
  const origin = {
    x: x + (bodyWidth * scale) / 2 - (S.width / 2) * scale,
    y: yTop - (bodyHeight * scale) / 2 + (S.height / 2) * scale,
  }
  for (const d of S.axes) {
    p.drawSvgPath(d, { ...origin, scale, borderColor: BLACK, borderWidth: 0.75, borderOpacity: 0.5 })
  }
  p.drawSvgPath(S.curve, { ...origin, scale, borderColor: BLACK, borderWidth: 1.5 })

  const size = SATURATION_DYNAMIC_PORT_NAME_PX * scale
  if (size < 3) return
  for (let i = 0; i < Math.min(inputs, SATURATION_DYNAMIC_INPUTS.length); i++) {
    const g = dataPortGeometry(block, 'input', i, inputs, bodyWidth, bodyHeight)
    const text = SATURATION_DYNAMIC_INPUTS[i].label
    const tw = font.widthOfTextAtSize(text, size)
    p.drawText(text, {
      x: g.side === 'left' ? x + 4 * scale : x + (bodyWidth - 4) * scale - tw,
      y: yTop - g.y * scale - size * 0.35,
      size, font, color: LABEL,
    })
  }
}

/**
 * Renders a transfer-function or discrete-transform block: numerator over
 * denominator polynomials with a fraction bar between them, mirroring what
 * BlockNode draws on the canvas. Uses `s` for `transfer_function`, `z` for
 * `discrete_transform`.
 */
export function drawTransferFunction(
  p: PDFPage, block: BlockData, font: PDFFont,
  x: number, yTop: number, bodyWidth: number, bodyHeight: number, scale: number,
): void {
  const params = block.parameters || {}
  const isDiscrete = block.type === 'discrete_transform'
  const numerator = Array.isArray(params.numerator)
    ? (params.numerator as number[]) : [1]
  const denominator = Array.isArray(params.denominator)
    ? (params.denominator as number[]) : (isDiscrete ? [1, -0.5] : [1, 1])
  const variable: 's' | 'z' = isDiscrete ? 'z' : 's'

  // Base text size chosen to match the canvas' text-xs feel at 100% scale
  // (~8pt inside an 80x60 block); shrinks with page scaling.
  const size = 8 * scale
  if (size < 3.5) return

  const numChunks = polynomialChunks(numerator, variable, size)
  const denChunks = polynomialChunks(denominator, variable, size)

  const centerX = x + (bodyWidth * scale) / 2
  const midY = yTop - (bodyHeight * scale) / 2

  const widthOf = (chunks: PolyChunk[]) =>
    chunks.reduce((sum, c) => sum + font.widthOfTextAtSize(c.text, c.size), 0)

  const drawRow = (chunks: PolyChunk[], baselineY: number) => {
    const total = widthOf(chunks)
    let cursor = centerX - total / 2
    for (const c of chunks) {
      p.drawText(c.text, {
        x: cursor,
        y: baselineY + c.rise,
        size: c.size,
        font,
        color: BLACK,
      })
      cursor += font.widthOfTextAtSize(c.text, c.size)
    }
  }

  // Numerator sits just above midY, denominator just below, each cleared of
  // the bar by a small fraction of the text size.
  drawRow(numChunks, midY + size * 0.28)
  drawRow(denChunks, midY - size * 0.9)

  const numWidth = widthOf(numChunks)
  const denWidth = widthOf(denChunks)
  const barWidth = Math.max(numWidth, denWidth) + 4 * scale
  p.drawLine({
    start: { x: centerX - barWidth / 2, y: midY },
    end:   { x: centerX + barWidth / 2, y: midY },
    thickness: Math.max(0.4, 0.8 * scale),
    color: BLACK,
  })
}

interface Metrics {
  width: number
  height: number
  inputs: number
  outputs: number
}

function measure(block: BlockData): Metrics {
  const counts = PortCountAdapter.getPortCounts(block)
  const outputs = block.type === 'output_port' ? 0 : counts.outputCount
  const inputs = counts.inputCount
  return {
    width: getBlockWidth(block),
    height: getBlockHeight(block, inputs, outputs),
    inputs,
    outputs,
  }
}

/**
 * Whether a block shows port-name labels, mirroring BlockNode: opt-in via the
 * showPortNames parameter, always on for body2quaternion_rates, never for
 * multiply.
 */
export function showsPortNames(block: BlockData): boolean {
  if (block.type === 'multiply') return false
  return Boolean(block.parameters?.showPortNames) || block.type === 'body2quaternion_rates'
}

/**
 * Label for one port, following the same precedence as the canvas: subsystems
 * name their own ports, body2quaternion_rates has fixed names, and everything
 * else borrows the name of a directly connected Input/Output Port block.
 */
export function portLabel(
  block: BlockData,
  index: number,
  isInput: boolean,
  blocks: BlockData[],
  wires: WireData[],
): string | null {
  if (block.type === 'subsystem' || block.type === 'for_iterator_subsystem') {
    const names = isInput ? block.parameters?.inputPorts : block.parameters?.outputPorts
    return Array.isArray(names) ? (names[index] ?? null) : null
  }
  if (block.type === 'body2quaternion_rates') {
    return isInput ? (['q', 'P', 'Q', 'R'][index] ?? null) : 'q̇'
  }
  // Output labels are suppressed for sum blocks on the canvas.
  if (!isInput && block.type === 'sum') return null

  const wire = wires.find(w =>
    isInput
      ? w.targetBlockId === block.id && w.targetPortIndex === index
      : w.sourceBlockId === block.id && w.sourcePortIndex === index
  )
  if (!wire) return null
  const otherId = isInput ? wire.sourceBlockId : wire.targetBlockId
  const other = blocks.find(b => b.id === otherId)
  if (!other) return null
  if (other.type !== 'input_port' && other.type !== 'output_port') return null
  return other.parameters?.portName || other.parameters?.signalName || other.name || null
}

interface Bounds { minX: number; minY: number; maxX: number; maxY: number }

/** Room reserved either side of a block that prints port-name labels. */
const PORT_LABEL_RESERVE = 60

/**
 * The drawn polyline of a wire, from the source block edge to the target
 * block edge. Without waypoints this is the canvas' default path
 * (defaultWirePath() in blockGeometry.ts), with the port sides of
 * dataPortGeometry(): a flipped block has its inputs on the right edge and its
 * outputs on the left edge. The wire ends at the block edge; the port stub
 * covers the HANDLE_OUTSET px between the edge and the canvas wire end.
 */
export function wirePoints(
  wire: WireData,
  src: BlockData,
  tgt: BlockData,
  metrics: Map<string, Metrics>,
): Array<{ x: number; y: number }> {
  const sm = metrics.get(src.id)!
  const tm = metrics.get(tgt.id)!
  const sp = { x: src.position?.x ?? 0, y: src.position?.y ?? 0 }
  const tp = { x: tgt.position?.x ?? 0, y: tgt.position?.y ?? 0 }
  const s = wireEndAt(src, sp, 'output', Math.max(0, wire.sourcePortIndex), sm.outputs, sm.width, sm.height)
  const t = wireEndAt(tgt, tp, 'input', Math.max(0, wire.targetPortIndex), tm.inputs, tm.width, tm.height)
  const waypoints = wire.routing?.waypoints
  const pts = waypoints && waypoints.length > 0
    ? [{ x: s.x, y: s.y }, ...waypoints.map(q => ({ x: q.x, y: q.y })), { x: t.x, y: t.y }]
    : defaultWirePath(s, t, wire.routing?.midpointOffset ?? 0, {
        source: { ...sp, w: sm.width, h: sm.height },
        target: { ...tp, w: tm.width, h: tm.height },
      }).map(q => ({ x: q.x, y: q.y }))
  // From the block edges
  pts[0] = { x: s.x - s.dir * HANDLE_OUTSET, y: s.y }
  pts[pts.length - 1] = { x: t.x - t.dir * HANDLE_OUTSET, y: t.y }
  return pts
}

function sheetBounds(blocks: BlockData[], metrics: Map<string, Metrics>, wires: WireData[] = []): Bounds {
  const b: Bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const block of blocks) {
    const m = metrics.get(block.id)!
    const x = block.position?.x ?? 0
    const y = block.position?.y ?? 0
    // Port stubs and, where enabled, labels extend past the block body.
    const pad = showsPortNames(block) ? PORT_LABEL_RESERVE : 8
    b.minX = Math.min(b.minX, x - pad)
    b.minY = Math.min(b.minY, y - 14) // block name renders above the body
    b.maxX = Math.max(b.maxX, x + m.width + pad)
    b.maxY = Math.max(b.maxY, y + m.height)
  }
  // Wires that go outside the blocks (around a block, or a feedback path)
  const byId = new Map(blocks.map(block => [block.id, block]))
  for (const wire of wires) {
    const src = byId.get(wire.sourceBlockId), tgt = byId.get(wire.targetBlockId)
    if (!src || !tgt || src.type === 'comment' || tgt.type === 'comment' || wire.targetPortIndex < 0) continue
    for (const q of wirePoints(wire, src, tgt, metrics)) {
      b.minX = Math.min(b.minX, q.x - 4)
      b.maxX = Math.max(b.maxX, q.x + 4)
      b.minY = Math.min(b.minY, q.y - 4)
      b.maxY = Math.max(b.maxY, q.y + 4)
    }
  }
  if (!Number.isFinite(b.minX)) return { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  return b
}

/** Truncate to fit a width, appending an ellipsis when it does not. */
function fitText(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text
  let lo = 0, hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (font.widthOfTextAtSize(text.slice(0, mid) + '...', size) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo) + '...'
}

/**
 * Break text onto as many lines as it needs, never shortening it. A single
 * word wider than `maxWidth` is left to overflow rather than be cut -- the
 * footer's subsystem path must stay searchable in the produced PDF.
 */
export function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(' ').filter(w => w.length > 0)
  if (words.length === 0) return []
  const lines: string[] = []
  let line = words[0]
  for (let i = 1; i < words.length; i++) {
    const candidate = `${line} ${words[i]}`
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate
    } else {
      lines.push(line)
      line = words[i]
    }
  }
  lines.push(line)
  return lines
}

/** Line advance of in-block text, as a multiple of the font size. */
const IN_BLOCK_LINE_HEIGHT = 1.15
/** The smallest font size that fitInBox goes down to, in points. */
const IN_BLOCK_MIN_SIZE = 1

/**
 * Lines and a font size that put `text` inside a box of maxWidth x maxHeight
 * points, without shortening it (the PDF stays searchable). Text that fits
 * keeps `size`. Text without spaces (a gain such as 1.3333333333333333) stays
 * on one line at a smaller size. Text with spaces (an expression) breaks onto
 * more lines, and gets smaller only when the lines are too tall for the box.
 * The size does not go below IN_BLOCK_MIN_SIZE; at that size the text can
 * still be larger than the box.
 */
export function fitInBox(
  text: string, font: PDFFont, size: number, maxWidth: number, maxHeight: number,
): { lines: string[]; size: number } {
  const width = font.widthOfTextAtSize(text, size)
  if (width <= maxWidth) return { lines: [text], size }
  if (!text.includes(' ')) {
    return { lines: [text], size: Math.max(IN_BLOCK_MIN_SIZE, size * (maxWidth / width)) }
  }
  let s = size
  for (;;) {
    const lines = wrapBreakingWords(text, font, s, maxWidth)
    const fits = lines.length * s * IN_BLOCK_LINE_HEIGHT <= maxHeight
    if (fits || s * 0.9 < IN_BLOCK_MIN_SIZE) return { lines, size: s }
    s *= 0.9
  }
}

/** Tabler IconCube (MIT), 24-unit viewBox, stroked: the canvas' subsystem symbol. */
const CUBE_ICON_PATHS = [
  'M21 16.008v-8.018a1.98 1.98 0 0 0 -1 -1.717l-7 -4.008a2.016 2.016 0 0 0 -2 0l-7 4.008c-.619 .355 -1 1.01 -1 1.718v8.018c0 .709 .381 1.363 1 1.717l7 4.008a2.016 2.016 0 0 0 2 0l7 -4.008c.619 -.355 1 -1.01 1 -1.718',
  'M12 22v-10',
  'M12 12l8.73 -5.04',
  'M3.27 6.96l8.73 5.04',
]

/**
 * wrapText, plus breaking any single word wider than the line across lines,
 * like the canvas' overflow-wrap: anywhere.
 */
export function wrapBreakingWords(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const out: string[] = []
  for (const line of wrapText(text, font, size, maxWidth)) {
    let rest = line
    while (rest.length > 1 && font.widthOfTextAtSize(rest, size) > maxWidth) {
      let n = rest.length - 1
      while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > maxWidth) n--
      out.push(rest.slice(0, n))
      rest = rest.slice(n)
    }
    out.push(rest)
  }
  return out
}

/**
 * The owning subsystem's path, i.e. the page's breadcrumb without the sheet
 * name on the end. Null for a top-level sheet, which has no subsystem above it
 * and so gets a single-line footer.
 */
export function subsystemPathOf(path: string[]): string | null {
  return path.length > 1 ? path.slice(0, -1).join(' / ') : null
}

export function sheetNameOf(path: string[]): string {
  return path.length > 0 ? path[path.length - 1] : ''
}

/** Footer grows upward as the subsystem path wraps onto more lines. */
export function footerHeightForLines(pathLineCount: number): number {
  return FOOTER_HEIGHT + pathLineCount * FOOTER_LINE_HEIGHT
}

export async function renderModelToPdf(
  plan: ExportPlan,
  options: PdfExportOptions,
  ctx: PdfRenderContext,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.setTitle(ctx.modelName)
  doc.setCreator('obliq-2')
  doc.setProducer('obliq-2')
  // Dates from the context, not the clock: the same input gives the same file.
  doc.setCreationDate(ctx.printedAt)
  doc.setModificationDate(ctx.printedAt)

  const helv = await doc.embedFont(StandardFonts.Helvetica)
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold)
  const mono = await doc.embedFont(StandardFonts.Courier)

  // Truncation is opt-in per category: shortened text cannot be found by a
  // reader searching the PDF, so by default everything renders in full and is
  // simply allowed to overflow its block. Callers may re-enable it to keep
  // dense sheets legible without zooming.
  const allowTruncation = options.allowTruncation ?? { blockNames: false, inBlockText: false }
  const fitIf = (allowed: boolean) =>
    (text: string, font: PDFFont, size: number, maxWidth: number) =>
      allowed ? fitText(text, font, size, maxWidth) : text
  const fitBlockName = fitIf(allowTruncation.blockNames)
  const fitInBlock = fitIf(allowTruncation.inBlockText)

  const page = resolvePageSize(options.pageSizeId, options.orientation)
  const contentWidth = page.width - MARGIN * 2

  const footerDate = ctx.footerDate ?? ctx.printedAt.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  // Page numbering is not known while pages are still being drawn, so reserve
  // a worst-case width. Over-reserving a few points is harmless; letting the
  // footer height change once the count is known would not be.
  const footerRightSample = `${footerDate}    Page 9999 of 9999`

  /**
   * Resolves the whole footer for a page: the wrapped subsystem path, and
   * whether the sheet name fits between the model name and the date or needs a
   * line of its own. Both the drawing area and addFooter read this, so they
   * cannot disagree about how tall the footer is.
   */
  const footerLayoutFor = (path: string[]) => {
    const sub = subsystemPathOf(path)
    const pathLines = sub ? wrapText(sub, helvBold, FOOTER_FONT_SIZE, contentWidth) : []

    const leftWidth = helv.widthOfTextAtSize(
      fitText(ctx.modelName, helv, FOOTER_FONT_SIZE, contentWidth * 0.3), FOOTER_FONT_SIZE)
    const rightWidth = helv.widthOfTextAtSize(footerRightSample, FOOTER_FONT_SIZE)
    const gap = contentWidth - leftWidth - rightWidth - 16
    const sheetWidth = helv.widthOfTextAtSize(sheetNameOf(path), FOOTER_FONT_SIZE)
    // Never squeeze or clip the sheet name; give it its own line instead.
    const sheetOnOwnLine = sheetWidth > gap

    const extraLines = pathLines.length + (sheetOnOwnLine ? 1 : 0)
    return {
      pathLines,
      sheetOnOwnLine,
      gapStart: MARGIN + leftWidth + 8,
      gapWidth: Math.max(0, gap),
      height: footerHeightForLines(extraLines),
    }
  }

  /**
   * Drawing area for a page. The footer grows as the subsystem path wraps, so
   * this has to be resolved per page rather than once for the document.
   */
  const printableFor = (path: string[]) => {
    const footerHeight = footerLayoutFor(path).height
    return {
      x: MARGIN,
      y: MARGIN + footerHeight,
      width: contentWidth,
      height: page.height - MARGIN * 2 - footerHeight,
      footerHeight,
    }
  }

  // Cache rasterised glyphs; the same symbol recurs across a model.
  const glyphCache = new Map<string, { img: any; width: number; height: number } | null>()
  const getRaster = async (text: string, size: number) => {
    const key = `${text}@${size}`
    if (glyphCache.has(key)) return glyphCache.get(key)!
    let result: { img: any; width: number; height: number } | null = null
    if (ctx.rasterizeGlyph) {
      try {
        const raster = await ctx.rasterizeGlyph(text, size)
        if (raster) {
          const img = await doc.embedPng(raster.png)
          result = { img, width: raster.width, height: raster.height }
        }
      } catch {
        result = null
      }
    }
    glyphCache.set(key, result)
    return result
  }

  const pages: Array<{ page: PDFPage; path: string[] }> = []

  const addFooter = (p: PDFPage, path: string[], pageNo: number, total: number) => {
    const size = FOOTER_FONT_SIZE
    const infoBaseline = MARGIN - 4
    const layout = footerLayoutFor(path)
    const { pathLines, sheetOnOwnLine } = layout

    p.drawLine({
      start: { x: MARGIN, y: MARGIN + layout.height - 10 },
      end: { x: page.width - MARGIN, y: MARGIN + layout.height - 10 },
      thickness: 0.5,
      color: GRAY,
    })

    // Lines above the info line, top-most first.
    const above: Array<{ text: string; font: PDFFont; color: typeof BLACK; centered: boolean }> = []
    // The owning subsystem's path, in bold and never shortened: an ellipsis
    // here would make the page impossible to find by searching the PDF.
    for (const line of pathLines) {
      above.push({ text: line, font: helvBold, color: BLACK, centered: false })
    }
    if (sheetOnOwnLine) {
      above.push({ text: sheetNameOf(path), font: helv, color: GRAY, centered: true })
    }

    above.forEach((line, i) => {
      const y = infoBaseline + (above.length - i) * FOOTER_LINE_HEIGHT
      const w = line.font.widthOfTextAtSize(line.text, size)
      const x = line.centered ? MARGIN + (contentWidth - w) / 2 : MARGIN
      p.drawText(line.text, { x, y, size, font: line.font, color: line.color })
    })

    // Info line: model name, sheet name (when it fits), date and page number.
    const left = fitText(ctx.modelName, helv, size, contentWidth * 0.3)
    p.drawText(left, { x: MARGIN, y: infoBaseline, size, font: helv, color: GRAY })

    if (!sheetOnOwnLine) {
      const sheet = sheetNameOf(path)
      const sheetWidth = helv.widthOfTextAtSize(sheet, size)
      p.drawText(sheet, {
        x: layout.gapStart + (layout.gapWidth - sheetWidth) / 2,
        y: infoBaseline, size, font: helv, color: GRAY,
      })
    }

    const right = `${footerDate}    Page ${pageNo} of ${total}`
    const rightWidth = helv.widthOfTextAtSize(right, size)
    p.drawText(right, {
      x: page.width - MARGIN - rightWidth,
      y: infoBaseline, size, font: helv, color: GRAY,
    })
  }

  // --- Sheet pages --------------------------------------------------------

  /** This sheet's plots, in the order of their blocks on the sheet (by y, then x). */
  const plotsFor = (sheet: ExportSheet): PdfPlot[] => {
    if (!options.includePlotResults) return []
    const position = new Map(sheet.blocks.map(b => [b.id, b.position ?? { x: 0, y: 0 }]))
    return (ctx.plotResults?.get(sheet.id) ?? [])
      .filter(plot => position.has(plot.blockId) && plot.columns.times.length > 0)
      .sort((a, b) => {
        const pa = position.get(a.blockId)!, pb = position.get(b.blockId)!
        return pa.y - pb.y || pa.x - pb.x
      })
  }

  /**
   * A sheet's page(s). With plot results, the plots go in a column on the
   * right and the diagram fits the area to its left; plots that do not fit
   * continue on further pages for the sheet, each showing the diagram again.
   */
  const drawSheet = async (sheet: ExportSheet) => {
    const printable = printableFor(sheet.path)
    const plots = plotsFor(sheet)
    const newPage = () => {
      const p = doc.addPage([page.width, page.height])
      pages.push({ page: p, path: sheet.path })
      return p
    }
    if (plots.length === 0) {
      await drawDiagram(sheet, newPage(), printable)
      return
    }
    const columnWidth = Math.min(printable.width * 0.5, Math.max(180, printable.width / 3))
    const gap = 14
    const diagramArea = { ...printable, width: printable.width - columnWidth - gap }
    const column = { x: printable.x + printable.width - columnWidth, y: printable.y, width: columnWidth, height: printable.height }
    const perPage = plotsPerColumn(column.height)
    for (let i = 0; i < plots.length; i += perPage) {
      const p = newPage()
      await drawDiagram(sheet, p, diagramArea)
      drawPdfPlotColumn(p, column, plots.slice(i, i + perPage), { regular: helv, bold: helvBold })
    }
  }

  /** Draw a sheet's diagram, scaled and centred in `printable`. */
  const drawDiagram = async (
    sheet: ExportSheet,
    p: PDFPage,
    printable: { x: number; y: number; width: number; height: number }
  ) => {
    const metrics = new Map(sheet.blocks.map(b => [b.id, measure(b)]))
    const bounds = sheetBounds(sheet.blocks, metrics, sheet.connections)
    const contentW = Math.max(1, bounds.maxX - bounds.minX)
    const contentH = Math.max(1, bounds.maxY - bounds.minY)

    let scale = options.scaling === '50' ? 0.5 : 1
    if (options.scaling === 'fit') {
      scale = Math.min(printable.width / contentW, printable.height / contentH)
    } else if (options.fitLargeSheets) {
      const fit = Math.min(printable.width / contentW, printable.height / contentH)
      if (fit < scale) scale = fit
    }

    // Centre the scaled content in the printable area. PDF y grows upward
    // while model y grows downward, so y is flipped here.
    const drawnW = contentW * scale
    const drawnH = contentH * scale
    const offsetX = printable.x + (printable.width - drawnW) / 2
    const offsetTop = printable.y + printable.height - (printable.height - drawnH) / 2

    const tx = (mx: number) => offsetX + (mx - bounds.minX) * scale
    const ty = (my: number) => offsetTop - (my - bounds.minY) * scale

    // A sheet larger than the area (at 100% or 50% without fitLargeSheets)
    // is cut at the edges of the area, so that it cannot cover the footer,
    // the plot column or the page margins.
    const overflows = drawnW > printable.width + 0.01 || drawnH > printable.height + 0.01
    if (overflows) {
      p.pushOperators(
        pushGraphicsState(),
        rectangle(printable.x, printable.y, printable.width, printable.height),
        clip(),
        endPath(),
      )
    }

    // Hop marks where wires of different nets cross, and junction dots, from
    // the same module as the canvas (wireDecorations.ts). Enable and reset
    // wires and wires to a comment are not part of the decorations.
    const blockById = new Map(sheet.blocks.map(b => [b.id, b]))
    const decorationWires: DecorationWire[] = []
    for (const wire of sheet.connections) {
      const src = blockById.get(wire.sourceBlockId), tgt = blockById.get(wire.targetBlockId)
      if (!src || !tgt || wire.targetPortIndex < 0 || src.type === 'comment' || tgt.type === 'comment') continue
      decorationWires.push({
        id: wire.id,
        net: `${wire.sourceBlockId}:${wire.sourcePortIndex}`,
        points: wirePoints(wire, src, tgt, metrics),
        lines: wireLineCount(ctx.signalTypes?.get(wire.id)?.type),
      })
    }
    const decorations = computeWireDecorations(decorationWires)

    // Wires first so blocks sit on top of them.
    for (const wire of sheet.connections) {
      const src = blockById.get(wire.sourceBlockId)
      const tgt = blockById.get(wire.targetBlockId)
      if (!src || !tgt) continue
      const pts = polylineWithHops(wirePoints(wire, src, tgt, metrics), decorations.hops.get(wire.id))

      const wireThickness = Math.max(0.5, WIRE_WIDTH * scale)
      // The arrowhead occupies the last stretch, so stop the final segment
      // short of the port rather than drawing under the head.
      const headLength = Math.max(3, 7 * scale)
      const baseHeadHalfWidth = Math.max(1.5, 3 * scale)

      // A vector/matrix wire is drawn as parallel copies of the same polyline.
      // Look-up degrades to scalar when the type is not known, so unresolved
      // signals never block the export.
      const lineCount = wireLineCount(ctx.signalTypes?.get(wire.id)?.type)
      const spacing = wireThickness * WIRE_BUNDLE_SPACING
      // Offsets centred on zero so the middle line coincides with the original
      // path. Double lines straddle it symmetrically.
      const offsets: number[] = lineCount === 1
        ? [0]
        : lineCount === 2
          ? [-spacing / 2, spacing / 2]
          : [-spacing, 0, spacing]

      // Transform to PDF space first, then compute offsets there. Doing it in
      // canvas space would need to account for ty()'s y-flip.
      const page: Array<{ x: number; y: number }> =
        pts.map(pt => ({ x: tx(pt.x), y: ty(pt.y) }))

      // Right-hand perpendicular of a directed segment; zero vector for degenerate.
      const perp = (a: { x: number; y: number }, b: { x: number; y: number }) => {
        const dx = b.x - a.x, dy = b.y - a.y
        const len = Math.hypot(dx, dy)
        return len < 1e-9 ? { x: 0, y: 0 } : { x: dy / len, y: -dx / len }
      }

      /**
       * Offset a polyline by d perpendicular to itself. At a corner the point
       * moves along the miter (n1 + n2) / (1 + n1 . n2): this is the
       * intersection of the two shifted segments, so the offset polyline stays
       * parallel to the original throughout. For an orthogonal turn it is
       * n1 + n2; for collinear segments (the pieces of a hop arc, or a waypoint
       * on a straight run) it is n.
       */
      const offsetPolyline = (pts: typeof page, d: number) => pts.map((pt, i) => {
        const prevPt = i > 0 ? pts[i - 1] : null
        const nextPt = i < pts.length - 1 ? pts[i + 1] : null
        const n1 = prevPt ? perp(prevPt, pt) : null
        const n2 = nextPt ? perp(pt, nextPt) : null
        let nx = 0, ny = 0
        if (n1 && n2) {
          const k = 1 + n1.x * n2.x + n1.y * n2.y
          if (k < 1e-6) { nx = n1.x; ny = n1.y } else { nx = (n1.x + n2.x) / k; ny = (n1.y + n2.y) / k }
        } else if (n1 ?? n2) {
          nx = (n1 ?? n2)!.x; ny = (n1 ?? n2)!.y
        }
        return { x: pt.x + d * nx, y: pt.y + d * ny }
      })

      for (const d of offsets) {
        const line = offsetPolyline(page, d)
        if (line.length >= 2) {
          const from = line[line.length - 2]
          const to = line[line.length - 1]
          const dx = to.x - from.x
          const dy = to.y - from.y
          const len = Math.hypot(dx, dy)
          if (len > headLength) {
            line[line.length - 1] = {
              x: to.x - (dx / len) * headLength,
              y: to.y - (dy / len) * headLength,
            }
          }
        }
        // One stroked path for each line, so that corners and the pieces of
        // a hop arc join without notches. drawSvgPath measures y downward
        // from its origin, so the page y is negated.
        const d0 = line.map((q, i) => `${i === 0 ? 'M' : 'L'} ${q.x.toFixed(3)} ${(-q.y).toFixed(3)}`).join(' ')
        p.drawSvgPath(d0, { x: 0, y: 0, borderColor: WIRE, borderWidth: wireThickness })
      }

      // Arrowhead at the destination, oriented along the incoming segment.
      // Grow the head to visually cap the whole bundle without any tips
      // poking out either side.
      const last = { x: tx(pts[pts.length - 1].x), y: ty(pts[pts.length - 1].y) }
      const prev = { x: tx(pts[pts.length - 2].x), y: ty(pts[pts.length - 2].y) }
      const angle = Math.atan2(last.y - prev.y, last.x - prev.x)
      const bundleHalfSpan = ((lineCount - 1) * spacing) / 2
      const headHalfWidth = Math.max(baseHeadHalfWidth, bundleHalfSpan + baseHeadHalfWidth * 0.8)
      p.drawSvgPath(arrowHeadPath(headLength, headHalfWidth), {
        x: last.x,
        y: last.y,
        color: WIRE,
        borderWidth: 0,
        rotate: { type: 'radians', angle: -angle } as any,
      })
    }

    // Junction dots, on top of the wires, in the wire colour
    for (const j of decorations.junctions) {
      p.drawCircle({ x: tx(j.x), y: ty(j.y), size: Math.max(0.75, j.radius * scale), color: WIRE, borderWidth: 0 })
    }

    for (const block of sheet.blocks) {
      if (block.type === 'comment') continue
      const m = metrics.get(block.id)!
      const bx = block.position?.x ?? 0
      const by = block.position?.y ?? 0

      const x = tx(bx)
      const yTop = ty(by)
      const w = m.width * scale
      const h = m.height * scale

      // Body outline: Input/Output Port blocks use the stadium terminator
      // shape; everything else is a rounded rectangle, matching the canvas.
      //
      // drawSvgPath multiplies borderWidth by its `scale` option, so the width
      // handed to it must be divided by the scale to land on the page at the
      // intended thickness. Passing an already-scaled width squares it, which
      // at large scales produced a stroke wide enough to overhang the footer.
      const onPageBorder = Math.max(0.4, BLOCK_BORDER_WIDTH * scale)
      const borderWidth = onPageBorder / scale
      const shape = TERMINATOR_TYPES.has(block.type)
        ? terminatorPath(m.width, m.height)
        : roundedRectPath(m.width, m.height, BLOCK_CORNER_RADIUS)

      p.drawSvgPath(shape, {
        x, y: yTop,
        scale,
        color: rgb(1, 1, 1),
        borderColor: BLOCK_BORDER,
        borderWidth,
      })

      // Block name above the body, when the block shows one. A missing
      // showName means "show", matching the canvas: blocks saved before the
      // setting existed keep printing their names.
      const nameSize = Math.max(4, NAME_FONT_SIZE * scale)
      const nameInside = hasSubsystemName(block)
      if (nameSize >= 3.5 && block.parameters?.showName !== false && !nameInside) {
        const name = fitBlockName(block.name || '', helv, nameSize, w * 1.4)
        const nameW = helv.widthOfTextAtSize(name, nameSize)
        p.drawText(name, {
          x: x + (w - nameW) / 2, y: yTop + 2,
          size: nameSize, font: helv, color: BLACK,
        })
      }

      // A subsystem prints its name inside the body, large and bold below its
      // symbol, laid out as the canvas does: icon and name centred together
      // in the padded interior.
      let symbolCy = h / 2 // symbol centre, below the block's top edge
      if (nameInside) {
        const L = SUBSYSTEM_NAME_LABEL
        const inset = L.paddingPx + L.borderPx
        const fontSize = L.fontPx * scale
        const lines = wrapBreakingWords(block.name || '', helvBold, fontSize, (m.width - 2 * inset) * scale)
        const contentH = L.iconPx + L.gapPx + lines.length * L.lineHeightPx
        const contentTop = inset + Math.max(0, (m.height - 2 * inset - contentH) / 2)
        symbolCy = (contentTop + L.iconPx / 2) * scale
        lines.forEach((line, i) => {
          const lineTop = contentTop + L.iconPx + L.gapPx + i * L.lineHeightPx
          const lw = helvBold.widthOfTextAtSize(line, fontSize)
          p.drawText(line, {
            x: x + (w - lw) / 2,
            y: yTop - (lineTop + L.lineHeightPx / 2) * scale - fontSize * 0.35,
            size: fontSize, font: helvBold, color: BLACK,
          })
        })
      }

      // Subsystems draw the canvas' cube icon as vector paths rather than the
      // "Subsys" text stand-in. For Iterator Subsystems draw their "For N" glyph instead.
      if (block.type === 'subsystem') {
        const iconScale = scale // the 24-unit icon is drawn at 24 px, like the canvas
        for (const d of CUBE_ICON_PATHS) {
          p.drawSvgPath(d, {
            x: x + w / 2 - 12 * iconScale,
            y: yTop - symbolCy + 12 * iconScale,
            scale: iconScale,
            borderColor: BLACK,
            borderWidth: 1.5,
          })
        }
      }

      // Symbol inside the body.
      const spec = getGlyphSpec(block)
      if (spec.kind === 'draw') {
        if (block.type === 'lookup_1d' || block.type === 'lookup_2d') {
          drawLookupPlot(p, block, x, yTop, m.width, m.height, scale)
        } else if (block.type === 'transfer_function' || block.type === 'discrete_transform') {
          drawTransferFunction(p, block, helv, x, yTop, m.width, m.height, scale)
        } else if (block.type === 'saturation_dynamic') {
          drawSaturationDynamic(p, block, mono, x, yTop, m.width, m.height, m.inputs, scale)
        }
      }
      const symSize = Math.max(3, (spec.fontSize ?? 10) * scale)
      if (spec.text && symSize >= 3 && block.type !== 'subsystem') {
        const font = spec.mono ? mono : helv
        // In-block text, centred on the symbol. With truncation allowed, a
        // long text is shortened to one line. Else it stays whole and is
        // made to fit the block (fitInBox), so it does not cover the blocks
        // and wires around it.
        const drawInBlockText = (raw: string) => {
          const fitted = allowTruncation.inBlockText
            ? { lines: [fitInBlock(raw, font, symSize, w * 0.9)], size: symSize }
            : fitInBox(raw, font, symSize, w * 0.9, h * 0.85)
          const lineAdvance = fitted.size * IN_BLOCK_LINE_HEIGHT
          // Baseline of the first line, so that the lines are centred on symbolCy
          const firstBaseline = yTop - symbolCy + ((fitted.lines.length - 1) * lineAdvance) / 2 - fitted.size * 0.35
          fitted.lines.forEach((line, i) => {
            const lw = font.widthOfTextAtSize(line, fitted.size)
            p.drawText(line, {
              x: x + (w - lw) / 2, y: firstBaseline - i * lineAdvance,
              size: fitted.size, font, color: BLACK,
            })
          })
        }
        if (spec.kind === 'raster' || needsRaster(spec.text)) {
          const raster = await getRaster(spec.text, spec.fontSize ?? 10)
          if (raster) {
            const drawH = symSize * 1.2
            const drawW = drawH * (raster.width / raster.height)
            p.drawImage(raster.img, {
              x: x + (w - drawW) / 2,
              y: yTop - symbolCy - drawH / 2,
              width: Math.min(drawW, w * 0.9),
              height: drawH,
            })
          } else {
            drawInBlockText(transliterate(spec.text))
          }
        } else {
          drawInBlockText(spec.text)
        }
      }

      // Port stubs, on the edge that holds each port (dataPortGeometry: the
      // sides are swapped on a flipped block).
      const stub = 6 * scale
      const stubWidth = Math.max(0.3, 1.2 * scale)
      const drawStub = (g: ReturnType<typeof dataPortGeometry>) => {
        const py = ty(by + g.y)
        const ex = x + g.edgeX * scale
        p.drawLine({
          start: { x: g.dir < 0 ? ex - stub : ex, y: py }, end: { x: g.dir < 0 ? ex : ex + stub, y: py },
          thickness: stubWidth, color: WIRE,
        })
      }
      for (let i = 0; i < m.inputs; i++) drawStub(dataPortGeometry(block, 'input', i, m.inputs, m.width, m.height))
      for (let i = 0; i < m.outputs; i++) drawStub(dataPortGeometry(block, 'output', i, m.outputs, m.width, m.height))

      // Port-name labels, for blocks that request them (notably subsystems).
      if (showsPortNames(block)) {
        const labelSize = Math.max(3, PORT_LABEL_FONT_SIZE * scale)
        if (labelSize >= 3) {
          const gap = PORT_LABEL_GAP * scale
          const maxLabelWidth = PORT_LABEL_RESERVE * scale

          // Each name is outside the edge that holds its port: on the left
          // it is right-aligned, ending a gap short of the edge; on the right
          // it is left-aligned, starting a gap past the edge. It is lifted
          // clear of the wire the way the canvas offsets it.
          const drawName = (raw: string, g: ReturnType<typeof dataPortGeometry>, rise: number) => {
            const text = fitInBlock(
              needsRaster(raw) ? transliterate(raw) : raw, helv, labelSize, maxLabelWidth)
            const py = ty(by + g.y)
            const tw = helv.widthOfTextAtSize(text, labelSize)
            p.drawText(text, {
              x: g.side === 'left' ? x - gap - tw : x + w + gap,
              y: py + rise * scale - labelSize * 0.35,
              size: labelSize, font: helv, color: LABEL,
            })
          }

          for (let i = 0; i < m.inputs; i++) {
            const raw = portLabel(block, i, true, sheet.blocks, sheet.connections)
            if (!raw) continue
            drawName(raw, dataPortGeometry(block, 'input', i, m.inputs, m.width, m.height), PORT_LABEL_RISE)
          }

          for (let i = 0; i < m.outputs; i++) {
            const raw = portLabel(block, i, false, sheet.blocks, sheet.connections)
            if (!raw) continue
            drawName(raw, dataPortGeometry(block, 'output', i, m.outputs, m.width, m.height), PORT_LABEL_RISE_OUT)
          }
        }
      }
    }

    if (overflows) p.pushOperators(popGraphicsState())
  }

  // --- Subsystem summary pages -------------------------------------------

  const drawSummary = (sub: ExportSubsystem) => {
    const p = doc.addPage([page.width, page.height])
    const summaryPath = [...sub.path, 'Summary']
    pages.push({ page: p, path: summaryPath })
    const printable = printableFor(summaryPath)

    let y = printable.y + printable.height - 24

    p.drawText('Subsystem Summary', {
      x: MARGIN, y, size: 16, font: helvBold, color: BLACK,
    })
    y -= 22
    p.drawText(fitText(sub.name, helvBold, 13, printable.width), {
      x: MARGIN, y, size: 13, font: helvBold, color: BLACK,
    })
    y -= 14
    p.drawText(fitText(sub.path.join(' / '), helv, 9, printable.width), {
      x: MARGIN, y, size: 9, font: helv, color: GRAY,
    })
    y -= 24

    const section = (title: string) => {
      p.drawText(title, { x: MARGIN, y, size: 11, font: helvBold, color: BLACK })
      y -= 6
      p.drawLine({
        start: { x: MARGIN, y }, end: { x: page.width - MARGIN, y },
        thickness: 0.5, color: GRAY,
      })
      y -= 14
    }
    const line = (text: string, indent = 0, font: PDFFont = helv, size = 9) => {
      if (y < printable.y + 12) return // spill guard; summaries are short
      p.drawText(fitText(text, font, size, printable.width - indent), {
        x: MARGIN + indent, y, size, font, color: BLACK,
      })
      y -= size + 4
    }

    section(`Input Ports (${sub.inputPorts.length})`)
    if (sub.inputPorts.length === 0) line('None', 12, helv)
    sub.inputPorts.forEach((name, i) => line(`${i}.  ${name}`, 12, mono))
    y -= 8

    section(`Output Ports (${sub.outputPorts.length})`)
    if (sub.outputPorts.length === 0) line('None', 12, helv)
    sub.outputPorts.forEach((name, i) => line(`${i}.  ${name}`, 12, mono))
    y -= 8

    section(`Parameters (${sub.parameters.length})`)
    if (sub.parameters.length === 0) line('None', 12, helv)
    for (const param of sub.parameters) {
      const type = param.dataType ? ` : ${param.dataType}` : ''
      const value = param.value ? ` = ${param.value}` : ''
      line(`${param.name}${type}${value}`, 12, mono)
    }
    y -= 8

    section(`Sheets (${sub.sheetNames.length})`)
    if (sub.sheetNames.length === 0) line('None', 12, helv)
    sub.sheetNames.forEach((name, i) => line(`${i + 1}.  ${name}`, 12, helv))

    if (sub.codeGenStrategy) {
      y -= 8
      section('Code Generation')
      line(sub.codeGenStrategy, 12, mono)
    }
  }

  // --- Assemble -----------------------------------------------------------

  for (const sheet of plan.sheets) {
    // A subsystem's summary precedes its sheets.
    if (options.includeSubsystemSummaries && sheet.ownerSubsystemId) {
      const sub = plan.subsystems.find(s => s.id === sheet.ownerSubsystemId)
      const alreadyDrawn = pages.some(pg => sub && pg.path.join('/') === [...sub.path, 'Summary'].join('/'))
      if (sub && !alreadyDrawn) drawSummary(sub)
    }
    await drawSheet(sheet)
  }

  const total = pages.length
  pages.forEach((entry, i) => addFooter(entry.page, entry.path, i + 1, total))

  return doc.save()
}

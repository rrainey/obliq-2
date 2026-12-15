// lib/blocks/paramExpr.ts
//
// Shared helper for resolving block parameters that may be either a literal
// number or a subsystem/model parameter identifier (or simple C99 expression
// referencing parameters, e.g. "tau_s", "-max_rate", "1.0 / tau_s").

import { BlockModuleUtils } from './BlockModule'

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const C_KEYWORDS_AND_MATH = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sinh', 'cosh', 'tanh', 'exp', 'log', 'log10', 'pow', 'sqrt',
  'fabs', 'fmin', 'fmax', 'floor', 'ceil', 'round', 'fmod',
  'isnan', 'isinf', 'isfinite', 'M_PI', 'INFINITY', 'NAN',
  'true', 'false', 'double', 'float', 'long', 'int'
])

export interface ScalarParamExpr {
  /** Valid C99 scalar expression (literal or PARAM_* expression) */
  expr: string
  /** True when the expression references a runtime/macro parameter rather than a static literal */
  isParam: boolean
  /** Static numeric value when !isParam */
  literal?: number
}

/** Format a finite JS number as a valid C99 double literal. */
export function formatCLiteral(n: number): string {
  if (!Number.isFinite(n)) {
    return n < 0 ? '-INFINITY' : 'INFINITY'
  }
  const s = String(n)
  return /[.eE]/.test(s) ? s : `${s}.0`
}

/**
 * Rewrite bare parameter identifiers inside a C99 expression string to `PARAM_<ident>`.
 * Leaves numeric literals, already-prefixed `PARAM_*`, and C math functions untouched.
 */
export function rewriteParamIdentifiers(
  rawExpr: string,
  allowedParams?: string[]
): string {
  const allowSet = allowedParams && allowedParams.length > 0 ? new Set(allowedParams) : null
  return rawExpr.replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g, match => {
    if (match.startsWith('PARAM_') || C_KEYWORDS_AND_MATH.has(match)) {
      return match
    }
    if (allowSet && !allowSet.has(match)) {
      return match
    }
    return `PARAM_${BlockModuleUtils.sanitizeIdentifier(match)}`
  })
}

/**
 * Resolve a block parameter field that may be a number, numeric string,
 * parameter identifier, or C99 parameter expression.
 */
export function resolveScalarParamExpr(
  raw: unknown,
  fallback: number,
  allowedParams?: string[]
): ScalarParamExpr {
  if (raw === null || raw === undefined || raw === '') {
    return { expr: formatCLiteral(fallback), isParam: false, literal: fallback }
  }
  if (typeof raw === 'number') {
    const val = Number.isFinite(raw) ? raw : fallback
    return { expr: formatCLiteral(val), isParam: false, literal: val }
  }
  const str = String(raw).trim()
  if (str === '') {
    return { expr: formatCLiteral(fallback), isParam: false, literal: fallback }
  }
  // Pure finite number string
  const asNum = Number(str)
  if (Number.isFinite(asNum)) {
    return { expr: formatCLiteral(asNum), isParam: false, literal: asNum }
  }
  // Explicit single identifier
  if (IDENT_RE.test(str)) {
    const ident = str.startsWith('PARAM_')
      ? str
      : `PARAM_${BlockModuleUtils.sanitizeIdentifier(str)}`
    return { expr: ident, isParam: true }
  }
  // General scalar C99 expression referencing parameters (e.g. "1.0 / tau_s", "-limit")
  const rewritten = rewriteParamIdentifiers(str, allowedParams)
  return { expr: `(${rewritten})`, isParam: true }
}

/**
 * Resolve an optional bound (such as Limit lowerLimit/upperLimit).
 * Returns null when blank/unbounded (null, undefined, '', ±Infinity).
 */
export function resolveOptionalBoundExpr(
  raw: unknown,
  allowedParams?: string[]
): ScalarParamExpr | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null
    return { expr: String(raw), isParam: false, literal: raw }
  }
  const str = String(raw).trim()
  if (!str) return null
  const asNum = Number(str)
  if (!Number.isNaN(asNum)) {
    if (!Number.isFinite(asNum)) return null
    return { expr: String(asNum), isParam: false, literal: asNum }
  }
  if (IDENT_RE.test(str)) {
    const ident = str.startsWith('PARAM_')
      ? str
      : `PARAM_${BlockModuleUtils.sanitizeIdentifier(str)}`
    return { expr: ident, isParam: true }
  }
  return { expr: `(${rewriteParamIdentifiers(str, allowedParams)})`, isParam: true }
}

/**
 * True when an array of coefficients (e.g. transfer_function numerator/denominator)
 * contains at least one non-numeric parameter/expression entry.
 */
export function hasParamCoefficients(coeffs: unknown[]): boolean {
  return coeffs.some(c => typeof c === 'string' && !Number.isFinite(Number(c.trim())))
}

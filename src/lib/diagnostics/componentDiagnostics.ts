// lib/diagnostics/componentDiagnostics.ts
//
// Component-scoped diagnostic attribution shared by editor validation,
// WASM compilation, native Assert tests, and OBLIQ_DEBUG_MATH aborts.
// Maps generated C identifiers and prefixed internal IDs back to human-readable
// instance paths and library component provenance, separating caller/interface
// errors from internal component faults.

import type { FlattenedModel } from '@/lib/codegen/ModelFlattener'
import type { SubsystemInfo } from '@/lib/codegen/SubsystemInfo'

export type DiagnosticScope = 'interface' | 'internal' | 'model'

export interface ComponentProvenanceLabel {
  libraryId: string
  componentId: string
  ref?: string
  commit?: string
  dirty?: boolean
}

export interface DiagnosticSourceEntry {
  /** Generated C symbol or prefixed block id */
  key: string
  /** Instance path in the host model, e.g. "S_IB_Stage / H1_Engine_1" */
  instancePath: string
  /** Human-readable inner block name */
  innerBlockName: string
  /** Library component provenance when inside a library component */
  component?: ComponentProvenanceLabel
}

export interface AttributedDiagnostic {
  scope: DiagnosticScope
  severity: 'error' | 'warning'
  instancePath?: string
  component?: ComponentProvenanceLabel
  innerBlockName?: string
  rawMessage: string
  formattedMessage: string
}

export function formatComponentTag(comp: ComponentProvenanceLabel): string {
  const ver = comp.ref || (comp.commit ? comp.commit.slice(0, 7) : 'local')
  const dirtySuffix = comp.dirty ? ', dirty' : ''
  return `${comp.libraryId}/${comp.componentId}@${ver}${dirtySuffix}`
}

/**
 * Build a lookup map from internal C / flattened block identifiers to
 * human-readable instance paths and component provenance.
 */
export function buildDiagnosticSourceMap(
  model: FlattenedModel
): Map<string, DiagnosticSourceEntry> {
  const map = new Map<string, DiagnosticSourceEntry>()

  const indexSub = (sub: SubsystemInfo, parentPath: string[]) => {
    const instPath = [...parentPath, sub.subsystemName].join(' / ')
    const comp: ComponentProvenanceLabel | undefined = sub.componentMeta
      ? {
          libraryId: sub.componentMeta.libraryId,
          componentId: sub.componentMeta.componentId,
          ref: sub.componentMeta.ref,
          commit: sub.componentMeta.commit,
          dirty: sub.componentMeta.dirty,
        }
      : undefined

    map.set(sub.subsystemId, {
      key: sub.subsystemId,
      instancePath: instPath,
      innerBlockName: sub.subsystemName,
      component: comp,
    })
    map.set(sub.sanitizedName, {
      key: sub.sanitizedName,
      instancePath: instPath,
      innerBlockName: sub.subsystemName,
      component: comp,
    })

    for (const fb of sub.flattenedModel.blocks) {
      const entry: DiagnosticSourceEntry = {
        key: fb.originalId,
        instancePath: instPath,
        innerBlockName: fb.block.name,
        component: comp,
      }
      map.set(fb.originalId, entry)
      map.set(fb.flattenedName, entry)
    }

    for (const child of sub.flattenedModel.segregatedSubsystems || []) {
      indexSub(child, [...parentPath, sub.subsystemName])
    }
  }

  for (const fb of model.blocks) {
    const instPath =
      fb.subsystemPath.length > 0
        ? `${fb.subsystemPath.join(' / ')} / ${fb.block.name}`
        : fb.block.name
    const entry: DiagnosticSourceEntry = {
      key: fb.originalId,
      instancePath: instPath,
      innerBlockName: fb.block.name,
    }
    map.set(fb.originalId, entry)
    map.set(fb.flattenedName, entry)
  }

  for (const sub of model.segregatedSubsystems || []) {
    indexSub(sub, [])
  }

  return map
}

/**
 * Format an interface (caller wiring or parameter) diagnostic on a component instance.
 */
export function formatInterfaceDiagnostic(
  instancePath: string,
  component: ComponentProvenanceLabel | undefined,
  detail: string,
  severity: 'error' | 'warning' = 'error'
): AttributedDiagnostic {
  const label = component
    ? `${instancePath} (${formatComponentTag(component)})`
    : instancePath
  return {
    scope: 'interface',
    severity,
    instancePath,
    component,
    rawMessage: detail,
    formattedMessage: `${label}: ${detail}`,
  }
}

/**
 * Attribute a raw error message (from validation, C compiler, or OBLIQ_DEBUG_MATH)
 * using the diagnostic source map, replacing mangled IDs with component-scoped names.
 */
export function attributeDiagnostic(
  rawMessage: string,
  sourceMap: Map<string, DiagnosticSourceEntry>,
  severity: 'error' | 'warning' = 'error'
): AttributedDiagnostic {
  // Check for OBLIQ_DEBUG_MATH pattern: "OBLIQ_DEBUG_MATH: ... in block <name>"
  // or prefixed IDs containing "~" or known keys from sourceMap.
  let matched: DiagnosticSourceEntry | undefined
  for (const [key, entry] of sourceMap) {
    if (key.length >= 3 && rawMessage.includes(key)) {
      if (!matched || key.length > matched.key.length) {
        matched = entry
      }
    }
  }

  if (!matched) {
    return {
      scope: 'model',
      severity,
      rawMessage,
      formattedMessage: rawMessage,
    }
  }

  const cleaned = rawMessage
    .split(matched.key)
    .join(matched.innerBlockName)
    .replace(/[A-Za-z0-9_]+~([A-Za-z0-9_]+)/g, '$1')

  if (matched.component) {
    const tag = formatComponentTag(matched.component)
    const isInterface =
      /\b(input|output|port|parameter|unconnected|expects|mismatch)\b/i.test(cleaned)
    const scope: DiagnosticScope = isInterface ? 'interface' : 'internal'
    const prefix =
      scope === 'interface'
        ? `${matched.instancePath} (${tag})`
        : `Internal component fault in ${matched.instancePath} (${tag}) [${matched.innerBlockName}]`
    return {
      scope,
      severity,
      instancePath: matched.instancePath,
      component: matched.component,
      innerBlockName: matched.innerBlockName,
      rawMessage,
      formattedMessage: `${prefix}: ${cleaned}`,
    }
  }

  return {
    scope: 'model',
    severity,
    instancePath: matched.instancePath,
    innerBlockName: matched.innerBlockName,
    rawMessage,
    formattedMessage: cleaned,
  }
}

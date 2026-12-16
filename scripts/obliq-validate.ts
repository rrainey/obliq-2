#!/usr/bin/env npx tsx
/**
 * Validate an obliq-2 model JSON file (schema, port/block name resolution,
 * library component references, and multi-sheet signal type propagation).
 *
 * Usage:
 *   npm run obliq:validate -- <model.json> [--json] [--library-path <dir>] [--strict-clean]
 *
 * Exit code:
 *   0 — valid (warnings allowed)
 *   1 — one or more validation errors
 *   2 — CLI usage or file I/O error
 */
import * as fs from 'fs'
import * as path from 'path'
import { ModelDataSchema } from '../src/lib/modelSchema'
import { normalizeModelData } from '../src/lib/modelNormalizer'
import { validateMultiSheetTypeCompatibility } from '../src/lib/multiSheetTypeValidator'
import {
  expandExternalReferences,
  hasExternalReferences,
  ExternalReferenceError,
} from '../src/lib/externalReferences'
import { openStorage } from '../src/lib/server/storage'
import { createComponentLoader } from '../src/lib/server/libraries/GitLibraryService'
import { storageModelLoader, ModelReferenceError } from '../src/lib/server/modelReferenceLoader'
import { parseModelDocument } from '../src/lib/server/storage/ModelRepository'

function usage(code: number): never {
  const msg = `Usage: npm run obliq:validate -- <model.json> [options]

Options:
  --json               Print structured JSON diagnostics
  --library-path <dir> Extra library search directory (repeatable; also OBLIQ_LIBRARY_PATH)
  --strict-clean       Fail if any library component comes from a dirty working tree
  -h, --help           Show this message

Exit codes: 0 valid, 1 validation errors, 2 CLI or file error.`
  ;(code === 0 ? console.log : console.error)(msg)
  process.exit(code)
}

function parseArgs(argv: string[]) {
  const opts = {
    file: '' as string,
    json: false,
    strictClean: false,
    libraryPaths: [] as string[],
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '-h' || a === '--help') usage(0)
    else if (a === '--json') opts.json = true
    else if (a === '--strict-clean') opts.strictClean = true
    else if (a === '--library-path') {
      const v = argv[++i]
      if (!v) usage(2)
      opts.libraryPaths.push(v)
    } else if (a.startsWith('--')) {
      console.error(`Unknown option: ${a}`)
      usage(2)
    } else if (!opts.file) {
      opts.file = a
    } else {
      console.error(`Unexpected extra argument: ${a}`)
      usage(2)
    }
  }
  if (!opts.file) usage(2)
  return opts
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2))
  const filePath = path.resolve(opts.file)
  if (!fs.existsSync(filePath)) {
    const err = `Model file not found: ${filePath}`
    if (opts.json) {
      console.log(JSON.stringify({ valid: false, file: filePath, errors: [{ stage: 'io', message: err }], warnings: [] }, null, 2))
    } else {
      console.error(err)
    }
    process.exit(2)
  }

  let rawText: string
  let rawObj: any
  try {
    rawText = fs.readFileSync(filePath, 'utf8')
    rawObj = JSON.parse(rawText)
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e)
    if (opts.json) {
      console.log(JSON.stringify({ valid: false, file: filePath, errors: [{ stage: 'parse', message: err }], warnings: [] }, null, 2))
    } else {
      console.error(`Failed to parse ${filePath}: ${err}`)
    }
    process.exit(2)
  }

  const rawData = rawObj?.data && typeof rawObj.data === 'object' && !Array.isArray(rawObj.sheets)
    ? rawObj.data
    : rawObj
  const modelName =
    (typeof rawObj?.name === 'string' && rawObj.name) ||
    path.basename(filePath, '.json')

  const errors: Array<{ stage: string; path?: string; sheetId?: string; blockId?: string; wireId?: string; message: string }> = []
  const warnings: Array<{ stage: string; sheetId?: string; blockId?: string; wireId?: string; message: string }> = []

  // 1. Normalize authoring defaults, JSON-array initializers, and block/port name wires
  const { data: normalized, issues: normIssues, portErrors } = normalizeModelData(rawData)
  for (const issue of normIssues) {
    errors.push({ stage: 'normalize', path: issue.path, message: issue.message })
  }
  for (const pe of portErrors) {
    errors.push({
      stage: 'port_resolution',
      sheetId: pe.sheetId,
      blockId: pe.blockId,
      wireId: pe.wireId,
      message: pe.message,
    })
  }

  // 2. Schema validation
  const schemaResult = ModelDataSchema.safeParse(normalized)
  if (!schemaResult.success) {
    for (const issue of schemaResult.error.issues) {
      errors.push({
        stage: 'schema',
        path: issue.path.join('.'),
        message: issue.message,
      })
    }
  }

  // 3. Expand external references (library components + local model refs)
  let sheetsForTypes = Array.isArray(normalized?.sheets) ? normalized.sheets : []
  let componentProvenance: any[] = []
  let hasDirtyComponents = false

  if (errors.length === 0 && hasExternalReferences(sheetsForTypes)) {
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const siblingByName = new Map<string, { name: string; data: any }>()
      const dir = path.dirname(filePath)
      try {
        for (const entry of fs.readdirSync(dir)) {
          if (!entry.endsWith('.json')) continue
          const full = path.join(dir, entry)
          if (full === filePath) continue
          try {
            const parsed = parseModelDocument(fs.readFileSync(full, 'utf8'), full)
            if (parsed.name) siblingByName.set(parsed.name, { name: parsed.name, data: parsed.data })
            siblingByName.set(path.basename(entry, '.json'), { name: parsed.name || path.basename(entry, '.json'), data: parsed.data })
          } catch {
            // Skip non-model JSON files in the same folder
          }
        }
      } catch {
        // Ignore directory read errors
      }

      const siblingLoader = (ref: { modelId: string; version: number | null; name?: string }) => {
        const hit =
          (ref.name && siblingByName.get(ref.name)) ||
          siblingByName.get(ref.modelId)
        if (hit) {
          return {
            id: ref.modelId,
            name: hit.name,
            version: ref.version,
            hash: '',
            data: hit.data,
          }
        }
        return storageModelLoader(storage)(ref)
      }

      const loadComponent = createComponentLoader({
        storage,
        libraryPaths: [...opts.libraryPaths, path.dirname(filePath)],
      })
      const expanded = expandExternalReferences(
        normalized,
        {
          loadModel: siblingLoader,
          loadComponent,
          liveOverrideLibraries: storage.libraries.liveOverrideLibraryIds(),
        },
        { rootName: modelName }
      )
      sheetsForTypes = expanded.data.sheets
      componentProvenance = expanded.componentProvenance
      hasDirtyComponents = expanded.hasDirtyComponents

      if (opts.strictClean && hasDirtyComponents) {
        const dirtyList = componentProvenance
          .filter((c) => c.dirty)
          .map((c) => `${c.libraryId}/${c.componentId}`)
        errors.push({
          stage: 'strict_clean',
          message: `Dirty library components detected under --strict-clean: ${dirtyList.join(', ')}`,
        })
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const stage = e instanceof ExternalReferenceError || e instanceof ModelReferenceError
        ? 'external_reference'
        : 'expand'
      errors.push({ stage, message: msg })
    } finally {
      storage.db.close()
    }
  }

  // 4. Multi-sheet signal type propagation & compatibility validation
  if (errors.length === 0 && sheetsForTypes.length > 0) {
    const typeRes = validateMultiSheetTypeCompatibility(
      sheetsForTypes.map((s: any) => ({
        id: s.id,
        blocks: s.blocks || [],
        connections: s.connections || [],
      }))
    )
    for (const err of typeRes.errors) {
      errors.push({
        stage: 'type_check',
        sheetId: err.sheetId,
        blockId: err.blockId,
        wireId: err.wireId,
        message: err.message,
      })
    }
    for (const warn of typeRes.warnings) {
      warnings.push({
        stage: 'type_check',
        sheetId: warn.sheetId,
        blockId: warn.blockId,
        wireId: warn.wireId,
        message: warn.message,
      })
    }
  }

  const valid = errors.length === 0
  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          valid,
          file: filePath,
          name: modelName,
          errorCount: errors.length,
          warningCount: warnings.length,
          errors,
          warnings,
          componentProvenance,
          hasDirtyComponents,
        },
        null,
        2
      )
    )
  } else {
    if (valid) {
      console.log(`PASS ${modelName} (${warnings.length} warning${warnings.length === 1 ? '' : 's'})`)
    } else {
      console.log(`FAIL ${modelName} (${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'})`)
    }
    for (const e of errors) {
      const loc = [e.stage, e.path, e.sheetId, e.blockId, e.wireId].filter(Boolean).join(':')
      console.log(`  [ERROR] (${loc}) ${e.message}`)
    }
    for (const w of warnings) {
      const loc = [w.stage, w.sheetId, w.blockId, w.wireId].filter(Boolean).join(':')
      console.log(`  [WARN]  (${loc}) ${w.message}`)
    }
  }

  process.exitCode = valid ? 0 : 1
}

if (require.main === module) main()

#!/usr/bin/env npx tsx
/**
 * Normalize, hydrate library snapshots, apply ELK layout, validate, and import
 * (or upsert) an obliq-2 model JSON file into local OBLIQ_HOME storage.
 *
 * Usage:
 *   npm run obliq:import -- <model.json> [options]
 *
 * Options:
 *   --name "<Name>"        Model name in the store (default: JSON name or filename)
 *   --id <uuid>            Update an existing model by UUID instead of creating a new one
 *   --upsert               If a model with --name already exists, update it in place
 *   --link                 Link the JSON file in place (edits in either app or file stay synced)
 *   --hydrate              Embed resolved library component snapshots (default: auto when library refs exist)
 *   --no-hydrate           Skip snapshot hydration
 *   --layout               Run ELK auto-layout on all sheets before saving/importing
 *   --no-validate          Skip schema/type validation before importing
 *   --out <file>           Also write the normalized/hydrated/laid-out JSON to <file>
 *   --no-store             Only write --out file (do not import into OBLIQ_HOME SQLite store)
 *   --library-path <dir>   Extra library search directory (repeatable; also OBLIQ_LIBRARY_PATH)
 *   --json                 Print machine-readable JSON output
 */
import * as fs from 'fs'
import * as path from 'path'
import { openStorage } from '../src/lib/server/storage'
import { createComponentLoader } from '../src/lib/server/libraries/GitLibraryService'
import {
  expandExternalReferences,
  hasExternalReferences,
  hydrateModelComponents,
} from '../src/lib/externalReferences'
import { storageModelLoader } from '../src/lib/server/modelReferenceLoader'
import { normalizeModelData } from '../src/lib/modelNormalizer'
import { ModelDataSchema } from '../src/lib/modelSchema'
import { validateMultiSheetTypeCompatibility } from '../src/lib/multiSheetTypeValidator'
import { DEFAULT_TUNE_OPTIONS, tuneModelLayout } from '../src/lib/layout/tuneModelLayout'
import type { Sheet } from '../src/lib/modelStore'

function usage(code: number): never {
  const msg = `Usage: npm run obliq:import -- <model.json> [options]

Options:
  --name "<Name>"        Model display name (default: JSON name or filename)
  --id <uuid>            Update existing stored model by UUID
  --upsert               Update existing stored model with matching --name if found
  --link                 Link the JSON file in place instead of copying into managed storage
  --hydrate              Embed resolved library component snapshots (default: auto)
  --no-hydrate           Skip snapshot hydration
  --layout               Run ELK auto-layout on all sheets
  --no-validate          Skip schema and signal-type validation
  --out <file>           Write processed model JSON to <file>
  --no-store             Skip SQLite store import (use with --out for file-only pipelines)
  --library-path <dir>   Extra library search directory (repeatable; also OBLIQ_LIBRARY_PATH)
  --json                 Output JSON summary
  -h, --help             Show this message`
  ;(code === 0 ? console.log : console.error)(msg)
  process.exit(code)
}

function parseArgs(argv: string[]) {
  const opts = {
    file: '' as string,
    name: undefined as string | undefined,
    id: undefined as string | undefined,
    upsert: false,
    link: false,
    hydrate: undefined as boolean | undefined,
    layout: false,
    validate: true,
    out: undefined as string | undefined,
    noStore: false,
    libraryPaths: [] as string[],
    json: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const nextVal = () => {
      const v = argv[++i]
      if (!v) usage(2)
      return v
    }
    if (a === '-h' || a === '--help') usage(0)
    else if (a === '--name') opts.name = nextVal()
    else if (a === '--id') opts.id = nextVal()
    else if (a === '--out' || a === '-o') opts.out = nextVal()
    else if (a === '--library-path') opts.libraryPaths.push(nextVal())
    else if (a === '--upsert') opts.upsert = true
    else if (a === '--link') opts.link = true
    else if (a === '--hydrate') opts.hydrate = true
    else if (a === '--no-hydrate') opts.hydrate = false
    else if (a === '--layout') opts.layout = true
    else if (a === '--no-validate') opts.validate = false
    else if (a === '--no-store') opts.noStore = true
    else if (a === '--json') opts.json = true
    else if (a.startsWith('--')) {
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
  if (opts.noStore && !opts.out) {
    console.error('--no-store requires --out <file>')
    usage(2)
  }
  return opts
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  const filePath = path.resolve(opts.file)
  if (!fs.existsSync(filePath)) {
    throw new Error(`Model file not found: ${filePath}`)
  }

  const rawText = fs.readFileSync(filePath, 'utf8')
  const rawObj = JSON.parse(rawText)
  const isWrapper = Boolean(rawObj?.data && typeof rawObj.data === 'object' && !Array.isArray(rawObj.sheets))
  const rawData = isWrapper ? rawObj.data : rawObj
  const modelName =
    opts.name ||
    (typeof rawObj?.name === 'string' && rawObj.name) ||
    path.basename(filePath, '.json')

  // 1. Normalize minimal authoring JSON
  const { data: normalized, issues: normIssues, portErrors } = normalizeModelData(rawData)
  if (normIssues.length > 0 || portErrors.length > 0) {
    const msgs = [
      ...normIssues.map((i) => `${i.path}: ${i.message}`),
      ...portErrors.map((e) => e.message),
    ]
    throw new Error(`Normalization failed:\n  ${msgs.join('\n  ')}`)
  }

  let data: any = normalized
  const storage = openStorage(undefined, { referenceModelsDir: null })
  try {
    const loadComponent = createComponentLoader({
      storage,
      libraryPaths: [...opts.libraryPaths, path.dirname(filePath)],
    })
    const liveOverrideLibraries = storage.libraries.liveOverrideLibraryIds()

    // 2. Hydrate embedded snapshots (default: auto when library refs are present)
    const shouldHydrate =
      opts.hydrate !== undefined ? opts.hydrate : hasExternalReferences(data.sheets || [])
    let hydratedCount = 0
    if (shouldHydrate && hasExternalReferences(data.sheets || [])) {
      const hydrated = hydrateModelComponents(data, loadComponent, {
        refreshSnapshots: opts.hydrate === true,
        liveOverrideLibraries,
      })
      data = hydrated.data
      hydratedCount = Object.keys(data.componentSnapshots || {}).length
    }

    // 3. Optional ELK auto-layout
    let layoutSummary: any = undefined
    if (opts.layout && Array.isArray(data.sheets) && data.sheets.length > 0) {
      const tuneRes = await tuneModelLayout(
        data.sheets as Sheet[],
        data.sheets[0].id,
        {
          ...DEFAULT_TUNE_OPTIONS,
          scope: 'model',
          engine: 'elk',
        }
      )
      data = { ...data, sheets: tuneRes.sheets }
      layoutSummary = tuneRes.summary
    }

    // 4. Validate schema + expanded signal types
    let warnings: any[] = []
    if (opts.validate) {
      const schemaRes = ModelDataSchema.safeParse(data)
      if (!schemaRes.success) {
        const errs = schemaRes.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
        throw new Error(`Schema validation failed:\n  ${errs.join('\n  ')}`)
      }
      let sheetsForTypes = data.sheets
      if (hasExternalReferences(data.sheets)) {
        const expanded = expandExternalReferences(
          data,
          {
            loadModel: storageModelLoader(storage),
            loadComponent,
            liveOverrideLibraries,
          },
          { rootName: modelName }
        )
        sheetsForTypes = expanded.data.sheets
      }
      const typeRes = validateMultiSheetTypeCompatibility(
        sheetsForTypes.map((s: any) => ({
          id: s.id,
          blocks: s.blocks || [],
          connections: s.connections || [],
        }))
      )
      warnings = typeRes.warnings
      if (typeRes.errors.length > 0) {
        const errs = typeRes.errors.map((e) => e.message)
        throw new Error(`Type validation failed:\n  ${errs.join('\n  ')}`)
      }
    }

    // 5. Optional file output
    let outPath: string | undefined
    if (opts.out) {
      outPath = path.resolve(opts.out)
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      const payload = isWrapper ? { name: modelName, data } : data
      fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    }

    // 6. Store import / upsert / link
    let storedRecord: { id: string; name: string; file_path: string; action: string } | undefined
    if (!opts.noStore) {
      if (opts.link) {
        const targetFile = outPath || filePath
        // Write normalized/hydrated/laid-out content back if linking a processed file
        if (!outPath && (shouldHydrate || opts.layout)) {
          const payload = isWrapper ? { name: modelName, data } : data
          fs.writeFileSync(targetFile, JSON.stringify(payload, null, 2) + '\n', 'utf8')
        }
        const existing = storage.models.findByFilePath(targetFile)
        if (existing) {
          storedRecord = {
            id: existing.id,
            name: existing.name,
            file_path: storage.models.modelFilePath(existing),
            action: 'linked_existing',
          }
        } else {
          const linked = storage.models.link(targetFile, { name: modelName })
          storedRecord = {
            id: linked.id,
            name: linked.name,
            file_path: storage.models.modelFilePath(linked),
            action: 'linked',
          }
        }
      } else if (opts.id) {
        const existing = storage.models.get(opts.id)
        if (!existing) {
          throw new Error(`Model ID "${opts.id}" not found in local store`)
        }
        storage.models.saveSnapshot(existing.id, data, { note: 'obliq:import' })
        storedRecord = {
          id: existing.id,
          name: existing.name,
          file_path: storage.models.modelFilePath(existing),
          action: 'updated',
        }
      } else {
        const existingByName = opts.upsert
          ? storage.models.list().find((m) => m.name === modelName)
          : undefined
        if (existingByName) {
          storage.models.saveSnapshot(existingByName.id, data, { note: 'obliq:import' })
          storedRecord = {
            id: existingByName.id,
            name: existingByName.name,
            file_path: storage.models.modelFilePath(existingByName),
            action: 'updated',
          }
        } else {
          const created = storage.models.create({ name: modelName, data, note: 'obliq:import' })
          storedRecord = {
            id: created.id,
            name: created.name,
            file_path: storage.models.modelFilePath(created),
            action: 'created',
          }
        }
      }
    }

    const summary = {
      ok: true,
      name: modelName,
      hydratedSnapshots: hydratedCount,
      layoutApplied: Boolean(opts.layout),
      ...(layoutSummary ? { layoutSummary } : {}),
      warningCount: warnings.length,
      warnings,
      ...(outPath ? { outFile: outPath } : {}),
      ...(storedRecord
        ? {
            modelId: storedRecord.id,
            action: storedRecord.action,
            filePath: storedRecord.file_path,
            url: `http://127.0.0.1:3000/models/${storedRecord.id}`,
          }
        : {}),
    }

    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2))
    } else {
      if (storedRecord) {
        console.log(`${storedRecord.action.toUpperCase()} "${storedRecord.name}" (${storedRecord.id})`)
        console.log(`  file: ${storedRecord.file_path}`)
        console.log(`  url:  http://127.0.0.1:3000/models/${storedRecord.id}`)
      }
      if (outPath) console.log(`  wrote: ${outPath}`)
      if (hydratedCount > 0) console.log(`  snapshots hydrated: ${hydratedCount}`)
      if (opts.layout) console.log(`  ELK layout applied`)
      if (warnings.length > 0) console.log(`  warnings: ${warnings.length}`)
    }
  } finally {
    storage.db.close()
  }
}

if (require.main === module) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err)
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, error: msg }, null, 2))
    } else {
      console.error(`Error: ${msg}`)
    }
    process.exit(1)
  })
}

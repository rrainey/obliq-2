#!/usr/bin/env npx tsx
/**
 * Manage and test obliq-2 Component Subsystem Libraries from the command line.
 *
 * Usage:
 *   npm run obliq:lib -- list
 *   npm run obliq:lib -- clone <git-url>
 *   npm run obliq:lib -- link <dir>
 *   npm run obliq:lib -- init <dir> --id <id> --name "<Name>" [--no-git]
 *   npm run obliq:lib -- hydrate <model.json> [--out <file>] [--library-path <dir>] [--refresh]
 *   npm run obliq:lib -- test <library-dir-or-id> [componentId] [--json] [--junit <file>] [--library-path <dir>]
 *   npm run obliq:lib -- check-updates <model.json>
 */

import * as fs from 'fs'
import * as path from 'path'
import { openStorage, parseModelDocument, type Storage } from '../src/lib/server/storage'
import {
  createComponentLoader,
  getLibraryGitStatus,
  GitLibraryService,
  readManifestFromDir
} from '../src/lib/server/libraries/GitLibraryService'
import {
  collectExternalRefs,
  expandExternalReferences,
  hydrateModelComponents
} from '../src/lib/externalReferences'
import {
  exitCodeFor,
  formatJUnitReport,
  formatTextReport,
  runModelTests,
  type ModelTestReport
} from '../src/lib/testing/modelTestRunner'

function usage(code: number): never {
  const msg = `Usage: npm run obliq:lib -- <command> [args]

Commands:
  list                                            List registered libraries
  clone <git-url>                                 Clone a Git library into OBLIQ_HOME
  link <dir>                                      Link a local library folder in place
  init <dir> --id <id> --name "<Name>" [--no-git] Initialize a new local library
  hydrate <model.json> [--out <file>] [--refresh] Embed resolved component snapshots into model JSON
  test <library-dir-or-id> [componentId]          Run component test benches natively (--json, --junit <file>)
  check-updates <model.json>                      Check pinned components for newer commits/tags`
  ;(code === 0 ? console.log : console.error)(msg)
  process.exit(code)
}

function getArg(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}

function getRepeated(argv: string[], flag: string): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && i + 1 < argv.length) out.push(argv[++i]!)
  }
  return out
}

function positionals(argv: string[], flagsWithValue: Set<string>): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (flagsWithValue.has(a)) {
      i++
      continue
    }
    if (a.startsWith('--')) continue
    out.push(a)
  }
  return out
}

function main() {
  const argv = process.argv.slice(2)
  const cmd = argv[0]
  if (!cmd || cmd === '--help' || cmd === '-h') usage(0)
  const rest = argv.slice(1)

  if (cmd === 'list') {
    const asJson = rest.includes('--json')
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const libs = storage.libraries.list()
      if (asJson) {
        const items = libs.map(lib => {
          const git = getLibraryGitStatus(lib.local_path)
          return {
            id: lib.id,
            name: lib.name,
            sourceKind: lib.source_kind,
            localPath: lib.local_path,
            visible: Boolean(lib.visible),
            liveOverride: Boolean(lib.live_override),
            headCommit: git.headCommit,
            dirty: git.dirty,
          }
        })
        console.log(JSON.stringify({ libraries: items }, null, 2))
        return
      }
      if (libs.length === 0) {
        console.log('No libraries registered.')
        return
      }
      for (const lib of libs) {
        const git = getLibraryGitStatus(lib.local_path)
        const commit = git.headCommit ? git.headCommit.slice(0, 7) : 'no-git'
        const flags = [
          lib.visible ? 'visible' : 'hidden',
          lib.live_override ? 'live' : null,
          git.dirty ? 'dirty' : null,
        ].filter(Boolean).join(',')
        console.log(`${lib.id.padEnd(28)} ${lib.source_kind.padEnd(6)} ${commit.padEnd(8)} [${flags}]  ${lib.name}\n    ${lib.local_path}`)
      }
    } finally {
      storage.db.close()
    }
    return
  }

  if (cmd === 'clone') {
    const url = rest[0]
    if (!url) usage(2)
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const rec = new GitLibraryService(storage).cloneLibrary(url)
      console.log(`Cloned "${rec.name}" (${rec.id}) into ${rec.local_path}`)
    } finally {
      storage.db.close()
    }
    return
  }

  if (cmd === 'link') {
    const dir = rest[0]
    if (!dir) usage(2)
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const rec = new GitLibraryService(storage).linkLocalLibrary(dir)
      console.log(`Linked "${rec.name}" (${rec.id}) at ${rec.local_path}`)
    } finally {
      storage.db.close()
    }
    return
  }

  if (cmd === 'init') {
    const pos = positionals(rest, new Set(['--id', '--name', '--description']))
    const dir = pos[0]
    const id = getArg(rest, '--id')
    const name = getArg(rest, '--name') || id
    if (!dir || !id || !name) usage(2)
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const rec = new GitLibraryService(storage).initLocalLibrary({
        dirPath: dir,
        id,
        name,
        description: getArg(rest, '--description'),
        gitInit: !rest.includes('--no-git'),
      })
      console.log(`Initialized library "${rec.name}" (${rec.id}) at ${rec.local_path}`)
    } finally {
      storage.db.close()
    }
    return
  }

  if (cmd === 'hydrate') {
    const pos = positionals(rest, new Set(['--out', '--library-path']))
    const modelFile = pos[0]
    if (!modelFile || !fs.existsSync(modelFile)) {
      console.error(`Model file not found: ${modelFile || '(none)'}`)
      process.exit(2)
    }
    const outPath = getArg(rest, '--out') || modelFile
    const libPaths = getRepeated(rest, '--library-path')
    const refresh = rest.includes('--refresh')
    const rawText = fs.readFileSync(modelFile, 'utf8')
    const parsedJson = JSON.parse(rawText)
    const isWrapper = !!(parsedJson?.data && Array.isArray(parsedJson.data.sheets))
    const modelData = isWrapper ? parsedJson.data : parsedJson

    let storage: Storage | null = null
    try {
      storage = openStorage(undefined, { referenceModelsDir: null })
      const loader = createComponentLoader({
        storage,
        libraryPaths: [...libPaths, path.dirname(path.resolve(modelFile))],
      })
      const hydrated = hydrateModelComponents(modelData, loader, {
        refreshSnapshots: refresh,
        liveOverrideLibraries: storage.libraries.liveOverrideLibraryIds(),
      })
      const output = isWrapper ? { ...parsedJson, data: hydrated.data } : hydrated.data
      fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n')
      console.log(
        `Hydrated ${hydrated.hydratedCount} component reference(s) → ${outPath} ` +
          `(${Object.keys(hydrated.data.componentSnapshots || {}).length} unique snapshot(s))`
      )
    } finally {
      storage?.db.close()
    }
    return
  }

  if (cmd === 'test') {
    const pos = positionals(rest, new Set(['--junit', '--library-path', '--timeout']))
    const target = pos[0]
    const componentId = pos[1]
    if (!target) usage(2)
    const jsonOut = rest.includes('--json')
    const junitFile = getArg(rest, '--junit')
    const libPaths = getRepeated(rest, '--library-path')
    const timeoutMs = Number(getArg(rest, '--timeout') || 600) * 1000

    let libDir: string
    let libId: string
    let storage: Storage | null = null
    try {
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        libDir = path.resolve(target)
        libId = readManifestFromDir(libDir).id
      } else {
        storage = openStorage(undefined, { referenceModelsDir: null })
        const rec = storage.libraries.get(target)
        if (!rec) {
          console.error(`Library "${target}" not found as directory or registered library id`)
          process.exit(2)
        }
        libDir = rec.local_path
        libId = rec.id
      }

      const manifest = readManifestFromDir(libDir)
      const entries = componentId
        ? manifest.components.filter(c => c.id === componentId)
        : manifest.components
      if (entries.length === 0) {
        console.error(componentId ? `Component "${componentId}" not found in "${libId}"` : `Library "${libId}" has no components`)
        process.exit(2)
      }

      const loader = createComponentLoader({ storage, libraryPaths: [libDir, ...libPaths] })
      const reports: ModelTestReport[] = []
      const liveSet = new Set<string>([libId])

      for (const entry of entries) {
        const compPath = path.resolve(libDir, entry.path)
        const compDir = path.dirname(compPath)
        const compDoc = JSON.parse(fs.readFileSync(compPath, 'utf8'))
        const tests: Array<{ id: string; name: string; file: string }> = []
        if (Array.isArray(compDoc.tests) && compDoc.tests.length > 0) {
          for (const t of compDoc.tests) {
            tests.push({ id: t.id, name: t.name || t.id, file: path.resolve(compDir, t.path) })
          }
        } else {
          const tDir = path.join(compDir, 'tests')
          if (fs.existsSync(tDir)) {
            for (const f of fs.readdirSync(tDir).sort()) {
              if (f.endsWith('.json')) {
                tests.push({ id: f.replace(/\.json$/i, ''), name: f, file: path.join(tDir, f) })
              }
            }
          }
        }

        for (const t of tests) {
          if (!jsonOut) process.stderr.write(`Running ${entry.id}/${t.id}…\n`)
          try {
            const doc = parseModelDocument(fs.readFileSync(t.file, 'utf8'), t.name)
            const expanded = expandExternalReferences(
              doc.data as any,
              { loadComponent: loader, liveOverrideLibraries: liveSet },
              { rootName: `${entry.id}/${t.id}` }
            )
            reports.push(
              runModelTests(
                { name: `${entry.id}/${t.id}`, file: t.file, data: expanded.data as any },
                { timeoutMs }
              )
            )
          } catch (err: any) {
            reports.push({
              name: `${entry.id}/${t.id}`,
              file: t.file,
              status: 'error',
              error: err?.message || String(err),
              asserts: [],
              stoppedBy: null,
              steps: 0,
              stepsRun: 0,
              timeStep: 0,
              duration: 0,
              integrationAlgorithm: 'rk4',
              warnings: [],
              elapsedMs: 0,
            })
          }
        }
      }

      if (jsonOut) {
        console.log(JSON.stringify({ libraryId: libId, models: reports, exitCode: exitCodeFor(reports) }, null, 2))
      } else {
        console.log(formatTextReport(reports))
      }
      if (junitFile) fs.writeFileSync(junitFile, formatJUnitReport(reports))
      process.exitCode = exitCodeFor(reports)
    } finally {
      storage?.db.close()
    }
    return
  }

  if (cmd === 'check-updates') {
    const modelFile = rest[0]
    if (!modelFile || !fs.existsSync(modelFile)) {
      console.error(`Model file not found: ${modelFile || '(none)'}`)
      process.exit(2)
    }
    const doc = parseModelDocument(fs.readFileSync(modelFile, 'utf8'), modelFile)
    const refs = collectExternalRefs((doc.data as any).sheets || []).filter(r => r.kind === 'library')
    const storage = openStorage(undefined, { referenceModelsDir: null })
    try {
      const svc = new GitLibraryService(storage)
      for (const r of refs) {
        if (r.kind !== 'library') continue
        try {
          const diff = svc.checkComponentUpdates(r.libraryId, r.componentId, r.commit || '')
          const status = diff.hasFunctionalChange
            ? `UPDATE AVAILABLE (${(r.commit || r.ref).slice(0, 7)} → ${diff.toCommit.slice(0, 7)}, ${diff.commits.length} commit(s))`
            : 'up to date'
          console.log(`${r.libraryId}/${r.componentId}: ${status}`)
        } catch (err: any) {
          console.log(`${r.libraryId}/${r.componentId}: unavailable (${err?.message || err})`)
        }
      }
    } finally {
      storage.db.close()
    }
    return
  }

  usage(2)
}

main()

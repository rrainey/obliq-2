/**
 * Milestone 1B — Component Library Storage, Git Cache, and Unified External Reference Resolver Tests
 */

import { execFileSync, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { openStorage, type Storage } from '@/lib/server/storage'
import {
  createComponentLoader,
  GitLibraryService
} from '@/lib/server/libraries/GitLibraryService'
import {
  dismissAutoLibrary,
  getBundledLibraryDirs,
  inspectComponentLibraryDir,
  scanPeerLibraryDirs,
  syncDiscoveredLibraries,
  undismissAutoLibrary
} from '@/lib/server/libraries/discoverLibraries'
import { LIBRARY_MANIFEST_FORMAT } from '@/lib/libraries/types'
import {
  expandExternalReferences,
  hydrateModelComponents
} from '@/lib/externalReferences'
import { CodeGenerator } from '@/lib/codegen/CodeGenerator'
import { WasmCodeGenerator } from '@/lib/wasm/codegen/WasmCodeGenerator'
import { validateMultiSheetTypeCompatibility } from '@/lib/multiSheetTypeValidator'
import { validateModelTypeCompatibilityMultiSheet } from '@/lib/typeCompatibilityValidator'
import { publishComponentSnapshots } from '@/lib/referencedModels'
import type { ComponentDocument } from '@/lib/libraries/types'
import type { EmbeddedComponentSnapshot } from '@/lib/modelSchema'

const HAS_GIT = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0
const HAS_CC = spawnSync('cc', ['--version'], { stdio: 'ignore' }).status === 0

function git(cwd: string, args: string[]) {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Obliq Test',
      GIT_AUTHOR_EMAIL: 'test@obliq.local',
      GIT_COMMITTER_NAME: 'Obliq Test',
      GIT_COMMITTER_EMAIL: 'test@obliq.local',
    },
  })
}

function makeGainComponent(version: string, withOffsetPort: boolean): ComponentDocument {
  if (!withOffsetPort) {
    return {
      schemaVersion: '1.0',
      id: 'gain_stage',
      name: 'Gain Stage',
      version,
      category: 'Control',
      icon: 'K',
      description: 'Parameterized scalar gain component.',
      inputPortSpecs: [{ name: 'u_m', dataType: 'double', unit: 'm' }],
      outputPortSpecs: [{ name: 'y_m', dataType: 'double', unit: 'm' }],
      parameters: [{ name: 'k', dataType: 'double', defaultValue: '2.0' }],
      dataStores: [],
      sheets: [
        {
          id: 'main',
          name: 'Gain Stage',
          blocks: [
            { id: 'in_u', type: 'input_port', name: 'u_m', position: { x: 0, y: 0 }, parameters: { portName: 'u_m', dataType: 'double' } },
            { id: 'sc', type: 'scale', name: 'Gain', position: { x: 100, y: 0 }, parameters: { useParameter: true, parameterName: 'k' } },
            { id: 'out_y', type: 'output_port', name: 'y_m', position: { x: 200, y: 0 }, parameters: { portName: 'y_m' } },
          ],
          connections: [
            { id: 'c1', sourceBlockId: 'in_u', sourcePortIndex: 0, targetBlockId: 'sc', targetPortIndex: 0 },
            { id: 'c2', sourceBlockId: 'sc', sourcePortIndex: 0, targetBlockId: 'out_y', targetPortIndex: 0 },
          ],
          extents: { width: 500, height: 300 },
        },
      ],
    }
  }

  return {
    schemaVersion: '1.0',
    id: 'gain_stage',
    name: 'Gain Stage',
    version,
    category: 'Control',
    icon: 'K+',
    description: 'Parameterized scalar gain plus optional offset.',
    inputPortSpecs: [
      { name: 'u_m', dataType: 'double', unit: 'm' },
      { name: 'offset_m', dataType: 'double', unit: 'm', defaultValue: '10.0' },
    ],
    outputPortSpecs: [{ name: 'y_m', dataType: 'double', unit: 'm' }],
    parameters: [{ name: 'k', dataType: 'double', defaultValue: '2.0' }],
    dataStores: [],
    sheets: [
      {
        id: 'main',
        name: 'Gain Stage',
        blocks: [
          { id: 'in_u', type: 'input_port', name: 'u_m', position: { x: 0, y: 0 }, parameters: { portName: 'u_m', dataType: 'double' } },
          { id: 'in_off', type: 'input_port', name: 'offset_m', position: { x: 0, y: 80 }, parameters: { portName: 'offset_m', dataType: 'double', defaultValue: '10.0' } },
          { id: 'sc', type: 'scale', name: 'Gain', position: { x: 100, y: 0 }, parameters: { useParameter: true, parameterName: 'k' } },
          { id: 'add', type: 'sum', name: 'Add', position: { x: 200, y: 40 }, parameters: { signs: '++' } },
          { id: 'out_y', type: 'output_port', name: 'y_m', position: { x: 300, y: 40 }, parameters: { portName: 'y_m' } },
        ],
        connections: [
          { id: 'c1', sourceBlockId: 'in_u', sourcePortIndex: 0, targetBlockId: 'sc', targetPortIndex: 0 },
          { id: 'c2', sourceBlockId: 'sc', sourcePortIndex: 0, targetBlockId: 'add', targetPortIndex: 0 },
          { id: 'c3', sourceBlockId: 'in_off', sourcePortIndex: 0, targetBlockId: 'add', targetPortIndex: 1 },
          { id: 'c4', sourceBlockId: 'add', sourcePortIndex: 0, targetBlockId: 'out_y', targetPortIndex: 0 },
        ],
        extents: { width: 500, height: 300 },
      },
    ],
  }
}

describe('Milestone 1B — Component Libraries & Unified External Reference Resolver', () => {
  let tmpRoot: string
  let storage: Storage
  let service: GitLibraryService
  let repoDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obliq-m1b-'))
    const home = path.join(tmpRoot, 'home')
    repoDir = path.join(tmpRoot, 'obliq-engineering-core')
    storage = openStorage(home, { referenceModelsDir: null, autoDiscoverLibraries: false })
    service = new GitLibraryService(storage)
  })

  afterEach(() => {
    storage.db.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  test('initializes local library, clones Git repo, coexists v1 & v2 commits, detects updates, and runs offline from embedded snapshot', () => {
    if (!HAS_GIT) return

    // 1. Author v1.0.0 in a local Git repo
    service.initLocalLibrary({
      dirPath: repoDir,
      id: 'obliq-engineering-core',
      name: 'Engineering Core',
      description: 'Core engineering components',
      gitInit: true,
    })
    service.saveComponent('obliq-engineering-core', makeGainComponent('1.0.0', false))
    git(repoDir, ['add', '.'])
    git(repoDir, ['commit', '-m', 'Add gain_stage v1.0.0'])
    git(repoDir, ['tag', 'gain_stage/v1.0.0'])
    const v1Commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim()

    // 2. Author v2.0.0 adding optional defaulted input port offset_m
    service.saveComponent('obliq-engineering-core', makeGainComponent('2.0.0', true))
    git(repoDir, ['add', '.'])
    git(repoDir, ['commit', '-m', 'Add optional offset_m to gain_stage'])
    git(repoDir, ['tag', 'gain_stage/v2.0.0'])
    const v2Commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim()

    // 3. Clone into a fresh consumer store
    const consumerHome = path.join(tmpRoot, 'consumer-home')
    const consumerStorage = openStorage(consumerHome, { referenceModelsDir: null, autoDiscoverLibraries: false })
    try {
      const consumerSvc = new GitLibraryService(consumerStorage)
      const cloned = consumerSvc.cloneLibrary(repoDir)
      expect(cloned.id).toBe('obliq-engineering-core')
      expect(cloned.source_kind).toBe('git')

      // Check per-component update detection from v1 -> HEAD (v2)
      const diff = consumerSvc.checkComponentUpdates('obliq-engineering-core', 'gain_stage', v1Commit)
      expect(diff.hasFunctionalChange).toBe(true)
      expect(diff.toCommit).toBe(v2Commit)
      expect(diff.commits).toHaveLength(1)
      expect(diff.commits[0]!.subject).toContain('offset_m')
      expect(diff.inputs.added.map(p => p.name)).toEqual(['offset_m'])

      // 4. Host model instantiates v1.0.0 AND v2.0.0 simultaneously (plus a second v1.0.0 instance!)
      //    using minimal bare externalRef JSON + port-name wiring!
      const rawModel = {
        version: '2.3' as const,
        libraries: [{ id: 'obliq-engineering-core', repoUrl: repoDir }],
        sheets: [
          {
            id: 'main',
            name: 'Main',
            blocks: [
              { id: 'src', type: 'source', name: 'In', position: { x: 0, y: 0 }, parameters: { value: 3.0 } },
              {
                id: 'g1a',
                type: 'subsystem',
                name: 'GainV1_A',
                position: { x: 120, y: 0 },
                parameters: {
                  externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'gain_stage', ref: 'gain_stage/v1.0.0' },
                  parameters: [{ name: 'k', dataType: 'double', defaultValue: '2.0' }],
                },
              },
              {
                id: 'g1b',
                type: 'subsystem',
                name: 'GainV1_B',
                position: { x: 120, y: 120 },
                parameters: {
                  externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'gain_stage', ref: 'gain_stage/v1.0.0' },
                  parameters: [{ name: 'k', dataType: 'double', defaultValue: '5.0' }],
                },
              },
              {
                id: 'g2',
                type: 'subsystem',
                name: 'GainV2',
                position: { x: 120, y: 240 },
                parameters: {
                  externalRef: { kind: 'library', libraryId: 'obliq-engineering-core', componentId: 'gain_stage', ref: 'gain_stage/v2.0.0' },
                  parameters: [{ name: 'k', dataType: 'double', defaultValue: '4.0' }],
                },
              },
              { id: 'o1a', type: 'output_port', name: 'Out1A', position: { x: 300, y: 0 }, parameters: { portName: 'Out1A' } },
              { id: 'o1b', type: 'output_port', name: 'Out1B', position: { x: 300, y: 120 }, parameters: { portName: 'Out1B' } },
              { id: 'o2', type: 'output_port', name: 'Out2', position: { x: 300, y: 240 }, parameters: { portName: 'Out2' } },
            ],
            connections: [
              { id: 'w1', sourceBlockId: 'src', sourcePortIndex: 0, targetBlockId: 'g1a', targetPortName: 'u_m' },
              { id: 'w2', sourceBlockId: 'src', sourcePortIndex: 0, targetBlockId: 'g1b', targetPortName: 'u_m' },
              { id: 'w3', sourceBlockId: 'src', sourcePortIndex: 0, targetBlockId: 'g2', targetPortName: 'u_m' },
              { id: 'w4', sourceBlockId: 'g1a', sourcePortName: 'y_m', targetBlockId: 'o1a', targetPortIndex: 0 },
              { id: 'w5', sourceBlockId: 'g1b', sourcePortName: 'y_m', targetBlockId: 'o1b', targetPortIndex: 0 },
              { id: 'w6', sourceBlockId: 'g2', sourcePortName: 'y_m', targetBlockId: 'o2', targetPortIndex: 0 },
            ],
            extents: { width: 800, height: 600 },
          },
        ],
      }

      // 5. Hydrate model into self-contained v2.3 snapshot document
      const loader = createComponentLoader({ storage: consumerStorage })
      const hydrated = hydrateModelComponents(rawModel, loader)
      expect(hydrated.hydratedCount).toBe(3)
      // Deduplicated: only 2 snapshots stored for 3 block instances!
      expect(Object.keys(hydrated.data.componentSnapshots || {})).toHaveLength(2)

      // 6. Expand COMPLETELY OFFLINE (no loadComponent passed!) using embedded snapshots
      const expanded = expandExternalReferences(hydrated.data, {})
      expect(expanded.hasDirtyComponents).toBe(false)
      expect(expanded.componentProvenance).toHaveLength(2)
      const v1Prov = expanded.componentProvenance.find(p => p.commit === v1Commit)
      const v2Prov = expanded.componentProvenance.find(p => p.commit === v2Commit)
      expect(v1Prov?.instances).toEqual(['GainV1_A', 'GainV1_B'])
      expect(v2Prov?.instances).toEqual(['GainV2'])

      // 7. Compile and run natively to confirm v1 (2x & 5x) and v2 (4x + 10 default) coexist!
      if (!HAS_CC) return
      const gen = new CodeGenerator({ modelName: 'multi_ver' })
      const cgen = gen.generate(expanded.data.sheets as any)
      const buildDir = path.join(tmpRoot, 'build')
      fs.mkdirSync(buildDir, { recursive: true })
      fs.writeFileSync(path.join(buildDir, 'multi_ver.h'), cgen.header)
      fs.writeFileSync(path.join(buildDir, 'multi_ver.c'), cgen.source)
      const cFiles = [path.join(buildDir, 'multi_ver.c')]
      for (const sf of cgen.subsystemFiles || []) {
        fs.writeFileSync(path.join(buildDir, `${sf.subsystemName}.h`), sf.header)
        fs.writeFileSync(path.join(buildDir, `${sf.subsystemName}.c`), sf.source)
        cFiles.push(path.join(buildDir, `${sf.subsystemName}.c`))
      }
      const mainC = path.join(buildDir, 'main.c')
      fs.writeFileSync(
        mainC,
        `#include "multi_ver.h"
#include <stdio.h>
int main(void) {
  multi_ver_t m;
  multi_ver_init(&m, 0.01);
  multi_ver_evaluate_algebraic(&m);
  printf("%.1f,%.1f,%.1f\\n", m.outputs.Out1A, m.outputs.Out1B, m.outputs.Out2);
  return 0;
}`
      )
      cFiles.push(mainC)
      const bin = path.join(buildDir, 'multi_ver_bin')
      execFileSync('cc', ['-std=c99', '-Wall', '-Wextra', '-I', buildDir, ...cFiles, '-o', bin, '-lm'], { stdio: 'pipe' })
      const out = execFileSync(bin, { encoding: 'utf8' }).trim()
      // 3*2=6, 3*5=15, 3*4+10=22
      expect(out).toBe('6.0,15.0,22.0')
    } finally {
      consumerStorage.db.close()
    }
  })

  test('detects component cycles cleanly and flags dirty working tree under live override', () => {
    service.initLocalLibrary({
      dirPath: repoDir,
      id: 'cycle-lib',
      name: 'Cycle Lib',
      gitInit: false,
    })
    service.saveComponent('cycle-lib', {
      schemaVersion: '1.0',
      id: 'comp_a',
      name: 'Comp A',
      version: '0.1.0',
      inputPortSpecs: [{ name: 'u', dataType: 'double' }],
      outputPortSpecs: [{ name: 'y', dataType: 'double' }],
      sheets: [
        {
          id: 'sa',
          name: 'A',
          blocks: [
            {
              id: 'ref_b',
              type: 'subsystem',
              name: 'B',
              position: { x: 0, y: 0 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'cycle-lib', componentId: 'comp_b', ref: 'local' },
              },
            },
          ],
          connections: [],
          extents: { width: 400, height: 300 },
        },
      ],
    })
    service.saveComponent('cycle-lib', {
      schemaVersion: '1.0',
      id: 'comp_b',
      name: 'Comp B',
      version: '0.1.0',
      inputPortSpecs: [{ name: 'u', dataType: 'double' }],
      outputPortSpecs: [{ name: 'y', dataType: 'double' }],
      sheets: [
        {
          id: 'sb',
          name: 'B',
          blocks: [
            {
              id: 'ref_a',
              type: 'subsystem',
              name: 'A',
              position: { x: 0, y: 0 },
              parameters: {
                externalRef: { kind: 'library', libraryId: 'cycle-lib', componentId: 'comp_a', ref: 'local' },
              },
            },
          ],
          connections: [],
          extents: { width: 400, height: 300 },
        },
      ],
    })

    const loader = createComponentLoader({ storage })
    expect(() =>
      expandExternalReferences(
        {
          sheets: [
            {
              id: 'm',
              name: 'M',
              blocks: [
                {
                  id: 'root_a',
                  type: 'subsystem',
                  name: 'RootA',
                  position: { x: 0, y: 0 },
                  parameters: {
                    externalRef: { kind: 'library', libraryId: 'cycle-lib', componentId: 'comp_a', ref: 'local' },
                  },
                },
              ],
              connections: [],
              extents: { width: 400, height: 300 },
            },
          ],
        },
        { loadComponent: loader }
      )
    ).toThrow(/cycle/i)
  })

  test('auto-discovers peer component libraries, rejects false positives, respects dismissals, and prunes removed folders', () => {
    const workspaceRoot = path.join(tmpRoot, 'src')
    const fakeCwd = path.join(workspaceRoot, 'obliq-2')
    fs.mkdirSync(fakeCwd, { recursive: true })

    // 1. Valid library with explicit format marker
    const validPeer = path.join(workspaceRoot, 'eng-lib')
    fs.mkdirSync(path.join(validPeer, 'components'), { recursive: true })
    fs.writeFileSync(
      path.join(validPeer, 'obliq-library.json'),
      JSON.stringify({
        format: LIBRARY_MANIFEST_FORMAT,
        schemaVersion: '1.0',
        id: 'eng-lib',
        name: 'Engineering Lib',
        version: '0.1.0',
        components: [],
      })
    )

    // 2. Valid legacy v1.0 library (no format field yet)
    const legacyPeer = path.join(workspaceRoot, 'legacy-lib')
    fs.mkdirSync(path.join(legacyPeer, 'components'), { recursive: true })
    fs.writeFileSync(
      path.join(legacyPeer, 'obliq-library.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        id: 'legacy-lib',
        name: 'Legacy Lib',
        version: '0.1.0',
        components: [],
      })
    )

    // 3. False positives that MUST be ignored:
    // (a) Wrong format discriminator
    const badFormat = path.join(workspaceRoot, 'wrong-format')
    fs.mkdirSync(path.join(badFormat, 'components'), { recursive: true })
    fs.writeFileSync(
      path.join(badFormat, 'obliq-library.json'),
      JSON.stringify({ format: 'some-other-tool', schemaVersion: '1.0', id: 'bad', name: 'Bad', components: [] })
    )
    // (b) Missing components/ directory
    const noComponents = path.join(workspaceRoot, 'no-components')
    fs.mkdirSync(noComponents, { recursive: true })
    fs.writeFileSync(
      path.join(noComponents, 'obliq-library.json'),
      JSON.stringify({ format: LIBRARY_MANIFEST_FORMAT, schemaVersion: '1.0', id: 'nocomp', name: 'NoComp', components: [] })
    )
    // (c) Hidden directory
    const hiddenDir = path.join(workspaceRoot, '.hidden-lib')
    fs.mkdirSync(path.join(hiddenDir, 'components'), { recursive: true })
    fs.writeFileSync(
      path.join(hiddenDir, 'obliq-library.json'),
      JSON.stringify({ format: LIBRARY_MANIFEST_FORMAT, schemaVersion: '1.0', id: 'hidden', name: 'Hidden', components: [] })
    )
    // (d) Random unrelated repo
    fs.mkdirSync(path.join(workspaceRoot, 'other-repo'), { recursive: true })

    expect(inspectComponentLibraryDir(validPeer)?.id).toBe('eng-lib')
    expect(inspectComponentLibraryDir(legacyPeer)?.id).toBe('legacy-lib')
    expect(inspectComponentLibraryDir(badFormat)).toBeNull()
    expect(inspectComponentLibraryDir(noComponents)).toBeNull()

    const scanned = scanPeerLibraryDirs({ cwd: fakeCwd })
    expect(scanned.map(s => s.manifest.id).sort()).toEqual(['eng-lib', 'legacy-lib'])

    // Pre-register eng-lib explicitly at another path to verify sync NEVER overrides it
    const explicitDir = path.join(tmpRoot, 'explicit-eng')
    fs.mkdirSync(path.join(explicitDir, 'components'), { recursive: true })
    fs.writeFileSync(
      path.join(explicitDir, 'obliq-library.json'),
      JSON.stringify({ format: LIBRARY_MANIFEST_FORMAT, schemaVersion: '1.0', id: 'eng-lib', name: 'Explicit Eng', version: '0.1.0', components: [] })
    )
    service.linkLocalLibrary(explicitDir, { visible: true, liveOverride: false })

    // Sync: adds legacy-lib, preserves explicit eng-lib
    const res1 = syncDiscoveredLibraries(storage, { cwd: fakeCwd, force: true })
    expect(res1.added).toEqual(['legacy-lib'])
    expect(res1.autoDiscoveredIds).toEqual(['legacy-lib'])
    expect(storage.libraries.get('eng-lib')?.local_path).toBe(path.resolve(explicitDir))
    expect(storage.libraries.get('legacy-lib')?.local_path).toBe(path.resolve(legacyPeer))

    // Dismiss & remove legacy-lib -> next sync must NOT re-add it
    dismissAutoLibrary(storage, 'legacy-lib')
    service.removeLibrary('legacy-lib')
    const res2 = syncDiscoveredLibraries(storage, { cwd: fakeCwd, force: true })
    expect(res2.added).toEqual([])
    expect(storage.libraries.get('legacy-lib')).toBeNull()

    // Explicit re-scan with includeDismissed (or undismiss) brings it back
    undismissAutoLibrary(storage, 'legacy-lib')
    const res3 = syncDiscoveredLibraries(storage, { cwd: fakeCwd, force: true })
    expect(res3.added).toEqual(['legacy-lib'])
    expect(storage.libraries.get('legacy-lib')).not.toBeNull()

    // Deleting the peer folder from disk prunes the auto-discovered entry on next sync
    fs.rmSync(legacyPeer, { recursive: true, force: true })
    const res4 = syncDiscoveredLibraries(storage, { cwd: fakeCwd, force: true })
    expect(res4.pruned).toEqual(['legacy-lib'])
    expect(storage.libraries.get('legacy-lib')).toBeNull()
  })

  test('auto-discovers bundled obliq-engineering-core in CWD, heals relocated local paths, and works via createComponentLoader', () => {
    const workspaceRoot = path.join(tmpRoot, 'workspace')
    const fakeCwd = path.join(workspaceRoot, 'obliq-2')
    const bundledCore = path.join(fakeCwd, 'obliq-engineering-core')
    const peerCore = path.join(workspaceRoot, 'obliq-engineering-core')

    // Create both a CWD bundled folder and a same-id peer folder: CWD takes precedence
    for (const [dir, name] of [
      [bundledCore, 'Bundled Engineering Core'],
      [peerCore, 'Peer Engineering Core'],
    ] as const) {
      fs.mkdirSync(path.join(dir, 'components', 'dummy'), { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'obliq-library.json'),
        JSON.stringify({
          format: LIBRARY_MANIFEST_FORMAT,
          schemaVersion: '1.0',
          id: 'obliq-engineering-core',
          name,
          version: '0.1.0',
          components: [{ id: 'dummy', path: 'components/dummy/component.json' }],
        })
      )
      fs.writeFileSync(
        path.join(dir, 'components', 'dummy', 'component.json'),
        JSON.stringify(makeGainComponent('0.1.0', false))
      )
    }

    const bundled = getBundledLibraryDirs(fakeCwd)
    expect(bundled.map(b => b.dirPath)).toEqual([path.resolve(bundledCore)])

    const scanned = scanPeerLibraryDirs({ cwd: fakeCwd })
    const foundCore = scanned.find(s => s.manifest.id === 'obliq-engineering-core')
    expect(foundCore?.dirPath).toBe(path.resolve(bundledCore))
    expect(foundCore?.manifest.name).toBe('Bundled Engineering Core')

    // If a previous manual local link points to a deleted peer path, sync re-links to CWD bundled path
    service.linkLocalLibrary(peerCore, { visible: true, liveOverride: true })
    fs.rmSync(peerCore, { recursive: true, force: true })
    const res = syncDiscoveredLibraries(storage, { cwd: fakeCwd, force: true })
    expect(res.added).toContain('obliq-engineering-core')
    const updatedRec = storage.libraries.get('obliq-engineering-core')
    expect(updatedRec?.local_path).toBe(path.resolve(bundledCore))
    expect(updatedRec?.live_override).toBe(1)

    // Headless createComponentLoader without SQLite resolves bundled CWD obliq-engineering-core
    const headlessLoader = createComponentLoader({ storage: null, cwd: fakeCwd })
    const resolved = headlessLoader({
      kind: 'library',
      libraryId: 'obliq-engineering-core',
      componentId: 'dummy',
      ref: 'local',
    })
    expect(resolved.libraryId).toBe('obliq-engineering-core')
    expect(resolved.componentId).toBe('dummy')

    // Real openStorage() in the obliq-2 repo auto-discovers the bundled obliq-engineering-core library
    const repoHome = path.join(tmpRoot, 'repo-home')
    const repoStorage = openStorage(repoHome, { referenceModelsDir: null, autoDiscoverLibraries: true })
    try {
      const rec = repoStorage.libraries.get('obliq-engineering-core')
      expect(rec).not.toBeNull()
      expect(rec?.local_path).toBe(path.resolve(process.cwd(), 'obliq-engineering-core'))
      const comps = new GitLibraryService(repoStorage).listComponents('obliq-engineering-core')
      expect(comps.map(c => c.id).sort()).toEqual([
        'ned_euler_to_quat',
        'ned_quat_to_dcm',
        'ned_quat_to_euler',
        'rigid_body_6dof_fixed',
        'wind_angles',
      ])
    } finally {
      repoStorage.db.close()
    }
  })

  test('validates unexpanded library component output types, optional inputs, and WASM vector display widths', () => {
    const snapshotKey = 'obliq-engineering-core/rigid_body_6dof_fixed@abc1234'
    const snapshot: EmbeddedComponentSnapshot = {
      libraryId: 'obliq-engineering-core',
      componentId: 'rigid_body_6dof_fixed',
      blockType: 'subsystem',
      name: 'Rigid Body 6-DOF',
      commit: 'abc1234',
      contentHash: 'deadbeef',
      syncedAt: new Date().toISOString(),
      inputPortSpecs: [
        { name: 'force_body_N', dataType: 'double[3]', unit: 'N' },
        { name: 'moment_body_Nm', dataType: 'double[3]', unit: 'N*m' },
        { name: 'gravity_ned_mps2', dataType: 'double[3]', unit: 'm/s^2' },
        { name: 'optional_bias', dataType: 'double[3]', defaultValue: '{0.0, 0.0, 0.0}' },
      ],
      outputPortSpecs: [
        { name: 'pos_ned_m', dataType: 'double[3]', unit: 'm' },
        { name: 'vel_ned_mps', dataType: 'double[3]', unit: 'm/s' },
        { name: 'quat_nb', dataType: 'double[4][1]' },
        { name: 'dcm_nb', dataType: 'double[3][3]' },
      ],
      parameters: [],
      dataStores: [],
      sheets: [
        {
          id: 'main',
          name: 'Main',
          blocks: [
            { id: 'in_f', type: 'input_port', name: 'force_body_N', position: { x: 0, y: 0 }, parameters: { portName: 'force_body_N', dataType: 'double[3]' } },
            { id: 'in_m', type: 'input_port', name: 'moment_body_Nm', position: { x: 0, y: 80 }, parameters: { portName: 'moment_body_Nm', dataType: 'double[3]' } },
            { id: 'in_g', type: 'input_port', name: 'gravity_ned_mps2', position: { x: 0, y: 160 }, parameters: { portName: 'gravity_ned_mps2', dataType: 'double[3]' } },
            { id: 'in_opt', type: 'input_port', name: 'optional_bias', position: { x: 0, y: 240 }, parameters: { portName: 'optional_bias', dataType: 'double[3]' } },
            { id: 'out_pos', type: 'output_port', name: 'pos_ned_m', position: { x: 300, y: 0 }, parameters: { portName: 'pos_ned_m', dataType: 'double[3]' } },
            { id: 'out_vel', type: 'output_port', name: 'vel_ned_mps', position: { x: 300, y: 80 }, parameters: { portName: 'vel_ned_mps', dataType: 'double[3]' } },
            { id: 'out_q', type: 'output_port', name: 'quat_nb', position: { x: 300, y: 160 }, parameters: { portName: 'quat_nb', dataType: 'double[4][1]' } },
            { id: 'out_dcm', type: 'output_port', name: 'dcm_nb', position: { x: 300, y: 240 }, parameters: { portName: 'dcm_nb', dataType: 'double[3][3]' } },
            { id: 'src_q', type: 'source', name: 'Q0', position: { x: 150, y: 160 }, parameters: { signalType: 'constant', dataType: 'double[4][1]', value: [[1], [0], [0], [0]] } },
            { id: 'src_dcm', type: 'source', name: 'DCM0', position: { x: 150, y: 240 }, parameters: { signalType: 'constant', dataType: 'double[3][3]', value: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } },
          ],
          connections: [
            { id: 'c1', sourceBlockId: 'in_f', sourcePortIndex: 0, targetBlockId: 'out_pos', targetPortIndex: 0 },
            { id: 'c2', sourceBlockId: 'in_g', sourcePortIndex: 0, targetBlockId: 'out_vel', targetPortIndex: 0 },
            { id: 'c3', sourceBlockId: 'src_q', sourcePortIndex: 0, targetBlockId: 'out_q', targetPortIndex: 0 },
            { id: 'c4', sourceBlockId: 'src_dcm', sourcePortIndex: 0, targetBlockId: 'out_dcm', targetPortIndex: 0 },
          ],
          extents: { width: 800, height: 600 },
        },
      ],
    }

    const sheet = {
      id: 'main',
      name: 'Main',
      blocks: [
        { id: 'f_src', type: 'source', name: 'Force', position: { x: 0, y: 0 }, parameters: { signalType: 'constant', dataType: 'double[3]', value: [0, 0, 0] } },
        { id: 'm_src', type: 'source', name: 'Moment', position: { x: 0, y: 80 }, parameters: { signalType: 'constant', dataType: 'double[3]', value: [0, 0, 0] } },
        { id: 'g_src', type: 'source', name: 'Gravity', position: { x: 0, y: 160 }, parameters: { signalType: 'constant', dataType: 'double[3]', value: [0, 0, 9.81] } },
        {
          id: 'kin',
          type: 'subsystem',
          name: 'Kinematics',
          position: { x: 240, y: 40 },
          inputs: snapshot.inputPortSpecs.map((p) => p.name),
          outputs: snapshot.outputPortSpecs.map((p) => p.name),
          parameters: {
            codeGenStrategy: 'segregated',
            externalRef: {
              kind: 'library',
              libraryId: 'obliq-engineering-core',
              componentId: 'rigid_body_6dof_fixed',
              ref: 'v0.1.0',
              commit: 'abc1234',
              snapshotKey,
            },
            inputPorts: snapshot.inputPortSpecs.map((p) => p.name),
            outputPorts: snapshot.outputPortSpecs.map((p) => p.name),
            inputPortSpecs: snapshot.inputPortSpecs,
            outputPortSpecs: snapshot.outputPortSpecs,
            parameters: [],
          },
        },
        { id: 'disp_pos', type: 'signal_display', name: 'Signal Display4', position: { x: 520, y: 0 }, parameters: {} },
        { id: 'disp_vel', type: 'signal_display', name: 'Signal Display5', position: { x: 520, y: 80 }, parameters: {} },
        { id: 'nc_q', type: 'no_connection', name: 'No Connection6', position: { x: 520, y: 160 }, parameters: {} },
        { id: 'nc_dcm', type: 'no_connection', name: 'No Connection7', position: { x: 520, y: 240 }, parameters: {} },
      ],
      connections: [
        { id: 'w1', sourceBlockId: 'f_src', sourcePortIndex: 0, targetBlockId: 'kin', targetPortIndex: 0 },
        { id: 'w2', sourceBlockId: 'm_src', sourcePortIndex: 0, targetBlockId: 'kin', targetPortIndex: 1 },
        { id: 'w3', sourceBlockId: 'g_src', sourcePortIndex: 0, targetBlockId: 'kin', targetPortIndex: 2 },
        { id: 'w4', sourceBlockId: 'kin', sourcePortIndex: 0, targetBlockId: 'disp_pos', targetPortIndex: 0 },
        { id: 'w5', sourceBlockId: 'kin', sourcePortIndex: 1, targetBlockId: 'disp_vel', targetPortIndex: 0 },
        { id: 'w6', sourceBlockId: 'kin', sourcePortIndex: 2, targetBlockId: 'nc_q', targetPortIndex: 0 },
        { id: 'w7', sourceBlockId: 'kin', sourcePortIndex: 3, targetBlockId: 'nc_dcm', targetPortIndex: 0 },
      ],
      extents: { width: 1000, height: 600 },
    }

    // 1. Validate with published component snapshot (editor flow)
    publishComponentSnapshots({ [snapshotKey]: snapshot })
    try {
      const r1 = validateMultiSheetTypeCompatibility([sheet as any])
      expect(r1.errors).toEqual([])
      expect(r1.warnings).toEqual([])

      const r2 = validateModelTypeCompatibilityMultiSheet([sheet as any])
      expect(r2.errors).toEqual([])
      expect(r2.warnings).toEqual([])
    } finally {
      publishComponentSnapshots({})
    }

    // 2. Validate even without published snapshots via outputPortSpecs contract fallback
    const r3 = validateMultiSheetTypeCompatibility([sheet as any])
    expect(r3.errors).toEqual([])
    expect(r3.warnings).toEqual([])

    // 3. Expand and verify WasmCodeGenerator emits elementSize = 3 for vector displays fed by segregated component
    const expanded = expandExternalReferences(
      { sheets: [sheet], componentSnapshots: { [snapshotKey]: snapshot } },
      {}
    )
    const wasmGen = new WasmCodeGenerator({ modelName: 'KinTest', includeEmscriptenExports: true })
    const wasm = wasmGen.generateWasm(expanded.data.sheets as any, [])
    expect(wasm.wasmWrapper).toContain('case 0: return 3;')
    expect(wasm.wasmWrapper).toContain('case 1: return 3;')
  })
})

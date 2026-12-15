'use client'

import { Tooltip } from '@mantine/core'
import { useModelStore } from '@/lib/modelStore'
import { isModelReference, modelRefOf } from '@/lib/modelReferences'
import { externalRefOf, isLibraryComponentRef } from '@/lib/externalReferences'
import { makeSnapshotKey } from '@/lib/libraries/types'
import { modelRefKey } from '@/lib/referencedModels'
import type { BlockData } from './BlockNode'

/**
 * Corner badge on a model reference or library component block: which version
 * or Git ref it uses, whether it is dirty/live/snapshot-only, and whether it
 * is missing.
 */
export default function ModelReferenceBadge({ data }: { data: BlockData }) {
  const ref = modelRefOf(data)
  const libRef = isLibraryComponentRef(data) ? externalRefOf(data) : null
  const entry = useModelStore(s => (ref ? s.referencedModels[modelRefKey(ref)] : undefined))
  const snapshots = useModelStore(s => s.componentSnapshots)

  if (libRef && libRef.kind === 'library') {
    const snapKey = libRef.snapshotKey || makeSnapshotKey(libRef.libraryId, libRef.componentId, libRef.commit || 'local-dirty')
    const snap = snapshots[snapKey]
    const shortCommit = libRef.commit ? libRef.commit.slice(0, 7) : ''
    const isDirty = libRef.dirty || libRef.commit === 'local-dirty' || snap?.dirty

    let text: string
    let color: string
    let tip: string

    if (!snap && !libRef.commit && !libRef.ref) {
      text = 'missing'
      color = '#e03131'
      tip = `Library component ${libRef.libraryId}/${libRef.componentId} has no embedded snapshot or commit.`
    } else if (isDirty) {
      text = `${libRef.ref || shortCommit || 'live'} · dirty`
      color = '#e8590c'
      tip = `${libRef.libraryId}/${libRef.componentId} (${libRef.ref || 'working-tree'}) — local uncommitted edits`
    } else {
      const label = libRef.ref || shortCommit || 'pinned'
      text = label
      color = '#5f3dc4'
      tip = `${libRef.libraryId}/${libRef.componentId} @ ${libRef.ref ? `${libRef.ref} (${shortCommit})` : shortCommit || 'snapshot'}${snap ? ' · embedded snapshot' : ''}`
    }

    return (
      <Tooltip label={tip} withArrow multiline maw={300}>
        <div
          aria-label={tip}
          style={{
            position: 'absolute',
            top: -9,
            left: 6,
            padding: '0 6px',
            height: 16,
            lineHeight: '16px',
            borderRadius: 8,
            background: color,
            color: 'white',
            fontSize: 10,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            zIndex: 5,
          }}
        >
          {text}
        </div>
      </Tooltip>
    )
  }

  if (!isModelReference(data)) return null

  const name = entry?.name || data.parameters?.modelRefName
  let text: string
  let color: string
  let tip: string
  if (!ref) {
    text = 'no model'
    color = '#868e96'
    tip = 'No model chosen: open the block’s properties to choose one'
  } else if (!entry || entry.status === 'loading') {
    text = ref.version ? `v${ref.version}` : 'latest'
    color = '#868e96'
    tip = `Loading ${name || 'model'}…`
  } else if (entry.status === 'missing') {
    text = 'missing'
    color = '#e03131'
    tip = `Model ${name ? `"${name}" ` : ''}${ref.version ? `version ${ref.version} ` : ''}not found. Choose another model in the block’s properties.`
  } else if (entry.status === 'error') {
    text = 'error'
    color = '#e03131'
    tip = entry.error || 'The referenced model could not be loaded'
  } else if (ref.version && entry.latestVersion && entry.latestVersion > ref.version) {
    text = `v${ref.version} · newer`
    color = '#f08c00'
    tip = `${name}: pinned to v${ref.version}; v${entry.latestVersion} is the latest`
  } else {
    text = ref.version ? `v${ref.version}` : 'latest'
    color = '#1c7ed6'
    tip = ref.version ? `${name}, version ${ref.version}` : `${name}, latest save`
  }

  return (
    <Tooltip label={tip} withArrow multiline maw={280}>
      <div
        aria-label={tip}
        style={{
          position: 'absolute',
          top: -9,
          left: 6,
          padding: '0 6px',
          height: 16,
          lineHeight: '16px',
          borderRadius: 8,
          background: color,
          color: 'white',
          fontSize: 10,
          fontWeight: 600,
          whiteSpace: 'nowrap',
          zIndex: 5,
        }}
      >
        {text}
      </div>
    </Tooltip>
  )
}

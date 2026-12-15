// components/BlockContextMenu.tsx - Updated to match ReactFlow pattern

'use client'

import { useEffect, useRef } from 'react'
import { BlockData } from './BlockNode'
import { Sheet } from '@/lib/modelStore'
import { isResizable } from '@/lib/blocks/resizableBlocks'
import { modelRefOf } from '@/lib/modelReferences'
import { externalRefOf, isLibraryComponentRef } from '@/lib/externalReferences'
import { isSubsystemLike } from '@/lib/subsystemReference'
import { modelEditorUrl } from './ModelReferenceConfig'

interface BlockContextMenuProps {
  nodeId: string
  top?: number
  left?: number
  right?: number
  bottom?: number
  block: BlockData
  availableSheets?: Array<{ id: string; name: string }>
  onClose: () => void
  onPropertiesClick: (blockId: string) => void
  onRenameClick?: (blockId: string) => void
  onResizeClick?: (blockId: string) => void
  onToggleShowName?: (blockId: string) => void
  /** Flip or unflip the block (inputs on the right, outputs on the left). */
  onToggleFlip?: (blockId: string) => void
  onSheetNavigate: (sheetId: string) => void
  /** Extract a local subsystem into a reusable library component. */
  onExtractToLibrary?: (blockId: string) => void
  /** Open a read-only preview of a library component's internal sheets. */
  onPeekLibraryComponent?: (blockId: string) => void
}

export default function BlockContextMenu({
  nodeId,
  top,
  left,
  right,
  bottom,
  block,
  availableSheets = [],
  onClose,
  onPropertiesClick,
  onRenameClick,
  onResizeClick,
  onToggleShowName,
  onToggleFlip,
  onSheetNavigate,
  onExtractToLibrary,
  onPeekLibraryComponent,
  ...props
}: BlockContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose()
      }
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
      }
    }

    document.addEventListener('click', handleClick, true)
    document.addEventListener('keydown', handleEscape)

    return () => {
      document.removeEventListener('click', handleClick, true)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [onClose])

  // Check if this is a subsystem block (including for_iterator_subsystem) with sheets
  const isSubsystem = isSubsystemLike(block)
  const subsystemSheets = isSubsystem && block.parameters?.sheets 
    ? block.parameters.sheets
    : []

  // Only show the Open Sheet option if there are sheets
  const hasSheets = subsystemSheets.length > 0

  return (
    <div
      ref={menuRef}
      style={{ top, left, right, bottom }}
      className="context-menu absolute z-50 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg py-1 min-w-[180px]"
      {...props}
    >
      {/* Properties menu item */}
      <button
        className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
        onClick={() => onPropertiesClick(block.id)}
      >
        Properties...
      </button>

      {/* A library component opens in Authoring Mode or read-only Peek Inside */}
      {isLibraryComponentRef(block) && (() => {
        const ref = externalRefOf(block)
        if (!ref || ref.kind !== 'library') return null
        return (
          <>
            {onPeekLibraryComponent && (
              <button
                className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                onClick={() => onPeekLibraryComponent(block.id)}
              >
                Peek Inside (Read-Only)
              </button>
            )}
            <button
              className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
              onClick={() => {
                window.open(
                  `/libraries/${encodeURIComponent(ref.libraryId)}/components/${encodeURIComponent(ref.componentId)}`,
                  '_blank',
                  'noopener'
                )
              }}
            >
              Open in Authoring Mode ↗
            </button>
          </>
        )
      })()}

      {/* Local subsystem: Extract to Library Component */}
      {isSubsystem && hasSheets && !modelRefOf(block) && !isLibraryComponentRef(block) && onExtractToLibrary && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-violet-700 dark:text-violet-300 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => onExtractToLibrary(block.id)}
        >
          Extract to Library Component…
        </button>
      )}

      {/* A model reference opens its model in a new tab */}
      {modelRefOf(block) && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => {
            const ref = modelRefOf(block)!
            window.open(modelEditorUrl(ref.modelId, ref.version), '_blank', 'noopener')
          }}
        >
          Open Model ↗
        </button>
      )}

      {/* Rename menu item */}
      {onRenameClick && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => onRenameClick(block.id)}
        >
          Rename...
        </button>
      )}

      {/* Show/hide the block's name on the canvas. A missing showName means
          "show", so blocks predating the setting read as visible. */}
      {onToggleShowName && block.type !== 'no_connection' && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => onToggleShowName(block.id)}
        >
          {block.parameters?.showName !== false ? 'Hide Name' : 'Show Name'}
        </button>
      )}

      {/* Flip: inputs on the right and outputs on the left. Only the port
          sides change; text and icons stay as they are. */}
      {onToggleFlip && block.type !== 'comment' && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => onToggleFlip(block.id)}
        >
          {block.parameters?.flipped === true ? 'Unflip Block' : 'Flip Block'}
        </button>
      )}

      {/* Resize menu item — only for block types that support visual resize */}
      {onResizeClick && isResizable(block.type) && (
        <button
          className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
          onClick={() => onResizeClick(block.id)}
        >
          Resize...
        </button>
      )}

      {/* Subsystem sheet navigation - only show if subsystem has sheets */}
      {isSubsystem && hasSheets && (
        <>
          <div className="border-t border-gray-200 dark:border-gray-700 my-1" />
          <div className="relative group">
            <div className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center justify-between cursor-pointer">
              <span>Open Sheet</span>
              <span className="ml-2 text-xs text-gray-500">
                ({subsystemSheets.length} sheet{subsystemSheets.length !== 1 ? 's' : ''}) ▶
              </span>
            </div>
            
            {/* Submenu */}
            <div className="absolute left-full top-0 ml-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-md shadow-lg py-1 min-w-[150px] opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200">
              {subsystemSheets.map((sheet: Sheet) => (
                <button
                  key={sheet.id}
                  className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700"
                  onClick={() => onSheetNavigate(sheet.id)}
                >
                  {sheet.name}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
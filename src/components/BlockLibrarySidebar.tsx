'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Box,
  Text,
  TextInput,
  Button,
  Badge,
  Group,
  Stack,
  ScrollArea,
  Paper,
  Flex,
  SegmentedControl,
  Divider,
  Anchor,
  useMantineColorScheme
} from '@mantine/core'
import { IconSearch, IconPackages } from '@tabler/icons-react'
import { libraryApi, type LibraryListItem } from '@/lib/libraryApi'
import type { ComponentSummary } from '@/lib/libraries/types'

export interface LibraryComponentDragPayload {
  libraryId: string
  componentId: string
  ref?: string
}

export interface BlockType {
  id: string
  name: string
  category: string
  description: string
  icon: string
  vectorSupport?: 'full' | 'scalar-only' | 'element-wise' | 'partial'
}

/** The block palette. Exported for the tests that check it against the registry. */
export const blockTypes: BlockType[] = [
  // Math Operations
  {
    id: 'sum',
    name: 'Sum',
    category: 'Math',
    description: 'Add multiple inputs',
    icon: '∑',
    vectorSupport: 'full'
  },
  {
    id: 'multiply',
    name: 'Multiply',
    category: 'Math',
    description: 'Multiply inputs',
    icon: '×',
    vectorSupport: 'full'
  },
  {
    id: 'divide',
    name: 'Divide',
    category: 'Math',
    description: 'Element-wise num / den',
    icon: '÷',
    vectorSupport: 'full'
  },
  {
    id: 'scale',
    name: 'Scale',
    category: 'Math',
    description: 'Multiply by constant',
    icon: 'K',
    vectorSupport: 'full'
  },
  {
    id: 'evaluate',
    name: 'Evaluate',
    category: 'Math',
    description: 'Custom expression evaluator',
    icon: 'f(x)',
    vectorSupport: 'scalar-only'
  },
   {
    id: 'abs',
    name: 'Absolute Value',
    category: 'Math',
    description: 'Absolute value of scalar input',
    icon: '|x|',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'square',
    name: 'Square (x²)',
    category: 'Math',
    description: 'Element-wise square y = u²',
    icon: 'x²',
    vectorSupport: 'full'
  },
  {
    id: 'uminus',
    name: 'Unary Minus',
    category: 'Math',
    description: 'Negates input signal',
    icon: '-x',
    vectorSupport: 'full'
  },
  {
    id: 'sign',
    name: 'Sign',
    category: 'Math',
    description: 'Signum: −1, 0, or +1',
    icon: '±',
    vectorSupport: 'full'
  },

  // Limit (Math, as in the registry), then the Discontinuities
  {
    id: 'limit',
    name: 'Limit',
    category: 'Math',
    description: 'Clamp signal to range',
    icon: '⊏⊐',
    vectorSupport: 'full'
  },
  {
    id: 'saturation_dynamic',
    name: 'Saturation Dynamic',
    category: 'Discontinuities',
    description: 'Clamp u between the limit signals lo and up',
    icon: '⊏u⊐',
    vectorSupport: 'full'
  },
  {
    id: 'relay',
    name: 'Relay',
    category: 'Discontinuities',
    description: 'Hysteresis switch',
    icon: '⟳',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'rate_limiter',
    name: 'Rate Limiter',
    category: 'Discontinuities',
    description: 'Limit rate of change',
    icon: '⊿',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'quantizer',
    name: 'Quantizer',
    category: 'Discontinuities',
    description: 'Round to quantum steps',
    icon: '◫',
    vectorSupport: 'full'
  },
  {
    id: 'edge_detect',
    name: 'Edge Detect',
    category: 'Discontinuities',
    description: 'Pulse on rising/falling edge',
    icon: '⌃',
    vectorSupport: 'scalar-only'
  },

  // Matrix / signal plumbing
  {
    id: 'selector',
    name: 'Selector',
    category: 'Matrix',
    description: 'Pick vector elements by index',
    icon: '[:] ',
    vectorSupport: 'partial'
  },

  // Data stores (model-scoped shared signals)
  {
    id: 'data_store_write',
    name: 'Data Store Write',
    category: 'Data',
    description: 'Write named model store',
    icon: 'DS↓',
    vectorSupport: 'full'
  },
  {
    id: 'data_store_read',
    name: 'Data Store Read',
    category: 'Data',
    description: 'Read named model store',
    icon: 'DS↑',
    vectorSupport: 'full'
  },

  // Dynamic Systems
  {
    id: 'transfer_function',
    name: 'Transfer Function',
    category: 'Dynamic',
    description: 'Laplace transfer function',
    icon: 'H(s)',
    vectorSupport: 'element-wise'
  },
  {
    id: 'notch_filter',
    name: 'Notch Filter',
    category: 'Dynamic',
    description: 'Notch with a centre frequency and depth that can change',
    icon: 'N(f)',
    vectorSupport: 'element-wise'
  },
  {
    id: 'spectrum_peaks',
    name: 'Spectrum Peaks',
    category: 'Dynamic',
    description: 'Track the strongest frequencies in a signal',
    icon: 'P(f)',
  },
  {
    id: 'discrete_transform',
    name: 'Discrete Transform',
    category: 'Dynamic',
    description: 'Z-transform with sample interval',
    icon: 'H(z)',
    vectorSupport: 'element-wise'
  },
  {
    id: 'integrator',
    name: 'Integrator',
    category: 'Dynamic',
    description: 'Integrate signal over time',
    icon: '∫',
    vectorSupport: 'element-wise'
  },
  {
    id: 'unit_delay',
    name: 'Unit Delay',
    category: 'Dynamic',
    description: 'z⁻¹ delay (previous sample)',
    icon: 'z⁻¹',
    vectorSupport: 'element-wise'
  },
  {
    id: 'derivative',
    name: 'Derivative',
    category: 'Dynamic',
    description: 'Backward-difference time derivative du/dt',
    icon: 'du/dt',
    vectorSupport: 'element-wise'
  },
  {
    id: 'variable_transport_delay',
    name: 'Variable Transport Delay',
    category: 'Dynamic',
    description: 'Delay signal by time-varying delay input',
    icon: 'u(t-d)',
    vectorSupport: 'scalar-only'
  },

  // Sources & Sinks
  {
    id: 'input_port',
    name: 'Input Port',
    category: 'Ports',
    description: 'External input',
    icon: '→',
    vectorSupport: 'full'
  },
  {
    id: 'output_port',
    name: 'Output Port',
    category: 'Ports',
    description: 'External output',
    icon: '⇥',
    vectorSupport: 'full'
  },
  {
    id: 'source',
    name: 'Source',
    category: 'Sources',
    description: 'Constant or signal generator',
    icon: '◦',
    vectorSupport: 'full'
  },
  {
    id: 'clock',
    name: 'Clock',
    category: 'Sources',
    description: 'Simulation time output',
    icon: '⏱',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'random_noise',
    name: 'Random Noise',
    category: 'Sources',
    description: 'Seeded Gaussian or uniform noise',
    icon: '〰',
    vectorSupport: 'full'
  },
  {
    id: 'iteration_index',
    name: 'Iteration Index',
    category: 'Sources',
    description: 'Current loop index inside a For Iterator Subsystem',
    icon: 'i',
    vectorSupport: 'scalar-only'
  },

  // Display & Logging
  {
    id: 'signal_display',
    name: 'Signal Display',
    category: 'Display',
    description: 'Plot signal values',
    icon: '📊',
    vectorSupport: 'full'
  },
  {
    id: 'signal_logger',
    name: 'Signal Logger',
    category: 'Display',
    description: 'Log signal data',
    icon: '📝',
    vectorSupport: 'full'
  },
  {
    id: 'assert',
    name: 'Assert',
    category: 'Display',
    description: 'Test check: bounds, near expected, or true',
    icon: '✓',
    vectorSupport: 'full'
  },
  {
    id: 'no_connection',
    name: 'No Connection',
    category: 'Sinks',
    description: 'Mark signal as unused',
    icon: '✕',
    vectorSupport: 'full'
  },

  // Lookup Tables
  {
    id: 'lookup_1d',
    name: '1-D Lookup',
    category: 'Lookup',
    description: '1D interpolation table (scalar only)',
    icon: '1D',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'lookup_2d',
    name: '2-D Lookup',
    category: 'Lookup',
    description: '2D interpolation table (scalar only)',
    icon: '2D',
    vectorSupport: 'scalar-only'
  },

  // Subsystems
  {
    id: 'subsystem',
    name: 'Subsystem',
    category: 'Hierarchy',
    description: 'Nested model block',
    icon: '📦',
    vectorSupport: 'full'
  },
  {
    id: 'for_iterator_subsystem',
    name: 'For Iterator Subsystem',
    category: 'Hierarchy',
    description: 'Execute nested body N times per step',
    icon: 'For',
    vectorSupport: 'full'
  },
  {
    id: 'model_reference',
    name: 'Model Reference',
    category: 'Hierarchy',
    description: 'Embed another saved model',
    icon: '🔗',
    vectorSupport: 'full'
  },
  {
    id: 'sheet_label_sink',
    name: 'Sheet Label Sink',
    category: 'Sheet Labels',
    description: 'Capture a signal and make it available by name across sheets',
    icon: '↓L',
    vectorSupport: 'full'
  },
  {
    id: 'sheet_label_source',
    name: 'Sheet Label Source',
    category: 'Sheet Labels',
    description: 'Output a signal captured by a Sheet Label Sink with matching name',
    icon: '↑L',
    vectorSupport: 'full'
  },

  {
    id: 'trig',
    name: 'Trig Function',
    category: 'Math',
    description: 'Compute trigonometric functions; angles are radians',
    icon: 'sin(x)',
    vectorSupport: 'scalar-only'
  },

  // Matrix Operations
  {
    id: 'matrix_multiply',
    name: 'Matrix Multiply',
    category: 'Matrix',
    description: 'Matrix multiplication (scalar×matrix or matrix×matrix)',
    icon: '⊗',
    vectorSupport: 'full'
  },
   {
    id: 'transpose',
    name: 'Transpose',
    category: 'Matrix',
    description: 'Matrix/vector transpose operation',
    icon: 'Aᵀ',
    vectorSupport: 'full'
  },
  {
    id: 'mux',
    name: 'Mux',
    category: 'Matrix',
    description: 'Combine scalars into vector/matrix',
    icon: '▦',
    vectorSupport: 'full'
  },
  {
    id: 'demux',
    name: 'Demux',
    category: 'Matrix',
    description: 'Split vector/matrix into scalars',
    icon: '▥',
    vectorSupport: 'full'
  },
  {
    id: 'mag',
    name: 'Magnitude',
    category: 'Vector',
    description: 'Calculate magnitude of a vector',
    icon: '|v|',
    vectorSupport: 'full'
  },
  {
    id: 'cross',
    name: 'Cross Product',
    category: 'Vector',
    description: 'Calculate cross product of two vectors',
    icon: 'A×B',
    vectorSupport: 'full'
  },
   {
    id: 'dot',
    name: 'Dot Product',
    category: 'Vector',
    description: 'Calculate dot product of two vectors (a scalar result)',
    icon: 'A.B',
    vectorSupport: 'full'
  },

  // Aerospace
  {
    id: 'atmosphere',
    name: 'Atmosphere',
    category: 'Aerospace',
    description: 'COESA 1976: T, P, ρ, a vs altitude',
    icon: 'Atm',
    vectorSupport: 'scalar-only'
  },
  {
    id: 'orientation_conversion',
    name: 'Orientation Conversion',
    category: 'Aerospace',
    description: 'Convert between Euler angles, DCM, and Quaternion representations',
    icon: 'E↔q',
    vectorSupport: 'full'
  },
  {
    id: 'units_conversion',
    name: 'Units Conversion',
    category: 'Aerospace',
    description: 'Convert between SI and American/Imperial engineering units',
    icon: 'U',
    vectorSupport: 'full'
  },
  {
    id: 'body2quaternion_rates',
    name: 'Body→Quat Rates',
    category: 'Aerospace',
    description: 'Convert body angular rates (P,Q,R) to quaternion rates given orientation quaternion',
    icon: 'ω→q̇',
    vectorSupport: 'full'
  },

  // Control Flow
  {
    id: 'if',
    name: 'If',
    category: 'Control',
    description: 'Conditional signal selection',
    icon: '?:',
    vectorSupport: 'full'
  },
  {
    id: 'condition',
    name: 'Condition',
    category: 'Control',
    description: 'Compare signal to constant',
    icon: 'x1 ? c',
    vectorSupport: 'scalar-only'
  },

  // Annotation
  {
    id: 'comment',
    name: 'Comment',
    category: 'Annotation',
    description: 'Text annotation with Markdown/LaTeX',
    icon: '📝'
  },

]

const categories = Array.from(new Set(blockTypes.map(block => block.category)))

interface DraggableBlockProps {
  blockType: BlockType
}

function DraggableBlock({ blockType }: DraggableBlockProps) {
  const { colorScheme } = useMantineColorScheme()
  const isDark = colorScheme === 'dark'

  const handleDragStart = (e: React.DragEvent) => {
    // Set the block type data for ReactFlow
    e.dataTransfer.setData('text/plain', blockType.id)
    e.dataTransfer.setData('application/reactflow', blockType.id)
    e.dataTransfer.effectAllowed = 'copy'

    // Create a custom drag image
    const dragImage = document.createElement('div')
    dragImage.className = 'p-2 bg-blue-500 text-white rounded shadow-lg'
    dragImage.textContent = blockType.name
    dragImage.style.position = 'absolute'
    dragImage.style.top = '-1000px'
    document.body.appendChild(dragImage)

    e.dataTransfer.setDragImage(dragImage, 0, 0)

    // Clean up the drag image after a short delay
    setTimeout(() => {
      document.body.removeChild(dragImage)
    }, 0)
  }

  // Get vector support badge
  const getVectorBadge = () => {
    switch (blockType.vectorSupport) {
      case 'full':
        return (
          <Badge size="xs" color="green" variant="light" title="Supports scalar and vector signals">
            V
          </Badge>
        )
      case 'element-wise':
        return (
          <Badge size="xs" color="blue" variant="light" title="Processes vectors element-wise">
            E
          </Badge>
        )
      case 'scalar-only':
        return (
          <Badge size="xs" color="yellow" variant="light" title="Scalar inputs only">
            S
          </Badge>
        )
      case 'partial':
        return (
          <Badge size="xs" color="gray" variant="light" title="Vector support depends on configuration">
            P
          </Badge>
        )
      default:
        return null
    }
  }

  // Get extended tooltip
  const getTooltip = () => {
    let tooltip = blockType.description
    switch (blockType.vectorSupport) {
      case 'full':
        tooltip += '\n✓ Supports both scalar and vector signals'
        break
      case 'element-wise':
        tooltip += '\n✓ Processes vector signals element-by-element'
        break
      case 'scalar-only':
        tooltip += '\n⚠ Requires scalar inputs only'
        break
      case 'partial':
        tooltip += '\n◐ Vector support depends on configuration'
        break
    }
    return tooltip
  }

  return (
    <Paper
      draggable
      onDragStart={handleDragStart}
      p="sm"
      withBorder
      shadow="xs"
      style={{ cursor: 'grab' }}
      title={getTooltip()}
    >
      <Flex align="center" gap="sm" style={{ pointerEvents: 'none' }}>
        <Box
          w={32}
          h={32}
          style={(theme) => ({
            backgroundColor: isDark ? theme.colors.blue[9] : theme.colors.blue[1],
            borderRadius: theme.radius.sm,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'monospace',
            fontSize: theme.fontSizes.sm,
            color: isDark ? theme.colors.blue[2] : theme.colors.blue[7],
          })}
        >
          {blockType.icon}
        </Box>
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Group gap={8}>
            <Text size="sm" fw={500} truncate>
              {blockType.name}
            </Text>
            {getVectorBadge()}
          </Group>
          <Text size="xs" c="dimmed" truncate>
            {blockType.description}
          </Text>
        </Box>
      </Flex>
    </Paper>
  )
}

function DraggableLibraryComponent({
  library,
  component,
}: {
  library: LibraryListItem
  component: ComponentSummary
}) {
  const { colorScheme } = useMantineColorScheme()
  const isDark = colorScheme === 'dark'

  const handleDragStart = (e: React.DragEvent) => {
    const payload: LibraryComponentDragPayload = {
      libraryId: library.id,
      componentId: component.id,
      ref: library.gitStatus?.tags?.[0] || library.default_ref || library.gitStatus?.headCommit || undefined,
    }
    e.dataTransfer.setData('application/reactflow', 'library_component')
    e.dataTransfer.setData('application/obliq-component', JSON.stringify(payload))
    e.dataTransfer.setData('text/plain', 'library_component')
    e.dataTransfer.effectAllowed = 'copy'
  }

  const tooltipLines: string[] = []
  tooltipLines.push(`${component.name} (${library.name})`)
  if (component.description) tooltipLines.push(component.description)
  if (component.inputPortSpecs?.length) {
    const inStr = component.inputPortSpecs
      .map((p) => `${p.name}:${p.dataType}${p.unit ? `[${p.unit}]` : ''}`)
      .join(', ')
    tooltipLines.push(`In: ${inStr}`)
  }
  if (component.outputPortSpecs?.length) {
    const outStr = component.outputPortSpecs
      .map((p) => `${p.name}:${p.dataType}${p.unit ? `[${p.unit}]` : ''}`)
      .join(', ')
    tooltipLines.push(`Out: ${outStr}`)
  }
  if (component.parameters?.length > 0) {
    tooltipLines.push(`Parameters: ${component.parameters.length}`)
  }

  return (
    <Paper
      draggable
      onDragStart={handleDragStart}
      p="sm"
      withBorder
      shadow="xs"
      style={{
        cursor: 'grab',
        borderLeft: '3px solid var(--mantine-color-violet-6)',
      }}
      title={tooltipLines.join('\n')}
    >
      <Flex align="center" gap="sm" style={{ pointerEvents: 'none' }}>
        <Box
          w={32}
          h={32}
          style={(theme) => ({
            backgroundColor: isDark ? theme.colors.violet[9] : theme.colors.violet[1],
            borderRadius: theme.radius.sm,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'monospace',
            fontSize: theme.fontSizes.xs,
            color: isDark ? theme.colors.violet[2] : theme.colors.violet[7],
          })}
        >
          {component.icon || '◈'}
        </Box>
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Group gap={6} wrap="nowrap">
            <Text size="sm" fw={500} truncate>
              {component.name}
            </Text>
            {component.deprecated && (
              <Badge size="xs" color="yellow" variant="light">
                deprecated
              </Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed" truncate>
            {component.description || `${component.inputPortSpecs.length} in · ${component.outputPortSpecs.length} out`}
          </Text>
        </Box>
      </Flex>
    </Paper>
  )
}

export default function BlockLibrarySidebar({ hideLibraries = false }: { hideLibraries?: boolean } = {}) {
  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [sourceFilter, setSourceFilter] = useState<'all' | 'builtin' | 'libraries'>('all')
  const [visibleLibraries, setVisibleLibraries] = useState<LibraryListItem[]>([])

  useEffect(() => {
    if (hideLibraries) return
    let cancelled = false
    libraryApi
      .list({ visibleOnly: true, includeComponents: true })
      .then((res) => {
        if (!cancelled) setVisibleLibraries(res.libraries || [])
      })
      .catch(() => {
        // Non-fatal: built-in blocks remain usable even if library API is unavailable
      })
    return () => {
      cancelled = true
    }
  }, [hideLibraries])

  const query = searchTerm.trim().toLowerCase()

  const filteredBlocks =
    sourceFilter === 'libraries'
      ? []
      : blockTypes.filter(block => {
          const matchesSearch =
            !query ||
            block.name.toLowerCase().includes(query) ||
            block.description.toLowerCase().includes(query)
          const matchesCategory = !selectedCategory || block.category === selectedCategory
          return matchesSearch && matchesCategory
        })

  const filteredLibraries =
    hideLibraries || sourceFilter === 'builtin'
      ? []
      : visibleLibraries
          .map((lib) => {
            const comps = (lib.components || []).filter((c) => {
              const matchesSearch =
                !query ||
                c.name.toLowerCase().includes(query) ||
                c.id.toLowerCase().includes(query) ||
                (c.description || '').toLowerCase().includes(query) ||
                (c.category || '').toLowerCase().includes(query) ||
                lib.name.toLowerCase().includes(query)
              const matchesCategory =
                !selectedCategory ||
                sourceFilter === 'libraries' ||
                (c.category || '').toLowerCase() === selectedCategory.toLowerCase()
              return matchesSearch && matchesCategory
            })
            return { library: lib, components: comps }
          })
          .filter((entry) => entry.components.length > 0)

  const totalLibraryComponents = filteredLibraries.reduce((sum, e) => sum + e.components.length, 0)

  return (
    <Box w="100%" h="100%" style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <Box p="md" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
        <Group justify="space-between" mb="xs">
          <Text size="lg" fw={600}>Block Library</Text>
          {!hideLibraries && (
            <Anchor component={Link} href="/libraries" size="xs" c="violet">
              <Group gap={4}>
                <IconPackages size={14} />
                <span>Manage</span>
              </Group>
            </Anchor>
          )}
        </Group>

        {/* Search */}
        <TextInput
          placeholder="Search blocks and components..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.currentTarget.value)}
          leftSection={<IconSearch size={16} />}
          size="sm"
        />

        {!hideLibraries && (
          <SegmentedControl
            fullWidth
            size="xs"
            mt="xs"
            value={sourceFilter}
            onChange={(val) => {
              setSourceFilter(val as 'all' | 'builtin' | 'libraries')
              if (val === 'libraries') setSelectedCategory(null)
            }}
            data={[
              { label: 'All', value: 'all' },
              { label: 'Built-in', value: 'builtin' },
              { label: 'Libraries', value: 'libraries' },
            ]}
          />
        )}
      </Box>

      {/* Category Filter (for built-in blocks) */}
      {sourceFilter !== 'libraries' && (
        <Box p="md" style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}>
          <Group gap={4}>
            <Button
              size="xs"
              variant={!selectedCategory ? 'light' : 'subtle'}
              color={!selectedCategory ? 'blue' : 'gray'}
              onClick={() => setSelectedCategory(null)}
              radius="xl"
            >
              All
            </Button>
            {categories.map(category => (
              <Button
                key={category}
                size="xs"
                variant={selectedCategory === category ? 'light' : 'subtle'}
                color={selectedCategory === category ? 'blue' : 'gray'}
                onClick={() => setSelectedCategory(category)}
                radius="xl"
              >
                {category}
              </Button>
            ))}
          </Group>
        </Box>
      )}

      {/* Block List */}
      <ScrollArea style={{ flex: 1 }} p="md">
        <Stack gap="sm">
          {filteredLibraries.length > 0 && (
            <>
              {filteredLibraries.map(({ library, components }) => (
                <Stack key={library.id} gap="xs">
                  <Group justify="space-between" gap={4}>
                    <Text size="xs" fw={700} tt="uppercase" c="violet">
                      {library.name}
                    </Text>
                    <Badge size="xs" variant="light" color="violet">
                      {components.length}
                    </Badge>
                  </Group>
                  {components.map((comp) => (
                    <DraggableLibraryComponent
                      key={`${library.id}/${comp.id}`}
                      library={library}
                      component={comp}
                    />
                  ))}
                </Stack>
              ))}
              {filteredBlocks.length > 0 && <Divider my="xs" label="Built-in Blocks" labelPosition="center" />}
            </>
          )}

          {filteredBlocks.length === 0 && totalLibraryComponents === 0 ? (
            <Box py="xl" ta="center">
              <Text size="sm" c="dimmed">
                {sourceFilter === 'libraries' && visibleLibraries.length === 0
                  ? 'No visible component libraries'
                  : 'No blocks found'}
              </Text>
              <Text size="xs" c="dimmed" mt={4}>
                {sourceFilter === 'libraries' && visibleLibraries.length === 0 ? (
                  <Anchor component={Link} href="/libraries" size="xs">
                    Open Library Manager to clone or link a library
                  </Anchor>
                ) : (
                  'Try adjusting your search or filter'
                )}
              </Text>
            </Box>
          ) : (
            filteredBlocks.map(blockType => (
              <DraggableBlock key={blockType.id} blockType={blockType} />
            ))
          )}
        </Stack>
      </ScrollArea>

      {/* Footer with Legend and Instructions */}
      <Box p="md" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
        <Text size="xs" c="dimmed" ta="center" mb="xs">
          <Text span fw={500}>Drag blocks onto the canvas</Text>
          <br />
          Click and hold to drag - Release over canvas to place
        </Text>
        <Group justify="center" gap="md">
          <Group gap={4}>
            <Badge size="xs" color="green" variant="light">V</Badge>
            <Text size="xs" c="dimmed">Vector</Text>
          </Group>
          <Group gap={4}>
            <Badge size="xs" color="blue" variant="light">E</Badge>
            <Text size="xs" c="dimmed">Element-wise</Text>
          </Group>
          <Group gap={4}>
            <Badge size="xs" color="yellow" variant="light">S</Badge>
            <Text size="xs" c="dimmed">Scalar only</Text>
          </Group>
          <Group gap={4}>
            <Badge size="xs" color="gray" variant="light">P</Badge>
            <Text size="xs" c="dimmed">Partial</Text>
          </Group>
        </Group>
      </Box>
    </Box>
  )
}

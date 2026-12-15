// lib/modelSchema.ts
import { z } from 'zod'
import { BlockTypes, type BlockType } from './blockTypeRegistry'

/**
 * SignalValue defines valid types for signals in the interactive simulation subsystem
 */
export type SignalValue = number | number[] | number[][] | boolean | boolean[]

// Block position schema
const PositionSchema = z.object({
  x: z.number(),
  y: z.number()
})

// Signal type schema as C-language types
const SignalTypeSchema = z.enum(['float', 'double', 'long', 'bool'])
  .or(z.string().regex(/^(float|double|long|bool)\[\d+\]$/, 'Invalid array type syntax'))
  .or(z.string().regex(/^(float|double|long|bool)\[\d+\]\[\d+\]$/, 'Invalid matrix type syntax'))

// Forward declaration for recursive schema
const SheetSchema: z.ZodType<any> = z.lazy(() => SheetSchemaDefinition)

// Code generation strategy for subsystems
const CodeGenStrategySchema = z.enum(['flatten', 'segregated', 'segregated_atomic']).default('flatten')

// Model parameter schema (used by both model and subsystem parameters)
// Supports both legacy format (signalType, value) and new C99 format (dataType, defaultValue)
const ModelParameterSchema = z.object({
  name: z.string()
    .min(1, 'Parameter name cannot be empty')
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Parameter name must be a valid identifier (alphanumeric + underscore, no spaces)'),
  // Legacy fields (kept for backward compatibility)
  signalType: SignalTypeSchema.optional(),
  value: z.union([
    z.number(),                          // Scalar
    z.boolean(),                         // Boolean scalar
    z.array(z.number()),                 // Number vector
    z.array(z.boolean()),                // Boolean vector
    z.array(z.array(z.number())),        // Number matrix
    z.array(z.array(z.boolean()))        // Boolean matrix
  ]).optional(),
  // New C99-style fields
  dataType: SignalTypeSchema.optional(),           // C-style type (double, float[3], double[2][3], etc.)
  defaultValue: z.string().optional()              // C99 initializer string (e.g., "42", "{1, 2, 3}", "{{1, 0}, {0, 1}}")
})

// Model-scoped or subsystem-scoped data store declaration
export const DataStoreSchema = z.object({
  name: z.string()
    .min(1, 'Data store name cannot be empty')
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Data store name must be a valid C identifier'),
  dataType: SignalTypeSchema.optional().default('double' as any),
  initialValue: z.string().optional().default('0')
})

// Structured interface port specification for subsystems and library components
export const SubsystemPortSpecSchema = z.object({
  name: z.string().min(1, 'Port name cannot be empty'),
  dataType: SignalTypeSchema,
  unit: z.string().optional(),
  description: z.string().optional(),
  defaultValue: z.string().optional()
})

// Unified external reference schema (library components and local model references)
export const ExternalRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('library'),
    libraryId: z.string().min(1, 'Library ID cannot be empty'),
    componentId: z.string().min(1, 'Component ID cannot be empty'),
    ref: z.string().min(1, 'Component ref cannot be empty'),
    commit: z.string().optional(),
    contentHash: z.string().optional(),
    snapshotKey: z.string().optional(),
    dirty: z.boolean().optional()
  }),
  z.object({
    kind: z.literal('model'),
    modelId: z.string().min(1, 'Model ID cannot be empty'),
    version: z.number().int().positive().nullable(),
    name: z.string().optional(),
    snapshotKey: z.string().optional()
  })
])

// Subsystem-specific parameters schema
// References (isReference, modelRef, externalRef) share or point to an external body.
const SubsystemParametersSchema = z
  .object({
    inputPorts: z.array(z.string()).optional(),
    outputPorts: z.array(z.string()).optional(),
    /** Optional structured port contracts (types, units, descriptions, defaults) */
    inputPortSpecs: z.array(SubsystemPortSpecSchema).optional(),
    outputPortSpecs: z.array(SubsystemPortSpecSchema).optional(),
    /** Nested sheets — required for inline definitions; empty/omitted for references */
    sheets: z.array(SheetSchema).optional().default([]),
    showEnableInput: z.boolean().optional().default(false),
    codeGenStrategy: CodeGenStrategySchema.optional().default('flatten'),
    // Subsystem-level parameters (schema+defaults on definition; instance values on references)
    parameters: z.array(ModelParameterSchema).optional().default([]),
    /** Lexically scoped data stores owned by this subsystem (private inside components) */
    dataStores: z.array(DataStoreSchema).optional(),
    /** Optional component/subsystem metadata */
    description: z.string().optional(),
    category: z.string().optional(),
    icon: z.string().optional(),
    /**
     * Function of the subsystem in a control loop. The layout uses it for the
     * left-to-right order (src/lib/layout/subsystemRole.ts). It has no effect
     * on simulation or code generation. Absent means "not set".
     */
    subsystemFunction: z.enum(['controller', 'actuator', 'plant', 'sensor', 'compensator', 'other']).optional(),
    /** Drawn mirrored: inputs on the right, outputs on the left. Diagram only. */
    flipped: z.boolean().optional(),
    // Optional visual size overrides for the block on the diagram
    width: z.number().positive('Subsystem width must be positive').optional(),
    height: z.number().positive('Subsystem height must be positive').optional(),
    // For Iterator Subsystem (UH60 P1) — only used when type is for_iterator_subsystem
    iterationLimit: z.number().int().positive().optional(),
    /** 0 = zero-based index port; 1 = one-based (Simulink default) */
    indexBase: z.union([z.literal(0), z.literal(1)]).optional(),
    resetStates: z.enum(['held', 'reset']).optional(),
    /** When true, parent sums body outputs across iterations; else last iter wins */
    accumulateOutputs: z.boolean().optional(),
    /**
     * Subsystem reference (UH60 multi-blade / shared body).
     * When true, body comes from referencedSubsystemId; sheets must be empty.
     */
    isReference: z.boolean().optional().default(false),
    /** Block id of the definition subsystem on the same model (required when isReference) */
    referencedSubsystemId: z.string().min(1).optional(),
    /** Legacy local model reference (backwards-compatible) */
    modelRef: z.object({
      modelId: z.string().optional(),
      version: z.number().int().positive().nullable().optional(),
      name: z.string().optional()
    }).optional(),
    /** Unified external reference (library component or local model reference) */
    externalRef: ExternalRefSchema.optional()
  })
  .passthrough()
  .superRefine((params, ctx) => {
    const isRef = !!params.isReference
    const isExtRef = !!params.externalRef || !!params.modelRef
    if (isRef) {
      if (!params.referencedSubsystemId) {
        ctx.addIssue({
          code: 'custom',
          message: 'Subsystem reference requires referencedSubsystemId',
          path: ['referencedSubsystemId']
        })
      }
      if (params.sheets && params.sheets.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'Subsystem reference must not embed sheets (body lives on the definition)',
          path: ['sheets']
        })
      }
    } else if (!isExtRef && (!params.sheets || params.sheets.length < 1)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Subsystem must have at least one sheet',
        path: ['sheets']
      })
    }
  })

// Block parameters schema with type validation for specific block types
const BlockParametersSchema = z.record(z.string(), z.any()).optional().superRefine((params, ctx) => {
  if (!params) return
  
  // `flipped` (optional, any block with data ports): drawn mirrored, inputs on
  // the right and outputs on the left. It has no effect on simulation or code
  // generation (layout/blockGeometry.ts).
  if ('flipped' in params && params.flipped !== undefined && typeof params.flipped !== 'boolean') {
    ctx.addIssue({
      code: 'custom',
      message: 'flipped must be a boolean',
      path: ['flipped']
    })
  }

  // Validate dataType for blocks that have it
  if ('dataType' in params && params.dataType !== undefined) {
    const result = SignalTypeSchema.safeParse(params.dataType)
    if (!result.success) {
      ctx.addIssue({
        code: 'custom',
        message: `Invalid dataType: ${params.dataType}. Must be a valid C-style type (float, double, long, bool) or 1D array.`,
        path: ['dataType']
      })
    }
  }
})

/**
 * The block types of a regular block: each type of the block type registry,
 * except the two subsystem types, which have their own schemas below. The
 * list comes from the registry, thus a new registered type is accepted
 * without a change here. `inertia_diag_pack` is not in the registry (it has
 * a code generation module only), thus the schema does not accept it.
 */
type RegularBlockType = Exclude<BlockType, 'subsystem' | 'for_iterator_subsystem'>
export const REGULAR_BLOCK_TYPES = Object.values(BlockTypes).filter(
  (t): t is RegularBlockType => t !== 'subsystem' && t !== 'for_iterator_subsystem'
) as [RegularBlockType, ...RegularBlockType[]]

// Block schema
const BlockSchema = z.discriminatedUnion('type', [
  // Regular blocks
  z.object({
    id: z.string().min(1, 'Block ID cannot be empty'),
    type: z.enum(REGULAR_BLOCK_TYPES),
    name: z.string().min(1, 'Block name cannot be empty'),
    position: PositionSchema,
    parameters: BlockParametersSchema
  }),
  // Subsystem block with special structure
  z.object({
    id: z.string().min(1, 'Block ID cannot be empty'),
    type: z.literal('subsystem'),
    name: z.string().min(1, 'Block name cannot be empty'),
    position: PositionSchema,
    parameters: SubsystemParametersSchema
  }),
  // For Iterator Subsystem (Simulink For Iterator Subsystem / UH60 P1)
  z.object({
    id: z.string().min(1, 'Block ID cannot be empty'),
    type: z.literal('for_iterator_subsystem'),
    name: z.string().min(1, 'Block name cannot be empty'),
    position: PositionSchema,
    parameters: SubsystemParametersSchema
  })
])

// Wire routing schema for custom path control
const WireRoutingSchema = z.object({
  // For simple cases: relative offset from auto-calculated midpoint (in pixels)
  // Positive = right/down, Negative = left/up depending on path orientation
  midpointOffset: z.number().optional(),

  // For complex cases: absolute waypoint coordinates for full path control
  // When present, defines all turn points between source and target
  waypoints: z.array(PositionSchema).optional(),
}).optional()

// Pure JSON-or-C99 initializer value accepted in authoring JSON and exported JSON Schemas.
// normalizeModelData() formats numbers, booleans, and 1D/2D arrays into C99 "{...}" strings.
export const C99InitializerInputSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.number()),
  z.array(z.boolean()),
  z.array(z.array(z.number())),
  z.array(z.array(z.boolean())),
])

// Wire/Connection schema (supports port indices and/or port names)
const WireSchema = z.object({
  id: z.string().min(1, 'Wire ID cannot be empty'),
  sourceBlockId: z.string().min(1, 'Source block ID cannot be empty'),
  sourcePortIndex: z.number().min(0, 'Source port index must be non-negative').optional(),
  sourcePortName: z.string().min(1, 'Source port name cannot be empty').optional(),
  targetBlockId: z.string().min(1, 'Target block ID cannot be empty'),
  targetPortIndex: z.number().min(0, 'Target port index must be non-negative').optional(),
  targetPortName: z.string().min(1, 'Target port name cannot be empty').optional(),
  // Optional custom routing - when absent, auto-routing is used
  routing: WireRoutingSchema,
}).superRefine((wire, ctx) => {
  if (wire.sourcePortIndex === undefined && !wire.sourcePortName) {
    ctx.addIssue({
      code: 'custom',
      message: 'Wire requires sourcePortIndex or sourcePortName',
      path: ['sourcePortIndex']
    })
  }
  if (wire.targetPortIndex === undefined && !wire.targetPortName) {
    ctx.addIssue({
      code: 'custom',
      message: 'Wire requires targetPortIndex or targetPortName',
      path: ['targetPortIndex']
    })
  }
})

// Signal type information schema (for propagated types)
const SignalTypeInfoSchema = z.object({
  wireId: z.string(),
  sourceBlockId: z.string(),
  sourcePortIndex: z.number(),
  targetBlockId: z.string(),
  targetPortIndex: z.number(),
  type: SignalTypeSchema,
  parsedType: z.object({
    baseType: z.enum(['float', 'double', 'long', 'bool']),
    isArray: z.boolean(),
    arraySize: z.number().optional()
  })
}).optional()

// Sheet extents schema
const ExtentsSchema = z.object({
  width: z.number().positive('Width must be positive'),
  height: z.number().positive('Height must be positive')
})

// Sheet schema definition (recursive to support subsystems)
const SheetSchemaDefinition = z.object({
  id: z.string().min(1, 'Sheet ID cannot be empty'),
  name: z.string().min(1, 'Sheet name cannot be empty'),
  blocks: z.array(BlockSchema),
  connections: z.array(WireSchema),
  extents: ExtentsSchema,
  // Optional: Store propagated type information for optimization
  signalTypes: z.record(z.string(), SignalTypeInfoSchema).optional()
})

// Integration algorithm schema
const IntegrationAlgorithmSchema = z.enum(['euler', 'rk4']).default('rk4')

// Global settings schema
const GlobalSettingsSchema = z.object({
  simulationTimeStep: z.number().positive('Simulation time step must be positive'),
  simulationDuration: z.number().positive('Simulation duration must be positive'),
  integrationAlgorithm: IntegrationAlgorithmSchema.optional().default('rk4'),
  /**
   * When true, codegen emits OBLIQ_DEBUG_MATH: safe divide/mod that abort with
   * block name, and isfinite checks on each RK4 derivative stage.
   */
  debugMath: z.boolean().optional().default(false)
})

// Metadata schema
const MetadataSchema = z.object({
  created: z.iso.datetime({ message: 'Invalid created timestamp' }),
  description: z.string().optional()
})

// Library requirement declared on a model
export const ModelLibraryRequirementSchema = z.object({
  id: z.string().min(1, 'Library ID cannot be empty'),
  repoUrl: z.string().optional(),
  description: z.string().optional()
})

// Embedded read-only snapshot of a referenced library component
export const EmbeddedComponentSnapshotSchema = z.object({
  libraryId: z.string().min(1),
  componentId: z.string().min(1),
  commit: z.string().min(1),
  tag: z.string().optional(),
  contentHash: z.string().min(1),
  dirty: z.boolean().optional(),
  syncedAt: z.string().min(1),
  minObliqVersion: z.string().optional(),
  blockType: z.enum(['subsystem', 'for_iterator_subsystem']).default('subsystem'),
  name: z.string().min(1),
  description: z.string().optional(),
  category: z.string().optional(),
  icon: z.string().optional(),
  subsystemFunction: z.enum(['controller', 'actuator', 'plant', 'sensor', 'compensator', 'other']).optional(),
  inputPortSpecs: z.array(SubsystemPortSpecSchema).default([]),
  outputPortSpecs: z.array(SubsystemPortSpecSchema).default([]),
  showEnableInput: z.boolean().optional(),
  parameters: z.array(ModelParameterSchema).optional().default([]),
  dataStores: z.array(DataStoreSchema).optional().default([]),
  iterationLimit: z.number().int().positive().optional(),
  indexBase: z.union([z.literal(0), z.literal(1)]).optional(),
  resetStates: z.enum(['held', 'reset']).optional(),
  accumulateOutputs: z.boolean().optional(),
  sheets: z.array(SheetSchema).min(1),
  dependencies: z.array(z.object({
    snapshotKey: z.string().min(1),
    libraryId: z.string().min(1),
    componentId: z.string().min(1),
    commit: z.string().min(1),
    tag: z.string().optional(),
    contentHash: z.string().min(1)
  })).optional()
})

// Main model data schema - only contains root-level sheets
export const ModelDataSchema = z.object({
  version: z.enum(['1.0', '2.0', '2.1', '2.2', '2.3']).default('2.0'), // 2.2 adds dataStores; 2.3 adds component libraries
  metadata: MetadataSchema,
  sheets: z.array(SheetSchema).min(1, 'Model must have at least one sheet'),
  globalSettings: GlobalSettingsSchema,
  parameters: z.array(ModelParameterSchema).optional().default([]), // Feature 1: Model parameters
  dataStores: z.array(DataStoreSchema).optional().default([]),
  libraries: z.array(ModelLibraryRequirementSchema).optional(),
  componentSnapshots: z.record(z.string(), EmbeddedComponentSnapshotSchema).optional()
}).superRefine((data, ctx) => {
  // Validate parameter names are unique
  if (data.parameters && data.parameters.length > 0) {
    const names = new Set<string>()
    for (let i = 0; i < data.parameters.length; i++) {
      const param = data.parameters[i]
      if (names.has(param.name)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate parameter name: "${param.name}". Parameter names must be unique.`,
          path: ['parameters', i, 'name']
        })
      }
      names.add(param.name)
    }

    // Validate parameter names don't conflict with top-level block names
    const topLevelBlockNames = new Set<string>()
    for (const sheet of data.sheets) {
      for (const block of sheet.blocks) {
        topLevelBlockNames.add(block.name)
      }
    }

    for (let i = 0; i < data.parameters.length; i++) {
      const param = data.parameters[i]
      if (topLevelBlockNames.has(param.name)) {
        ctx.addIssue({
          code: 'custom',
          message: `Parameter name "${param.name}" conflicts with a top-level block name. Parameter names must not conflict with block names.`,
          path: ['parameters', i, 'name']
        })
      }
    }
  }
})

// ---------------------------------------------------------------------------
// Authoring schemas (relaxed defaults + native JSON array initializers +
// block/port name wire references). Used for JSON Schema export and external
// model/component authoring tools (e.g. Python scripts).
// ---------------------------------------------------------------------------

const AuthoringParameterSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
  signalType: SignalTypeSchema.optional(),
  value: C99InitializerInputSchema.optional(),
  dataType: SignalTypeSchema.optional(),
  defaultValue: C99InitializerInputSchema.optional(),
})

const AuthoringDataStoreSchema = z.object({
  name: z.string().min(1).regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
  dataType: SignalTypeSchema.optional(),
  initialValue: C99InitializerInputSchema.optional(),
})

const AuthoringPortSpecSchema = z.object({
  name: z.string().min(1),
  dataType: SignalTypeSchema,
  unit: z.string().optional(),
  description: z.string().optional(),
  defaultValue: C99InitializerInputSchema.optional(),
})

const AuthoringWireSchema = z.object({
  id: z.string().min(1).optional(),
  sourceBlockId: z.string().min(1).optional(),
  sourceBlock: z.string().min(1).optional(),
  sourcePortIndex: z.number().min(0).optional(),
  sourcePortName: z.string().min(1).optional(),
  sourcePort: z.string().min(1).optional(),
  targetBlockId: z.string().min(1).optional(),
  targetBlock: z.string().min(1).optional(),
  targetPortIndex: z.number().min(0).optional(),
  targetPortName: z.string().min(1).optional(),
  targetPort: z.string().min(1).optional(),
  routing: WireRoutingSchema,
})

const AuthoringSheetSchema: z.ZodType<any> = z.lazy(() =>
  z.object({
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    blocks: z.array(
      z.object({
        id: z.string().min(1).optional(),
        type: z.enum([...REGULAR_BLOCK_TYPES, 'subsystem', 'for_iterator_subsystem']),
        name: z.string().min(1),
        position: PositionSchema.optional(),
        inputs: z.array(z.string()).optional(),
        outputs: z.array(z.string()).optional(),
        parameters: z.record(z.string(), z.any()).optional(),
      })
    ),
    connections: z.array(AuthoringWireSchema).optional().default([]),
    extents: ExtentsSchema.optional(),
  })
)

export const AuthoringModelDataSchema = z.object({
  version: z.enum(['1.0', '2.0', '2.1', '2.2', '2.3']).optional(),
  metadata: z.object({
    created: z.string().optional(),
    description: z.string().optional(),
  }).optional(),
  sheets: z.array(AuthoringSheetSchema).min(1),
  globalSettings: z.object({
    simulationTimeStep: z.number().positive().optional(),
    simulationDuration: z.number().positive().optional(),
    integrationAlgorithm: z.enum(['euler', 'rk4']).optional(),
    debugMath: z.boolean().optional(),
  }).optional(),
  parameters: z.array(AuthoringParameterSchema).optional(),
  dataStores: z.array(AuthoringDataStoreSchema).optional(),
  libraries: z.array(ModelLibraryRequirementSchema).optional(),
  componentSnapshots: z.record(z.string(), EmbeddedComponentSnapshotSchema).optional(),
})

export const AuthoringComponentDocumentSchema = z.object({
  schemaVersion: z.literal('1.0'),
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_-]*$/),
  name: z.string().min(1),
  version: z.string().min(1).optional(),
  description: z.string().optional(),
  category: z.string().optional(),
  icon: z.string().optional(),
  subsystemFunction: z.enum(['controller', 'actuator', 'plant', 'sensor', 'compensator', 'other']).optional(),
  blockType: z.enum(['subsystem', 'for_iterator_subsystem']).optional(),
  minObliqVersion: z.string().optional(),
  inputPortSpecs: z.array(AuthoringPortSpecSchema),
  outputPortSpecs: z.array(AuthoringPortSpecSchema),
  showEnableInput: z.boolean().optional(),
  parameters: z.array(AuthoringParameterSchema).optional(),
  dataStores: z.array(AuthoringDataStoreSchema).optional(),
  iterationLimit: z.number().int().positive().optional(),
  indexBase: z.union([z.literal(0), z.literal(1)]).optional(),
  resetStates: z.enum(['held', 'reset']).optional(),
  accumulateOutputs: z.boolean().optional(),
  sheets: z.array(AuthoringSheetSchema).min(1),
  tests: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    path: z.string().min(1),
  })).optional(),
})

// Complete model schema (legacy database row: metadata + embedded data)
export const ModelSchema = z.object({
  id: z.uuid({ message: 'Model ID must be a valid UUID' }),
  name: z.string().min(1, 'Model name cannot be empty'),
  data: ModelDataSchema,
  created_at: z.iso.datetime({ message: 'Invalid created_at timestamp' }),
  updated_at: z.iso.datetime({ message: 'Invalid updated_at timestamp' })
})

// Type exports
export type ModelData = z.infer<typeof ModelDataSchema>
export type ModelParameter = z.infer<typeof ModelParameterSchema>
export type DataStore = z.infer<typeof DataStoreSchema>
export type SubsystemPortSpec = z.infer<typeof SubsystemPortSpecSchema>
export type ExternalRef = z.infer<typeof ExternalRefSchema>
export type ModelLibraryRequirement = z.infer<typeof ModelLibraryRequirementSchema>
export type EmbeddedComponentSnapshot = z.infer<typeof EmbeddedComponentSnapshotSchema>
export type Block = z.infer<typeof BlockSchema>
export type Wire = z.infer<typeof WireSchema>
export type WireRouting = z.infer<typeof WireRoutingSchema>
export type Sheet = z.infer<typeof SheetSchemaDefinition>
export type Position = z.infer<typeof PositionSchema>
export type Extents = z.infer<typeof ExtentsSchema>
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>
export type IntegrationAlgorithm = z.infer<typeof IntegrationAlgorithmSchema>
export type Metadata = z.infer<typeof MetadataSchema>
export type SignalType = z.infer<typeof SignalTypeSchema>
export type SignalTypeInfo = z.infer<typeof SignalTypeInfoSchema>
export type SubsystemParameters = z.infer<typeof SubsystemParametersSchema>
export type CodeGenStrategy = z.infer<typeof CodeGenStrategySchema>

// Helper type to extract subsystem blocks
export type SubsystemBlock = Extract<Block, { type: 'subsystem' }>

// Validation functions
export function validateModelData(data: unknown): ModelData {
  return ModelDataSchema.parse(data)
}

export function validateModel(model: unknown): z.infer<typeof ModelSchema> {
  return ModelSchema.parse(model)
}

export function isValidModelData(data: unknown): data is ModelData {
  return ModelDataSchema.safeParse(data).success
}

export function isValidModel(model: unknown): model is z.infer<typeof ModelSchema> {
  return ModelSchema.safeParse(model).success
}

// Validation with detailed error reporting
export function validateModelDataWithErrors(data: unknown) {
  const result = ModelDataSchema.safeParse(data)
  if (result.success) {
    return { valid: true, data: result.data, errors: [] }
  }
  
  return { 
    valid: false, 
    data: null, 
    errors: result.error.issues.map(err => ({
      path: err.path.join('.'),
      message: err.message,
      code: err.code
    }))
  }
}

// Validation helper for signal types
export function validateSignalType(type: unknown): SignalType {
  return SignalTypeSchema.parse(type)
}

export function isValidSignalType(type: unknown): type is SignalType {
  return SignalTypeSchema.safeParse(type).success
}

// Helper to extract type information from a model
export function extractTypeInformation(modelData: ModelData): Map<string, string> {
  const typeInfo = new Map<string, string>()
  
  function extractFromSheets(sheets: Sheet[]) {
    for (const sheet of sheets) {
      for (const block of sheet.blocks) {
        // Extract explicit types from source blocks
        if ((block.type === 'source' || block.type === 'input_port') && 
            block.parameters?.dataType) {
          typeInfo.set(`${block.id}:0`, block.parameters.dataType)
        }
        
        // Recursively extract from subsystem sheets
        if ((block.type === 'subsystem' || block.type === 'for_iterator_subsystem') && block.parameters.sheets) {
          extractFromSheets(block.parameters.sheets)
        }
      }
      
      // Include stored signal types if available
      if (sheet.signalTypes) {
        for (const [key, info] of Object.entries(sheet.signalTypes)) {
          if (info?.type) {
            typeInfo.set(key, info.type)
          }
        }
      }
    }
  }
  
  extractFromSheets(modelData.sheets)
  return typeInfo
}

// Helper to find all sheets in a model (including nested ones)
export function getAllSheets(modelData: ModelData): Sheet[] {
  const allSheets: Sheet[] = []
  
  function collectSheets(sheets: Sheet[]) {
    for (const sheet of sheets) {
      allSheets.push(sheet)
      
      // Collect sheets from subsystems
      for (const block of sheet.blocks) {
        if ((block.type === 'subsystem' || block.type === 'for_iterator_subsystem') && block.parameters.sheets) {
          collectSheets(block.parameters.sheets)
        }
      }
    }
  }
  
  collectSheets(modelData.sheets)
  return allSheets
}

// Helper to find a sheet by ID anywhere in the model hierarchy
export function findSheetById(modelData: ModelData, sheetId: string): Sheet | null {
  function searchSheets(sheets: Sheet[]): Sheet | null {
    for (const sheet of sheets) {
      if (sheet.id === sheetId) {
        return sheet
      }
      
      // Search in subsystem sheets
      for (const block of sheet.blocks) {
        if ((block.type === 'subsystem' || block.type === 'for_iterator_subsystem') && block.parameters.sheets) {
          const found = searchSheets(block.parameters.sheets)
          if (found) return found
        }
      }
    }
    return null
  }
  
  return searchSheets(modelData.sheets)
}
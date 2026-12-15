// lib/blocks/BlockModule.ts

import { BlockData } from '@/components/BlockNode'
import { BlockState, SimulationState } from '@/lib/simulationTypes'
import { parseType, normalizeType, isValidType } from '@/lib/typeValidator'

/**
 * Context passed to code generation methods containing model-level information
 */
export interface CodeGenContext {
  /** Names of model/subsystem parameters that can be used in expressions (validated as identifiers) */
  parameterNames?: string[]
  /** Optional C type strings by parameter name (for validating array/scalar params) */
  parameterTypes?: Record<string, string>
  /**
   * When true, emit runtime-safe divide/mod helpers that abort with the block
   * name on ~0 denominators or non-finite operands (OBLIQ_DEBUG_MATH).
   */
  debugMath?: boolean
  /**
   * C expression that is non-zero when this block's enable scope is active
   * (e.g. `model->enable_states.S_IVB_Stage_enabled`). Used by integrators
   * with showInitPort to defer x(0) load until first enabled eval (RTW
   * IcNeedsLoading). Omit or `'1'` when the block is always enabled.
   */
  enableExpr?: string
  /**
   * True when the code is for the body of a For Iterator Subsystem: the
   * module struct then has the member `iteration_index`. The Iteration Index
   * block gives a C #error when this is not true.
   */
  forIteratorBody?: boolean
}

/**
 * Interface for block-specific code generation and simulation modules.
 * Each block type implements this interface to provide its specific
 * behavior for code generation, simulation execution, and port management.
 */
export interface IBlockModule {
  /**
   * Generate the C code computation for this block.
   * @param block - The block data containing parameters and configuration
   * @param inputs - Array of C expressions for input values (e.g., "model->signals.Input1")
   * @param inputTypes - Optional array of C type strings for inputs (e.g., "double", "double[3]")
   * @param context - Optional context containing model-level info like parameter names
   * @returns C code that computes the block's output(s)
   */
  generateComputation(block: BlockData, inputs: string[], inputTypes?: string[], context?: CodeGenContext): string

  /**
   * Optional second-phase state update after all algebraic outputs are current.
   * Unit delay / Memory must publish y=state early (non-direct-feedthrough) but
   * assign state=u only after producers (e.g. Sum) have run — otherwise discrete
   * feedback sees z⁻² and IIR filters (e.g. reciprocal-acceleration) go unstable.
   */
  generateDeferredStateUpdate?(
    block: BlockData,
    inputs: string[],
    inputTypes?: string[],
    context?: CodeGenContext
  ): string

  /**
   * Determine the output type(s) of this block based on input types.
   * @param block - The block data containing parameters
   * @param inputTypes - Array of C type strings for inputs (e.g., "double", "double[3]", "double[2][3]")
   * @returns C type string for the output (e.g., "double", "double[3]", "bool")
   */
  getOutputType(block: BlockData, inputTypes: string[]): string

  /**
   * Generate C struct member declaration for this block's output signal.
   * @param block - The block data
   * @param outputType - The C type string for the output
   * @returns C struct member declaration or null if no signal storage needed
   */
  generateStructMember(block: BlockData, outputType: string): string | null

  /**
   * Check if this block requires state variables (e.g., for integration).
   * @param block - The block data
   * @returns true if the block needs state variables
   */
  requiresState(block: BlockData): boolean

  /**
   * Generate C struct member declarations for state variables.
   * @param block - The block data
   * @param outputType - The output type (may affect state dimensions for vectors/matrices)
   * @returns Array of C struct member declarations for states
   */
  generateStateStructMembers(block: BlockData, outputType: string): string[]

  /**
   * Generate initialization code for this block (optional).
   * @param block - The block data
   * @param outputType - The C type string for the output (e.g., "double", "double[3]")
   * @param initSignalExpr - Optional C expression for external initial value signal (e.g., for integrator x(0) port)
   * @returns C code for initialization or undefined if not needed
   */
  generateInitialization?(
    block: BlockData,
    outputType?: string,
    initSignalExpr?: string,
    context?: CodeGenContext
  ): string

  /**
   * Get the number of input ports for this block.
   * @param block - The block data containing parameters
   * @returns Number of input ports (may be dynamic based on parameters)
   */
  getInputPortCount(block: BlockData): number

  /**
   * Get the number of output ports for this block.
   * @param block - The block data containing parameters
   * @returns Number of output ports
   */
  getOutputPortCount(block: BlockData): number

  /**
   * Get custom labels for input ports (optional).
   * @param block - The block data containing parameters
   * @returns Array of port labels or undefined to use default numbering
   */
  getInputPortLabels?(block: BlockData): string[] | undefined

/**
   * Get custom labels for output ports (optional).
   * @param block - The block data containing parameters
   * @returns Array of port labels or undefined to use default numbering
   */
  getOutputPortLabels?(block: BlockData): string[] | undefined

/**
   * Is this a direct feedthrough block? (optional; assumed to be 'true' if the 
   * function is undefined for a given Block).
   * This indicates that the block's output can be computed directly from its inputs
   * without needing to store state or perform integration.
   * This can be called during block execution order analysis to help identify algebraic
   * loops in a model.
   * @param block - The block data containing parameters
   * @returns Array of port labels or undefined to use default numbering
   */
  isDirectFeedthrough?(block: BlockData): boolean | undefined

  /**
   * Compute state derivatives for this block (optional).
   * Used for blocks with continuous states that require integration.
   * This method should compute derivatives WITHOUT updating states.
   *
   * @param blockState - The current state of the block
   * @param inputs - Array of input values
   * @param time - Current simulation time
   * @returns Array of state derivatives, or undefined if block has no states
   */
  computeDerivatives?(
    blockState: BlockState,
    inputs: (number | number[] | boolean | boolean[] | number[][])[],
    time: number
  ): number[] | undefined

  /**
   * Does this block employ internal data collection during simulation?
   * Blocks that collect data (like Signal Logger and Signal Display) allocate
   * their own sample buffers and manage historical data storage internally.
   *
   * @param block - The block data
   * @returns true if block stores historical samples internally
   */
  employsDataCollection?(block: BlockData): boolean

  /**
   * Get the maximum number of samples this block will store.
   * Used to pre-allocate sample buffers during initialization.
   *
   * @param block - The block data containing parameters
   * @returns Maximum sample count (default: 1000)
   */
  getMaxSampleCount?(block: BlockData): number

  /**
   * Generate C struct members for sample data storage.
   * Creates declarations for sample buffer pointers, indices, and metadata.
   * Buffer must be sized for: maxSamples × signalType
   *
   * @param block - The block data
   * @param inputType - The C type of the input signal being sampled (e.g., "double", "double[3]")
   * @returns Array of C struct member declarations for sample storage
   */
  generateDataCollectionStructMembers?(block: BlockData, inputType: string): string[]

  /**
   * Generate initialization code for sample buffer allocation.
   * Called during model_init() to malloc sample arrays based on signal type.
   * Must initialize buffer pointer, sample index, and max sample count.
   *
   * @param block - The block data
   * @param inputType - The C type of the input signal (e.g., "double", "double[3]", "double[2][3]")
   * @returns C code to allocate and initialize sample buffers
   */
  generateDataCollectionInit?(block: BlockData, inputType: string): string

  /**
   * Generate code to store current sample during step().
   * Appends current input value to the sample buffer at the current index.
   * Should check bounds and increment sample index.
   *
   * @param block - The block data
   * @param inputExpression - C expression for current input value (e.g., "model->signals.Source1")
   * @param inputType - The C type of the input signal
   * @returns C code to store sample at current index
   */
  generateSampleStorage?(block: BlockData, inputExpression: string, inputType: string): string

  /**
   * Generate cleanup code to free sample buffers.
   * Called during model destruction to prevent memory leaks.
   *
   * @param block - The block data
   * @returns C code to free allocated memory
   */
  generateDataCollectionCleanup?(block: BlockData): string

  /**
   * Generate post-integration limiting code (optional).
   * Called after state integration to clamp values if limits are configured.
   * Used by integrators with saturation limits.
   *
   * @param block - The block data
   * @param outputType - The C type string for the output (e.g., "double", "double[3]")
   * @returns C code to clamp state values or empty string if no limiting
   */
  generatePostIntegrationLimiting?(block: BlockData, outputType: string): string
}

/**
 * Common utility functions for block code generators and simulations
 */
export class BlockModuleUtils {
  /**
   * Sanitize a name to be a valid C identifier
   */
  static sanitizeIdentifier(name: string): string {
    // Replace non-alphanumeric characters with underscores
    let safe = name.replace(/[^a-zA-Z0-9_]/g, '_')
    
    // Ensure it doesn't start with a number
    if (/^\d/.test(safe)) {
      safe = '_' + safe
    }
    
    // Ensure it's not empty
    if (!safe) {
      safe = 'signal'
    }
    
    return safe
  }

  /**
   * Parse a C type string to extract base type and dimensions
   * Now uses the typeValidator for consistent parsing
   */
  static parseType(typeString: string): {
    baseType: string
    isArray: boolean
    arraySize?: number
    isMatrix: boolean
    rows?: number
    cols?: number
  } {
    try {
      const parsed = parseType(typeString)
      return {
        baseType: parsed.baseType,
        isArray: parsed.isArray,
        arraySize: parsed.arraySize,
        isMatrix: parsed.isMatrix || false,
        rows: parsed.rows,
        cols: parsed.cols
      }
    } catch (error) {
      console.warn(`Failed to parse type "${typeString}":`, error)
      // Return default scalar double type
      return {
        baseType: 'double',
        isArray: false,
        isMatrix: false
      }
    }
  }

  /**
   * Generate a C struct member declaration from type info
   */
  static generateStructMember(name: string, typeString: string): string {
    const safeName = this.sanitizeIdentifier(name)
    
    // Validate and normalize the type
    let normalizedType: string
    try {
      normalizedType = normalizeType(typeString)
    } catch {
      console.warn(`Invalid type for struct member ${name}: ${typeString}`)
      normalizedType = 'double'
    }
    
    const parsed = this.parseType(normalizedType)
    
    if (parsed.isMatrix && parsed.rows && parsed.cols) {
      return `    ${parsed.baseType} ${safeName}[${parsed.rows}][${parsed.cols}];`
    } else if (parsed.isArray && parsed.arraySize) {
      return `    ${parsed.baseType} ${safeName}[${parsed.arraySize}];`
    } else {
      return `    ${parsed.baseType} ${safeName};`
    }
  }

  /**
   * Generate element-wise operation code for scalars, vectors, or matrices
   */
  static generateElementWiseOperation(
    outputName: string,
    inputs: string[],
    operation: string,
    typeInfo: ReturnType<typeof BlockModuleUtils.parseType>,
    inputTypes?: string[]
  ): string {
    let code = ''
    const access = (inp: string, typ: string | undefined, idx: string) => {
      if (typ && typ.includes('[')) {
        if (typ.includes('][')) return `${inp}${idx}` // [i][j] already in idx
        return `${inp}${idx}`
      }
      return `(${inp})` // broadcast scalar
    }

    if (typeInfo.isMatrix && typeInfo.rows && typeInfo.cols) {
      code += `    // Matrix element-wise ${operation}\n`
      code += `    for (int i = 0; i < ${typeInfo.rows}; i++) {\n`
      code += `        for (int j = 0; j < ${typeInfo.cols}; j++) {\n`
      code += `            ${outputName}[i][j] = `

      for (let k = 0; k < inputs.length; k++) {
        if (k > 0) code += ` ${operation} `
        const t = inputTypes?.[k]
        code += access(inputs[k], t, '[i][j]')
      }

      code += `;\n        }\n    }\n`
    } else if (typeInfo.isArray && typeInfo.arraySize) {
      code += `    // Vector element-wise ${operation}\n`
      code += `    for (int i = 0; i < ${typeInfo.arraySize}; i++) {\n`
      code += `        ${outputName}[i] = `

      for (let k = 0; k < inputs.length; k++) {
        if (k > 0) code += ` ${operation} `
        const t = inputTypes?.[k]
        code += access(inputs[k], t, '[i]')
      }

      code += `;\n    }\n`
    } else {
      code += `    ${outputName} = `

      for (let i = 0; i < inputs.length; i++) {
        if (i > 0) code += ` ${operation} `
        code += inputs[i]
      }

      code += `;\n`
    }

    return code
  }
}
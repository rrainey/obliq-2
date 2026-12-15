// lib/codegen/CodeGenerator.ts

import { Sheet } from '@/lib/simulationTypes'
import { ModelFlattener } from './ModelFlattener'
import { HeaderGenerator } from './HeaderGenerator'
import { InitFunctionGenerator } from './InitFunctionGenerator'
import { CleanupFunctionGenerator } from './CleanupFunctionGenerator'
import { AlgebraicEvaluator } from './AlgebraicEvaluator'
import { IntegrationOrchestrator } from './IntegrationOrchestrator'
import { EnableEvaluator } from './EnableEvaluator'
import { RK4Generator } from './RK4Generator'
import { CCodeBuilder } from './CCodeBuilder'
import { CodeGenerationValidator } from './CodeGenerationValidator'
import { TypePropagator } from './TypePropagator'
import { ModelParameter } from '@/lib/modelSchema'
import { DataStoreDeclaration, refineDataStoreTypes } from '@/lib/dataStoreUtils'
import { SubsystemCodeGenerator, SubsystemCodeResult } from './SubsystemCodeGenerator'
import type { SubsystemInfo } from './SubsystemInfo'
import { generateDebugMathPreamble } from './DebugMathRuntime'
import {
  collectAllAssertEntries,
  generateAssertFunctions,
  unsupportedAssertBlocks
} from './AssertResults'
import { hasModelReferences, ModelReferenceError } from '@/lib/modelReferences'

/**
 * Options for code generation
 */
export interface CodeGenerationOptions {
  /** Model name (defaults to 'model') */
  modelName?: string

  /** Whether to generate enable tracking code */
  generateEnableTracking?: boolean

  /** Whether to include debug comments */
  includeDebugComments?: boolean

  /** Whether to generate a main() function for testing */
  generateMain?: boolean

  /** Integration algorithm: 'rk4' (default) or 'euler' */
  integrationAlgorithm?: 'euler' | 'rk4'

  /**
   * When true, emit OBLIQ_DEBUG_MATH helpers: safe divide/mod that abort with
   * block name, and isfinite checks on each RK4 derivative stage.
   */
  debugMath?: boolean

  /**
   * When true, the header defines OBLIQ_ASSERTS so Assert blocks are checked
   * (obliq's simulation and test builds). Exported code leaves it undefined.
   */
  asserts?: boolean
}

/**
 * Result of code generation
 */
export interface CodeGenerationResult {
  /** Generated header file content */
  header: string

  /** Generated source file content */
  source: string

  /** Any warnings generated during code generation */
  warnings: string[]

  /**
   * Generated code files for segregated subsystems.
   * Each entry contains a separate .h and .c file for that subsystem.
   */
  subsystemFiles: SubsystemCodeResult[]

  /** Statistics about the generated code */
  stats: {
    blocksProcessed: number
    connectionsProcessed: number
    subsystemsFlattened: number
    statesGenerated: number
    enabledSubsystems: number
    segregatedSubsystems: number
  }
}

/**
 * Main code generator that coordinates all sub-generators
 */
export class CodeGenerator {
  public options: Required<CodeGenerationOptions>
  
  constructor(options: CodeGenerationOptions = {}) {
    this.options = {
      modelName: options.modelName || 'model',
      generateEnableTracking: options.generateEnableTracking ?? true,
      includeDebugComments: options.includeDebugComments ?? true,
      generateMain: options.generateMain ?? false,
      integrationAlgorithm: options.integrationAlgorithm ?? 'rk4',
      debugMath: options.debugMath ?? false,
      asserts: options.asserts ?? false
    }
  }
  
  /**
   * Generate C code from model sheets
   */
  generate(
    sheets: Sheet[],
    parameters: ModelParameter[] = [],
    dataStores: DataStoreDeclaration[] = []
  ): CodeGenerationResult {
    // Model references must be expanded first (server: loadModelForBuild)
    if (hasModelReferences(sheets)) {
      throw new ModelReferenceError(
        'This model contains model references, which must be expanded before code generation'
      )
    }

    // Step 1: Flatten the model
    const flattener = new ModelFlattener({
      preserveOriginalNames: this.options.includeDebugComments,
      generateEnableTracking: this.options.generateEnableTracking,
      namePrefix: '',
      nameSeparator: '_'
    })

    const flatteningResult = flattener.flattenModel(sheets, this.options.modelName, parameters, dataStores)
    const model = flatteningResult.model
    
    // Step 2: Validate the flattened model
    const validator = new CodeGenerationValidator()
    const validationResult = validator.validate(model)
    
    // Combine warnings from flattening and validation
    const allWarnings = [
      ...flatteningResult.warnings,
      ...validationResult.warnings.map(w => w.message)
    ]
    
    // Check for validation errors
    if (!validationResult.valid) {
      // Filter out known flattening artifacts from errors
      const realErrors = validationResult.errors.filter(e => {
        // Skip connection errors for subsystem-generated connections
        if (e.code === 'INVALID_CONNECTION' && e.details?.connectionId) {
          const connId = e.details.connectionId as string
          // These are generated by the flattening process
          if (connId.includes('_enable') || connId.includes('_wire')) {
            return false
          }
        }
        return true
      })
      
      if (realErrors.length > 0) {
        // Still generate code but include error comments
        const errorMessages = realErrors.map(e => 
          `ERROR: ${e.message} (${e.code})`
        )
        allWarnings.push(...errorMessages)
        
        console.error('Code generation validation errors:', realErrors)
      }
    }
    
    // Step 3: Propagate types through the model
    const typePropagator = new TypePropagator(model)
    const typeMap = typePropagator.propagate()

    // Refine data store types from write-block inputs
    model.dataStores = refineDataStoreTypes(
      model.dataStores || [],
      model.blocks,
      model.connections,
      typeMap
    )
    
    // Step 4: Refine segregated port types from parent wires, re-propagate so
    // consumers of Psi_deg / theta_deg etc. see per-port vector types, then emit.
    let effectiveTypeMap = typeMap
    if (model.segregatedSubsystems && model.segregatedSubsystems.length > 0) {
      this.refineSegregatedPortTypes(model, typeMap)
      effectiveTypeMap = new TypePropagator(model).propagate()
    }
    const subsystemFiles: SubsystemCodeResult[] = []
    if (model.segregatedSubsystems && model.segregatedSubsystems.length > 0) {
      // Collect all segregated subsystems recursively (nested children before parents)
      // Shared modules (definition + references): emit one .c/.h per moduleTypeName
      const emittedModules = new Set<string>()
      const emitSubsystems = (subs: SubsystemInfo[]) => {
        for (const subInfo of subs) {
          if (subInfo.flattenedModel?.segregatedSubsystems?.length) {
            emitSubsystems(subInfo.flattenedModel.segregatedSubsystems)
          }
          const modKey = subInfo.moduleTypeName || subInfo.sanitizedName
          if (emittedModules.has(modKey)) {
            continue
          }
          emittedModules.add(modKey)
          const subGenerator = new SubsystemCodeGenerator(subInfo, { asserts: this.options.asserts })
          const subResult = subGenerator.generate()
          subsystemFiles.push(subResult)

          // Collect any warnings from subsystem generation
          allWarnings.push(...subResult.warnings.map(w => `[${subInfo.subsystemName}] ${w}`))
        }
      }
      emitSubsystems(model.segregatedSubsystems)
    }

    for (const { subsystem, block } of unsupportedAssertBlocks(model)) {
      allWarnings.push(
        `Assert "${block.block.name}" is inside segregated subsystem "${subsystem}" and is not checked; ` +
        'place Assert blocks outside segregated subsystems and references'
      )
    }

    // Step 5: Generate header file
    const headerGenerator = new HeaderGenerator(model, effectiveTypeMap, { asserts: this.options.asserts })
    const header = headerGenerator.generate()

    // Step 6: Generate source file
    const source = this.generateSource(model, effectiveTypeMap)

    // Step 7: Collect statistics
    const stats = {
      blocksProcessed: model.blocks.length,
      connectionsProcessed: model.connections.length,
      subsystemsFlattened: model.metadata.subsystemCount,
      statesGenerated: this.countStates(model),
      enabledSubsystems: model.subsystemEnableInfo.filter(info => info.hasEnableInput).length,
      segregatedSubsystems: model.segregatedSubsystems?.length || 0
    }

    return {
      header,
      source,
      warnings: allWarnings,
      subsystemFiles,
      stats
    }
  }
  
  /**
   * Generate the source file
   */

  private generateSource(model: any, typeMap: Map<string, string>): string {
    const modelName = CCodeBuilder.sanitizeIdentifier(model.metadata.modelName)
    let source = ''
    
    // File header comment
    source += CCodeBuilder.generateCommentBlock([
      `${model.metadata.modelName} - Generated C code`,
      `Generated on: ${new Date().toISOString()}`,
      '',
      'This code was automatically generated from a visual model.',
      'Manual modifications may be overwritten on regeneration.'
    ])
    source += '\n'
    
    // Includes
    source += `#include "${modelName}.h"\n`
    source += '#include <string.h>\n'
    source += '#include <stdlib.h>\n'
    source += '#include <math.h>\n'
    if (this.options.debugMath) {
      source += '#include <stdio.h>\n'
    }
    source += '\n'

    // Vector/matrix model parameters (header declares extern)
    const paramStorage = new HeaderGenerator(model, typeMap).generateParameterStorage()
    if (paramStorage) {
      source += paramStorage
      source += '\n'
    }

    if (this.options.debugMath) {
      source += generateDebugMathPreamble()
      source += '\n'
    }
    
    // Enable state macro if needed
    const enableEvaluator = new EnableEvaluator(model)
    const enableMacro = enableEvaluator.generateEnableCheckMacro()
    if (enableMacro) {
      source += enableMacro
    }
    
    // Static lookup tables and constants
    source += this.generateStaticData(model)

    // Init function (pass typeMap for correct data collection buffer sizing)
    const initGenerator = new InitFunctionGenerator(model, typeMap, {
      integrationAlgorithm: this.options.integrationAlgorithm
    })
    source += initGenerator.generate()
    source += '\n'
    
    // Enable evaluation function (if needed)
    const enableEvalCode = enableEvaluator.generate()
    if (enableEvalCode) {
      source += enableEvalCode
      source += '\n'
    }
    
    // Algebraic evaluation function
    const algebraicEvaluator = new AlgebraicEvaluator(model, typeMap, {
      debugMath: this.options.debugMath
    })
    source += algebraicEvaluator.generate()
    source += '\n'
    // UH60 P3: Memory major-step hold (post-RK4 latch)
    source += algebraicEvaluator.generatePostIntegrationMemoryUpdates()
    source += '\n'

    // Derivatives function (if needed)
    const rk4Generator = new RK4Generator(model, typeMap)
    const derivativesCode = rk4Generator.generate()
    if (derivativesCode) {
      source += derivativesCode
      source += '\n'
    }
    
    // Step function with integrated RK4 (generated by IntegrationOrchestrator)
    const integrationOrchestrator = new IntegrationOrchestrator(model, typeMap, {
      integrationMethod: this.options.integrationAlgorithm,
      includeComments: this.options.includeDebugComments,
      debugMath: this.options.debugMath
    })
    const debugHelpers = integrationOrchestrator.generateHelpers()
    if (debugHelpers) {
      source += debugHelpers
      source += '\n'
    }
    source += integrationOrchestrator.generate()

    // Cleanup function (if needed)
    const cleanupGenerator = new CleanupFunctionGenerator(model)
    const cleanupCode = cleanupGenerator.generate()
    if (cleanupCode) {
      source += '\n'
      source += cleanupCode
    }

    // Assert results table (inside #ifdef OBLIQ_ASSERTS)
    source += '\n'
    source += generateAssertFunctions(modelName, collectAllAssertEntries(model))

    // Optional main function
    if (this.options.generateMain) {
      source += '\n'
      source += this.generateMainFunction(model)
    }

    return source
  }
  
  /**
   * Generate static data (lookup tables, etc.)
   */
  private generateStaticData(model: any): string {
    let code = ''
    let hasStaticData = false
    
    // Generate lookup tables for 1D and 2D lookup blocks (inline arrays only).
    // UH60 P2: parameter-backed lookups use model PARAM_* arrays from the header.
    for (const block of model.blocks) {
      const p = block.block.parameters || {}
      if (block.block.type === 'lookup_1d') {
        if (p.inputValuesParam || p.outputValuesParam) continue
        if (!hasStaticData) {
          code += CCodeBuilder.generateCommentBlock(['Static lookup tables'])
          hasStaticData = true
        }
        code += this.generate1DLookupTable(block)
      } else if (block.block.type === 'lookup_2d') {
        if (p.input1ValuesParam || p.input2ValuesParam || p.outputTableParam) continue
        if (!hasStaticData) {
          code += CCodeBuilder.generateCommentBlock(['Static lookup tables'])
          hasStaticData = true
        }
        code += this.generate2DLookupTable(block)
      }
    }
    
    if (hasStaticData) {
      code += '\n'
    }
    
    return code
  }
  
  /**
   * Generate 1D lookup table
   */
  private generate1DLookupTable(block: any): string {
    // Use flattened name for lookup table variables to handle subsystem blocks correctly
    const safeName = CCodeBuilder.sanitizeIdentifier(block.flattenedName)
    const params = block.block.parameters || {}
    const inputValues = params.inputValues || [0, 1]
    const outputValues = params.outputValues || [0, 1]
    
    let code = `/* Lookup table for ${block.flattenedName} */\n`
    code += `static const double ${safeName}_inputs[] = ${CCodeBuilder.generateArrayInitializer(inputValues)};\n`
    code += `static const double ${safeName}_outputs[] = ${CCodeBuilder.generateArrayInitializer(outputValues)};\n`
    code += `static const int ${safeName}_size = ${inputValues.length};\n\n`
    
    return code
  }
  
  /**
   * Generate 2D lookup table
   */
  private generate2DLookupTable(block: any): string {
    // Use flattened name for lookup table variables to handle subsystem blocks correctly
    const safeName = CCodeBuilder.sanitizeIdentifier(block.flattenedName)
    const params = block.block.parameters || {}
    const input1Values = params.input1Values || [0, 1]
    const input2Values = params.input2Values || [0, 1]
    const outputTable = params.outputTable || [[0, 0], [0, 0]]
    
    let code = `/* 2D Lookup table for ${block.flattenedName} */\n`
    code += `static const double ${safeName}_input1[] = ${CCodeBuilder.generateArrayInitializer(input1Values)};\n`
    code += `static const double ${safeName}_input2[] = ${CCodeBuilder.generateArrayInitializer(input2Values)};\n`
    code += `static const int ${safeName}_size1 = ${input1Values.length};\n`
    code += `static const int ${safeName}_size2 = ${input2Values.length};\n`
    
    // Generate 2D table
    code += `static const double ${safeName}_table[${input1Values.length}][${input2Values.length}] = {\n`
    for (let i = 0; i < outputTable.length; i++) {
      code += '    ' + CCodeBuilder.generateArrayInitializer(outputTable[i], false)
      if (i < outputTable.length - 1) code += ','
      code += '\n'
    }
    code += '};\n\n'
    
    return code
  }
  
  /**
   * Generate optional main function for testing
   */
  private generateMainFunction(model: any): string {
    const modelName = CCodeBuilder.sanitizeIdentifier(model.metadata.modelName)
    
    let code = CCodeBuilder.generateCommentBlock([
      'Example main function for testing',
      'This demonstrates basic usage of the generated model'
    ])
    
    code += '#ifdef TEST_MAIN\n\n'
    code += '#include <stdio.h>\n\n'
    
    code += 'int main(void) {\n'
    code += `    ${modelName}_t model;\n`
    code += '    double dt = 0.01; /* 10ms time step */\n'
    code += '    int num_steps = 1000;\n\n'
    
    code += '    /* Initialize model */\n'
    code += `    ${modelName}_init(&model, dt);\n\n`
    
    code += '    /* Set some example inputs */\n'
    const inputPorts = model.blocks.filter((b: any) => b.block.type === 'input_port')
    if (inputPorts.length > 0) {
      code += '    /* TODO: Set actual input values */\n'
      for (const port of inputPorts) {
        const portName = port.block.parameters?.portName || port.block.name
        code += `    model.inputs.${CCodeBuilder.sanitizeIdentifier(portName)} = 0.0;\n`
      }
      code += '\n'
    }
    
    code += '    /* Run simulation */\n'
    code += '    printf("Running simulation...\\n");\n'
    code += '    for (int i = 0; i < num_steps; i++) {\n'
    code += `        ${modelName}_step(&model);\n`
    code += '        \n'
    code += '        /* Print outputs every 100 steps */\n'
    code += '        if (i % 100 == 0) {\n'
    code += '            printf("Time: %.2f", model.time);\n'
    
    const outputPorts = model.blocks.filter((b: any) => b.block.type === 'output_port')
    for (const port of outputPorts) {
      const portName = port.block.parameters?.portName || port.block.name
      const safeName = CCodeBuilder.sanitizeIdentifier(portName)
      code += `            printf(", ${portName}: %.4f", model.outputs.${safeName});\n`
    }
    
    code += '            printf("\\n");\n'
    code += '        }\n'
    code += '    }\n\n'
    
    code += '    printf("Simulation complete.\\n");\n'
    code += '    return 0;\n'
    code += '}\n\n'
    code += '#endif /* TEST_MAIN */\n'
    
    return code
  }
  
  /**
   * Fill segregated input/output port dataTypes from parent-side wires + typeMap,
   * then re-propagate types inside the module so signal structs match (e.g. Sum
   * becomes double[3] when V_m_bar_mps is upgraded from a vector parent wire).
   */
  private refineSegregatedPortTypes(
    model: { connections: any[]; segregatedSubsystems?: any[] },
    typeMap: Map<string, string>
  ): void {
    for (const sub of model.segregatedSubsystems || []) {
      for (const port of sub.inputPorts || []) {
        const wire = model.connections.find(
          (c: any) =>
            c.targetBlockId === sub.subsystemId &&
            c.targetPortIndex === port.index
        )
        if (!wire) continue
        // For multi-output sources (especially segregated subsystems), resolve the
        // specific source port's type rather than port 0 from typeMap.get(blockId).
        const srcSub = (model.segregatedSubsystems || []).find(
          (s: any) => s.subsystemId === wire.sourceBlockId
        )
        const srcType = srcSub
          ? srcSub.outputPorts?.[wire.sourcePortIndex]?.dataType
          : (typeMap.get(`${wire.sourceBlockId}:${wire.sourcePortIndex}`) ||
              typeMap.get(wire.sourceBlockId))
        if (srcType && srcType !== 'double' && (!port.dataType || port.dataType === 'double')) {
          port.dataType = srcType
        }

        // Keep internal input_port blocks in sync for re-propagation
        const inBlock = sub.flattenedModel?.blocks?.find(
          (b: any) =>
            b.block.type === 'input_port' &&
            (b.block.parameters?.portName === port.name || b.block.name === port.name)
        )
        if (inBlock && port.dataType) {
          inBlock.block.parameters = {
            ...inBlock.block.parameters,
            dataType: port.dataType
          }
        }
      }

      // Re-propagate so demux/sum/product inside see upgraded input types
      if (sub.flattenedModel) {
        const innerProp = new TypePropagator(sub.flattenedModel)
        let innerMap = innerProp.propagate()
        if (sub.flattenedModel.segregatedSubsystems?.length) {
          this.refineSegregatedPortTypes(sub.flattenedModel, innerMap)
          innerMap = new TypePropagator(sub.flattenedModel).propagate()
        }
        sub.typeMap = innerMap
        for (const port of sub.outputPorts || []) {
          const portBlock = sub.flattenedModel.blocks?.find(
            (b: any) =>
              b.block.type === 'output_port' &&
              (b.block.parameters?.portName === port.name || b.block.name === port.name)
          )
          if (!portBlock) continue
          const t = innerMap.get(portBlock.originalId)
          if (t && t !== 'double') {
            port.dataType = t
          }
        }
      }
    }
  }

  /**
   * Count number of state variables in the model
   */
  private countStates(model: any): number {
    let count = 0
    
    for (const block of model.blocks) {
      if (block.block.type === 'transfer_function') {
        const denominator = block.block.parameters?.denominator || [1, 1]
        const stateOrder = Math.max(0, denominator.length - 1)
        
        if (stateOrder > 0) {
          // Check if vector/matrix
          const outputType = block.block.parameters?.dataType || 'double'
          const arrayMatch = outputType.match(/\[(\d+)\]/)
          
          if (arrayMatch) {
            count += stateOrder * parseInt(arrayMatch[1])
          } else {
            count += stateOrder
          }
        }
      }
    }
    
    return count
  }
}
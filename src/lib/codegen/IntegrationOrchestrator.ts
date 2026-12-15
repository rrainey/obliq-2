// lib/codegen/IntegrationOrchestrator.ts

import { FlattenedModel } from './ModelFlattener'
import { CCodeBuilder } from './CCodeBuilder'
import { StateIntegrator } from './StateIntegrator'
import { generateSegregatedAssertStateSync } from './AssertResults'

/**
 * Options for integration orchestrator code generation
 */
export interface IntegrationOrchestratorOptions {
  /** Whether to include debug comments */
  includeComments?: boolean
  
  /** Integration method to use (euler, rk4, etc.) */
  integrationMethod?: 'euler' | 'rk4'
  
  /** Whether to include timing instrumentation */
  includeTiming?: boolean

  /** Emit RK4 stage isfinite checks (OBLIQ_DEBUG_MATH) */
  debugMath?: boolean
}

/**
 * Generates the main step function that orchestrates algebraic evaluation and state integration.
 * This class implements the integration layer of the two-layer architecture.
 */
export class IntegrationOrchestrator {
  private model: FlattenedModel
  private modelName: string
  private options: Required<IntegrationOrchestratorOptions>
  private stateIntegrator: StateIntegrator

  constructor(
    model: FlattenedModel,
    typeMap: Map<string, string>,
    options: IntegrationOrchestratorOptions = {}
  ) {
    this.model = model
    this.modelName = CCodeBuilder.sanitizeIdentifier(model.metadata.modelName)
    this.options = {
      includeComments: options.includeComments ?? true,
      integrationMethod: options.integrationMethod ?? 'rk4',
      includeTiming: options.includeTiming ?? false,
      debugMath: options.debugMath ?? false
    }
    this.stateIntegrator = new StateIntegrator(model, typeMap, {
      includeComments: this.options.includeComments,
      debugMath: this.options.debugMath
    })
  }

  /**
   * Generate optional helpers that must appear before _step (e.g. finite asserts).
   */
  generateHelpers(): string {
    if (!this.options.debugMath) return ''
    return this.stateIntegrator.generateFiniteAssertFunction()
  }
  
  /**
   * Generate the main step function
   */
  generate(): string {
    let code = ''
    
    if (this.options.includeComments) {
      code += CCodeBuilder.generateCommentBlock([
        'Main simulation step function',
        'Orchestrates algebraic evaluation and state integration',
        `Integration method: ${this.options.integrationMethod.toUpperCase()}`,
        this.options.debugMath ? 'OBLIQ_DEBUG_MATH: RK4 stage isfinite checks enabled' : ''
      ].filter(Boolean))
    }
    
    code += CCodeBuilder.generateFunctionHeader(
      'void',
      `${this.modelName}_step`,
      [`${this.modelName}_t* model`]
    )
    
    // Call algebraic evaluation function - much simpler now!
    code += '    /* Evaluate algebraic relationships */\n'
    code += `    ${this.modelName}_evaluate_algebraic(model);\n`
    code += '\n'

    // State integration
    if (this.stateIntegrator.hasStatefulBlocks()) {
      const assertSync = generateSegregatedAssertStateSync(this.model.segregatedSubsystems || [])
      if (assertSync) {
        code += assertSync
        code += '\n'
      }
      if (this.options.integrationMethod === 'euler') {
        code += this.stateIntegrator.generateEulerIntegration()
      } else if (this.options.integrationMethod === 'rk4') {
        code += this.stateIntegrator.generateRK4Integration()
      } else {
        // Other methods - placeholder
        code += '    /* Unsupported integration method */\n'
      }
      code += '\n'

      // Sync segregated subsystem states back to their internal structs
      // This is needed because RK4 integrates model->states.SubsystemName
      // but the subsystem's compute_outputs reads from model->SubsystemName.states
      code += this.generateSubsystemStateSync()
    }

    // UH60 P3: Memory major-step hold — latch after continuous integration
    code += '    /* Memory major-step hold (delayMode:memory) — post-integration latch */\n'
    code += `    ${this.modelName}_update_memory_states(model);\n`
    code += '\n'

    // Evaluate enable states at end of step (if needed)
    if (this.hasEnableSubsystems()) {
      code += '    /* Evaluate enable states for next step */\n'
      code += `    ${this.modelName}_evaluate_enable_states(model);\n`
      code += '\n'
    }

    // Update simulation time and multi-rate sample tick
    code += '    /* Update simulation time + sample tick (for MDL SampleTime hits) */\n'
    code += '    model->time += model->dt;\n'
    code += '    model->sample_tick++;\n'
    code += '\n'

    code += '}\n'

    return code
  }
  
  /**
   * Get the function name for the step function
   */
  getFunctionName(): string {
    return `${this.modelName}_step`
  }
  
  /**
   * Check if the model has stateful blocks
   */
  private hasStatefulBlocks(): boolean {
    return this.stateIntegrator.hasStatefulBlocks()
  }
  
  /**
   * Check if the model has subsystems with enable inputs
   */
  private hasEnableSubsystems(): boolean {
    return this.model.subsystemEnableInfo.some(info => info.hasEnableInput)
  }

  /**
   * Generate code to sync segregated subsystem states after integration.
   *
   * The parent model has two copies of each subsystem's states:
   * 1. model->states.SubsystemName - used for RK4 integration (part of parent's states struct)
   * 2. model->SubsystemName.states - used by subsystem's compute_outputs
   *
   * After integration updates (1), we need to copy to (2) so the subsystem
   * reads the correct integrated values on the next step.
   */
  private generateSubsystemStateSync(): string {
    if (!this.model.segregatedSubsystems || this.model.segregatedSubsystems.length === 0) {
      return ''
    }

    const statefulSubs = this.model.segregatedSubsystems.filter(sub => sub.hasState)
    if (statefulSubs.length === 0) {
      return ''
    }

    let code = '    /* Sync segregated subsystem states */\n'

    for (const sub of statefulSubs) {
      const safeName = sub.sanitizedName
      // memcpy is the most efficient way to sync the entire states struct
      code += `    memcpy(&model->${safeName}.states, &model->states.${safeName}, sizeof(model->${safeName}.states));\n`
    }

    code += '\n'
    return code
  }
}
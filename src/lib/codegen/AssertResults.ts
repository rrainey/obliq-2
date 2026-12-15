// lib/codegen/AssertResults.ts
//
// Model-level C for Assert blocks: the OBLIQ_ASSERTS switch, the result type,
// and <model>_assert_count / _assert_result / _stop_requested. All of it is
// inside #ifdef OBLIQ_ASSERTS; obliq's own simulation and test builds define
// it in the header (CodeGenerationOptions.asserts), exported code does not.
//
// Every model gets the functions (with a count of 0 when it has no Assert
// blocks), so runners can call them unconditionally.

import { FlattenedBlock, FlattenedModel } from './ModelFlattener'
import { SubsystemInfo } from './SubsystemInfo'
import { CCodeBuilder } from './CCodeBuilder'

export const ASSERT_BLOCK_TYPE = 'assert'

export interface ModelAssertEntry {
  block: FlattenedBlock
  /** Display name of the Assert block */
  name: string
  /** Unique qualified name in the model (prefixed with segregated instance path when nested) */
  qualifiedName: string
  /** Block identifier (prefixed with instance path for shared segregated instances) */
  blockId: string
  /** C expression prefix to the states struct holding this assert's counters (e.g. "model->states." or "model->Sub.states.") */
  stateExprPrefix: string
  /** Sanitized block name within its states struct */
  sanitizedBlockName: string
}

/** Assert blocks compiled directly into this model's own step function. */
export function reportedAssertBlocks(model: FlattenedModel): FlattenedBlock[] {
  return model.blocks.filter(b => b.block.type === ASSERT_BLOCK_TYPE)
}

/**
 * Collect all Assert entries reported by a model or segregated module,
 * including Asserts inside segregated and nested segregated subsystems.
 */
export function collectAllAssertEntries(model: FlattenedModel): ModelAssertEntry[] {
  const entries: ModelAssertEntry[] = []

  for (const b of reportedAssertBlocks(model)) {
    entries.push({
      block: b,
      name: b.block.name,
      qualifiedName: b.flattenedName,
      blockId: b.originalId,
      stateExprPrefix: 'model->states.',
      sanitizedBlockName: CCodeBuilder.sanitizeIdentifier(b.flattenedName),
    })
  }

  const walkSegregated = (
    subs: SubsystemInfo[],
    fieldChain: string[],
    nameChain: string[]
  ) => {
    for (const sub of subs) {
      const nextFields = [...fieldChain, sub.sanitizedName]
      const nextNames = [...nameChain, sub.subsystemName]
      const prefix = `model->${nextFields.join('.')}.states.`
      const pathPrefix = nextNames.join('/')

      for (const b of reportedAssertBlocks(sub.flattenedModel)) {
        const subBlockName = CCodeBuilder.sanitizeIdentifier(b.flattenedName || b.block.name)
        entries.push({
          block: b,
          name: b.block.name,
          qualifiedName: `${pathPrefix}/${b.flattenedName || b.block.name}`,
          blockId: `${nextFields.join('.')}:${b.originalId}`,
          stateExprPrefix: prefix,
          sanitizedBlockName: subBlockName,
        })
      }

      if (sub.flattenedModel.segregatedSubsystems?.length) {
        walkSegregated(sub.flattenedModel.segregatedSubsystems, nextFields, nextNames)
      }
    }
  }

  if (model.segregatedSubsystems?.length) {
    walkSegregated(model.segregatedSubsystems, [], [])
  }

  return entries
}

/**
 * Previously returned Assert blocks inside segregated subsystems because they were
 * not checked. Now that segregated Asserts are compiled and reported, this returns [].
 */
export function unsupportedAssertBlocks(_model: FlattenedModel): { subsystem: string; block: FlattenedBlock }[] {
  return []
}

/**
 * Generate `#ifdef OBLIQ_ASSERTS` statements that copy Assert state counters from
 * `model-><field>.states` into `model->states.<field>` before RK4/Euler state sync
 * so `memcpy(&model-><field>.states, &model->states.<field>, ...)` never clobbers
 * counters updated during `_compute_outputs`.
 */
export function generateSegregatedAssertStateSync(subs: SubsystemInfo[]): string {
  const lines: string[] = []
  const fields = [
    'checked_tick',
    'checks',
    'failures',
    'first_fail_time',
    'first_fail_value',
    'first_fail_index',
    'worst_violation',
  ]

  const walk = (list: SubsystemInfo[], instChain: string[], stateChain: string[]) => {
    for (const sub of list) {
      if (!sub.hasState) continue
      const nextInst = [...instChain, sub.sanitizedName]
      const nextState = [...stateChain, sub.sanitizedName]
      for (const b of reportedAssertBlocks(sub.flattenedModel)) {
        const sn = CCodeBuilder.sanitizeIdentifier(b.flattenedName || b.block.name)
        for (const f of fields) {
          lines.push(
            `    model->states.${nextState.join('.')}.${sn}_${f} = model->${nextInst.join('.')}.states.${sn}_${f};`
          )
        }
      }
      if (sub.flattenedModel.segregatedSubsystems?.length) {
        walk(sub.flattenedModel.segregatedSubsystems, nextInst, nextState)
      }
    }
  }

  walk(subs, [], [])
  if (lines.length === 0) return ''
  return `#ifdef OBLIQ_ASSERTS\n    /* Preserve segregated Assert counters across RK4/Euler state sync */\n${lines.join('\n')}\n#endif\n`
}

function cString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
}

/** Header text placed after the includes. */
export function generateAssertHeaderPreamble(enabled: boolean): string {
  let code = '/* Assert blocks: compiled only when OBLIQ_ASSERTS is defined */\n'
  if (enabled) {
    code += '#ifndef OBLIQ_ASSERTS\n#define OBLIQ_ASSERTS 1\n#endif\n'
  }
  code += `#ifdef OBLIQ_ASSERTS
#ifndef OBLIQ_ASSERT_RESULT_DEFINED
#define OBLIQ_ASSERT_RESULT_DEFINED
typedef enum {
    OBLIQ_ASSERT_NOT_CHECKED = 0,
    OBLIQ_ASSERT_PASSED = 1,
    OBLIQ_ASSERT_FAILED = 2
} obliq_assert_status_t;

typedef struct {
    const char* name;            /* block name */
    const char* qualified_name;  /* flattened name, unique in the model */
    const char* block_id;        /* editor block id */
    int stops_on_failure;
    obliq_assert_status_t status;
    unsigned long checks;        /* steps checked */
    unsigned long failures;      /* steps failed */
    double first_fail_time;      /* -1 when none */
    double first_fail_value;
    int first_fail_index;        /* flat element index; -1 for a scalar or when none */
    double worst_violation;      /* largest amount outside the condition */
} obliq_assert_result_t;
#endif
#endif
`
  return code
}

/** Model struct member (inside the struct). */
export function generateAssertStructMember(): string {
  return '#ifdef OBLIQ_ASSERTS\n    int stop_requested; /* set by an Assert that stops on failure */\n#endif'
}

export function generateAssertPrototypes(modelName: string): string {
  return `#ifdef OBLIQ_ASSERTS
/* Number of Assert blocks reported by ${modelName}_assert_result */
int ${modelName}_assert_count(void);
/* Result of Assert block i; returns 0, or -1 for a bad index */
int ${modelName}_assert_result(const ${modelName}_t* model, int index, obliq_assert_result_t* result);
/* Non-zero once an Assert set to stop on failure has failed */
int ${modelName}_stop_requested(const ${modelName}_t* model);
#endif
`
}

export function generateAssertFunctions(
  modelName: string,
  asserts: FlattenedBlock[] | ModelAssertEntry[]
): string {
  const entries: ModelAssertEntry[] = asserts.map(item => {
    if ('stateExprPrefix' in item) return item
    return {
      block: item,
      name: item.block.name,
      qualifiedName: item.flattenedName,
      blockId: item.originalId,
      stateExprPrefix: 'model->states.',
      sanitizedBlockName: CCodeBuilder.sanitizeIdentifier(item.flattenedName),
    }
  })

  let code = '#ifdef OBLIQ_ASSERTS\n'
  code += `int ${modelName}_assert_count(void) {\n    return ${entries.length};\n}\n\n`
  code += `int ${modelName}_assert_result(const ${modelName}_t* model, int index, obliq_assert_result_t* r) {\n`
  if (entries.length === 0) {
    code += '    (void)model; (void)index; (void)r;\n    return -1;\n}\n\n'
  } else {
    code += '    switch (index) {\n'
    entries.forEach((e, i) => {
      const st = `${e.stateExprPrefix}${e.sanitizedBlockName}`
      code += `    case ${i}:\n`
      code += `        r->name = ${cString(e.name)};\n`
      code += `        r->qualified_name = ${cString(e.qualifiedName)};\n`
      code += `        r->block_id = ${cString(e.blockId)};\n`
      code += `        r->stops_on_failure = ${e.block.block.parameters?.onFailure === 'stop' ? 1 : 0};\n`
      code += `        r->checks = ${st}_checks;\n`
      code += `        r->failures = ${st}_failures;\n`
      code += `        r->first_fail_time = ${st}_first_fail_time;\n`
      code += `        r->first_fail_value = ${st}_first_fail_value;\n`
      code += `        r->first_fail_index = ${st}_first_fail_index;\n`
      code += `        r->worst_violation = ${st}_worst_violation;\n`
      code += '        break;\n'
    })
    code += '    default:\n        return -1;\n    }\n'
    code += '    r->status = r->checks == 0UL ? OBLIQ_ASSERT_NOT_CHECKED\n'
    code += '              : r->failures > 0UL ? OBLIQ_ASSERT_FAILED : OBLIQ_ASSERT_PASSED;\n'
    code += '    return 0;\n}\n\n'
  }
  code += `int ${modelName}_stop_requested(const ${modelName}_t* model) {\n    return model->stop_requested;\n}\n`
  code += '#endif /* OBLIQ_ASSERTS */\n'
  return code
}

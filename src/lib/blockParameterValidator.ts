// lib/blockParameterValidator.ts

import { BlockType, BlockTypes, getBlockType } from './blockTypeRegistry';
import { isValidType, getTypeValidationError } from './typeValidator';
import { isValidC99Initializer, getC99InitializerError } from './c99InitializerValidator';
import { formatC99Initializer } from './modelNormalizer';
import { isSubsystemFunction, SUBSYSTEM_FUNCTIONS } from './layout/subsystemRole';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  sanitizedParameters?: Record<string, any>;
}

/**
 * Validate and sanitize block parameters based on block type
 */
export function validateBlockParameters(
  blockType: BlockType,
  parameters: Record<string, any>
): ValidationResult {
  const errors: string[] = [];
  const sanitized: Record<string, any> = {};
  
  const blockDef = getBlockType(blockType);
  if (!blockDef) {
    return { valid: false, errors: [`Unknown block type: ${blockType}`] };
  }
  
  // Start with default parameters
  const defaults = blockDef.defaultParameters;
  
  switch (blockType) {
    case BlockTypes.SOURCE: {
      // Validate signalType
      const validSignalTypes = [
        'constant',
        'step',
        'ramp',
        'sine',
        'square',
        'triangle',
        'noise',
        'chirp',
        'sample_time'
      ];
      if (parameters.signalType !== undefined) {
        if (typeof parameters.signalType !== 'string' || !validSignalTypes.includes(parameters.signalType)) {
          errors.push(`signalType must be one of: ${validSignalTypes.join(', ')}`);
        } else {
          sanitized.signalType = parameters.signalType;
        }
      } else {
        sanitized.signalType = defaults.signalType || 'constant';
      }

      // Preserve value (numeric or C-style constant expression)
      if (parameters.value !== undefined) {
        sanitized.value = parameters.value;
      } else {
        sanitized.value = defaults.value;
      }

      // Validate dataType
      if (parameters.dataType !== undefined) {
        if (!isValidType(parameters.dataType)) {
          errors.push(`Invalid dataType: ${getTypeValidationError(parameters.dataType)}`);
        } else {
          sanitized.dataType = parameters.dataType;
        }
      } else {
        sanitized.dataType = defaults.dataType;
      }

      // Validate and preserve numeric waveform parameters when provided
      const numericSourceParams = [
        'stepTime',
        'stepValue',
        'slope',
        'startValue',
        'startTime',
        'frequency',
        'amplitude',
        'phase',
        'offset',
        'f0',
        'f1',
        'duration',
        'mean',
        'weightValue'
      ];
      for (const key of numericSourceParams) {
        if (parameters[key] !== undefined) {
          const val = Number(parameters[key]);
          if (typeof parameters[key] === 'boolean' || isNaN(val)) {
            errors.push(`${key} must be a number`);
          } else {
            sanitized[key] = val;
          }
        }
      }

      // Preserve optional parameter reference settings
      if (parameters.useParameter !== undefined) {
        if (typeof parameters.useParameter !== 'boolean') {
          errors.push('useParameter must be a boolean');
        } else {
          sanitized.useParameter = parameters.useParameter;
        }
      }
      if (parameters.parameterName !== undefined) {
        if (typeof parameters.parameterName !== 'string') {
          errors.push('parameterName must be a string');
        } else {
          sanitized.parameterName = parameters.parameterName;
        }
      }
      break;
    }

    case BlockTypes.INPUT_PORT: {
      // Validate portName (accept legacy signalName alias if portName omitted)
      const rawPortName = parameters.portName !== undefined ? parameters.portName : parameters.signalName;
      if (rawPortName !== undefined) {
        if (typeof rawPortName !== 'string' || !isValidIdentifier(rawPortName)) {
          errors.push('portName must be a valid C-style identifier');
        } else {
          sanitized.portName = rawPortName;
        }
      } else {
        sanitized.portName = defaults.portName;
      }

      // Validate dataType
      if (parameters.dataType !== undefined) {
        if (!isValidType(parameters.dataType)) {
          errors.push(`Invalid dataType: ${getTypeValidationError(parameters.dataType)}`);
        } else {
          sanitized.dataType = parameters.dataType;
        }
      } else {
        sanitized.dataType = defaults.dataType;
      }

      // Preserve defaultValue if provided
      if (parameters.defaultValue !== undefined) {
        sanitized.defaultValue = parameters.defaultValue;
      } else if (defaults.defaultValue !== undefined) {
        sanitized.defaultValue = defaults.defaultValue;
      }
      break;
    }
      
    case BlockTypes.SUM:
      // Validate signs parameter (new)
      if (parameters.signs !== undefined) {
        if (typeof parameters.signs !== 'string') {
          errors.push('signs must be a string');
        } else if (!/^[+-]+$/.test(parameters.signs)) {
          errors.push('signs must contain only + and - characters');
        } else if (parameters.signs.length < 2) {
          errors.push('signs must have at least 2 characters');
        } else if (parameters.signs.length > 10) {
          errors.push('signs must have at most 10 characters');
        } else {
          sanitized.signs = parameters.signs;
          // Override numInputs based on signs length
          sanitized.numInputs = parameters.signs.length;
        }
      } else if (parameters.numInputs !== undefined) {
        // Original numInputs validation (only if signs not provided)
        const num = Number(parameters.numInputs);
        if (!Number.isInteger(num) || num < 2 || num > 10) {
          errors.push('numInputs must be an integer between 2 and 10');
        } else {
          sanitized.numInputs = num;
          // Generate default signs (all positive)
          sanitized.signs = '+'.repeat(num);
        }
      } else {
        // Use defaults
        sanitized.numInputs = defaults.numInputs;
        sanitized.signs = defaults.signs || '++';
      }
      break;

    case BlockTypes.MULTIPLY:
      // Validate numInputs
      if (parameters.numInputs !== undefined) {
        const num = Number(parameters.numInputs);
        if (!Number.isInteger(num) || num < 2 || num > 10) {
          errors.push('numInputs must be an integer between 2 and 10');
        } else {
          sanitized.numInputs = num;
        }
      } else {
        sanitized.numInputs = defaults.numInputs;
      }
      break;
      
    case BlockTypes.SCALE: {
      // Validate gain (accept legacy factor alias if gain omitted; also allow parameter-name string)
      const rawGain = parameters.gain !== undefined ? parameters.gain : parameters.factor;
      if (rawGain !== undefined) {
        if (typeof rawGain === 'string' && rawGain.trim() !== '' && isNaN(Number(rawGain))) {
          const trimmed = rawGain.trim();
          const isRecipParam = /^1\s*\/\s*[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed);
          if (isValidIdentifier(trimmed) || isRecipParam) {
            sanitized.gain = trimmed;
          } else {
            errors.push('gain must be a number or valid parameter identifier');
          }
        } else {
          const gain = Number(rawGain);
          if (typeof rawGain === 'boolean' || isNaN(gain)) {
            errors.push('gain must be a number');
          } else {
            sanitized.gain = gain;
            if (parameters.factor !== undefined) {
              const factorNum = Number(parameters.factor);
              if (typeof parameters.factor === 'boolean' || isNaN(factorNum)) {
                errors.push('factor must be a number');
              } else {
                sanitized.factor = factorNum;
              }
            }
          }
        }
      } else {
        sanitized.gain = defaults.gain;
      }

      if (parameters.useParameter !== undefined) {
        if (typeof parameters.useParameter !== 'boolean') {
          errors.push('useParameter must be a boolean');
        } else {
          sanitized.useParameter = parameters.useParameter;
        }
      }
      if (parameters.parameterName !== undefined) {
        if (typeof parameters.parameterName !== 'string') {
          errors.push('parameterName must be a string');
        } else {
          sanitized.parameterName = parameters.parameterName;
        }
      }
      break;
    }
      
    case BlockTypes.TRANSFER_FUNCTION:
      // Validate numerator array
      if (parameters.numerator !== undefined) {
        if (!Array.isArray(parameters.numerator) || parameters.numerator.length == 0) {
          errors.push('numerator must be a non-empty array of numbers');
        } else if (!parameters.numerator.every((n: any) => typeof n === 'number')) {
          errors.push('numerator must contain only numbers');
        } else {
          sanitized.numerator = parameters.numerator;
        }
      } else {
        errors.push('a numerator coefficient array must be defined');
      }
      
      // Validate denominator array
      if (parameters.denominator !== undefined) {
        if (!Array.isArray(parameters.denominator) || parameters.denominator.length == 0) {
          errors.push('denominator must be a non-empty array of numbers');
        } else if (!parameters.denominator.every((n: any) => typeof n === 'number')) {
          errors.push('denominator must contain only numbers');
        } else if (parameters.denominator[0] === 0) {
          errors.push('denominator leading coefficient cannot be zero');
        } else {
          sanitized.denominator = parameters.denominator;
        }
      } else {
        errors.push('a denominator coefficient array must be defined');
      }
      break;

    case BlockTypes.TRIG:
      if (parameters.function !== undefined) {
        if (typeof parameters.function !== 'string') {
          errors.push('function parameter must be a string');
        } else if (!['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sincos', 'atan2'].includes(parameters.function)) {
          errors.push('function must be one of: sin, cos, tan, asin, acos, atan, sincos, atan2');
        } else {
          sanitized.function = parameters.function;
        }
      } else {
        sanitized.function = defaults.function || 'sin';  
      }
      break;
      
    case BlockTypes.LOOKUP_1D: {
      // UH60 P2: model-parameter refs replace inline arrays
      const idOk = (n: any) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n);
      if (parameters.inputValuesParam !== undefined) {
        if (!idOk(parameters.inputValuesParam)) {
          errors.push('inputValuesParam must be a valid C identifier');
        } else {
          sanitized.inputValuesParam = parameters.inputValuesParam;
        }
      }
      if (parameters.outputValuesParam !== undefined) {
        if (!idOk(parameters.outputValuesParam)) {
          errors.push('outputValuesParam must be a valid C identifier');
        } else {
          sanitized.outputValuesParam = parameters.outputValuesParam;
        }
      }
      const useParams = !!(parameters.inputValuesParam || parameters.outputValuesParam);

      // Validate inputValues array (inline path)
      if (!useParams || parameters.inputValues !== undefined) {
        if (parameters.inputValues !== undefined) {
          if (!Array.isArray(parameters.inputValues) || parameters.inputValues.length < 2) {
            errors.push('inputValues must be an array with at least 2 numbers');
          } else if (!parameters.inputValues.every((n: any) => typeof n === 'number')) {
            errors.push('inputValues must contain only numbers');
          } else if (!isSorted(parameters.inputValues)) {
            errors.push('inputValues must be sorted from smallest to largest');
          } else {
            sanitized.inputValues = parameters.inputValues;
          }
        } else if (!useParams) {
          sanitized.inputValues = defaults.inputValues;
        }
      }

      // Validate outputValues array
      if (!useParams || parameters.outputValues !== undefined) {
        if (parameters.outputValues !== undefined) {
          if (!Array.isArray(parameters.outputValues)) {
            errors.push('outputValues must be an array of numbers');
          } else if (parameters.inputValues && parameters.outputValues.length !== parameters.inputValues.length) {
            errors.push('outputValues must have the same length as inputValues');
          } else if (!parameters.outputValues.every((n: any) => typeof n === 'number')) {
            errors.push('outputValues must contain only numbers');
          } else {
            sanitized.outputValues = parameters.outputValues;
          }
        } else if (!useParams) {
          sanitized.outputValues = defaults.outputValues;
        }
      }

      // Validate extrapolation
      if (parameters.extrapolation !== undefined) {
        if (parameters.extrapolation !== 'clamp' && parameters.extrapolation !== 'extrapolate') {
          errors.push('extrapolation must be "clamp" or "extrapolate"');
        } else {
          sanitized.extrapolation = parameters.extrapolation;
        }
      } else {
        sanitized.extrapolation = defaults.extrapolation;
      }
      break;
    }
      
    case BlockTypes.LOOKUP_2D: {
      const idOk2 = (n: any) => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n);
      for (const key of [
        'input1ValuesParam',
        'input2ValuesParam',
        'outputTableParam'
      ] as const) {
        if (parameters[key] !== undefined) {
          if (!idOk2(parameters[key])) {
            errors.push(`${key} must be a valid C identifier`);
          } else {
            sanitized[key] = parameters[key];
          }
        }
      }
      if (parameters.outputTableTranspose) {
        sanitized.outputTableTranspose = true;
      }
      const useParams2 = !!(
        parameters.input1ValuesParam ||
        parameters.input2ValuesParam ||
        parameters.outputTableParam
      );

      // Validate input1Values array
      if (!useParams2 || parameters.input1Values !== undefined) {
        if (parameters.input1Values !== undefined) {
          if (!Array.isArray(parameters.input1Values) || parameters.input1Values.length < 2) {
            errors.push('input1Values must be an array with at least 2 numbers');
          } else if (!parameters.input1Values.every((n: any) => typeof n === 'number')) {
            errors.push('input1Values must contain only numbers');
          } else if (!isSorted(parameters.input1Values)) {
            errors.push('input1Values must be sorted from smallest to largest');
          } else {
            sanitized.input1Values = parameters.input1Values;
          }
        } else if (!useParams2) {
          sanitized.input1Values = defaults.input1Values;
        }
      }

      // Validate input2Values array
      if (!useParams2 || parameters.input2Values !== undefined) {
        if (parameters.input2Values !== undefined) {
          if (!Array.isArray(parameters.input2Values) || parameters.input2Values.length < 2) {
            errors.push('input2Values must be an array with at least 2 numbers');
          } else if (!parameters.input2Values.every((n: any) => typeof n === 'number')) {
            errors.push('input2Values must contain only numbers');
          } else if (!isSorted(parameters.input2Values)) {
            errors.push('input2Values must be sorted from smallest to largest');
          } else {
            sanitized.input2Values = parameters.input2Values;
          }
        } else if (!useParams2) {
          sanitized.input2Values = defaults.input2Values;
        }
      }

      // Validate outputTable 2D array
      if (!useParams2 || parameters.outputTable !== undefined) {
        if (parameters.outputTable !== undefined) {
          const expectedRows = sanitized.input2Values?.length || defaults.input2Values.length;
          const expectedCols = sanitized.input1Values?.length || defaults.input1Values.length;

          if (!Array.isArray(parameters.outputTable)) {
            errors.push('outputTable must be a 2D array of numbers');
          } else if (parameters.outputTable.length !== expectedRows) {
            errors.push(`outputTable must have ${expectedRows} rows (matching input2Values length)`);
          } else {
            let validTable = true;
            for (let i = 0; i < parameters.outputTable.length; i++) {
              if (!Array.isArray(parameters.outputTable[i])) {
                errors.push(`outputTable row ${i} must be an array`);
                validTable = false;
                break;
              } else if (parameters.outputTable[i].length !== expectedCols) {
                errors.push(`outputTable row ${i} must have ${expectedCols} columns (matching input1Values length)`);
                validTable = false;
                break;
              } else if (!parameters.outputTable[i].every((n: any) => typeof n === 'number')) {
                errors.push(`outputTable row ${i} must contain only numbers`);
                validTable = false;
                break;
              }
            }
            if (validTable) {
              sanitized.outputTable = parameters.outputTable;
            }
          }
        } else if (!useParams2) {
          sanitized.outputTable = defaults.outputTable;
        }
      }

      // Validate extrapolation
      if (parameters.extrapolation !== undefined) {
        if (parameters.extrapolation !== 'clamp' && parameters.extrapolation !== 'extrapolate') {
          errors.push('extrapolation must be "clamp" or "extrapolate"');
        } else {
          sanitized.extrapolation = parameters.extrapolation;
        }
      } else {
        sanitized.extrapolation = defaults.extrapolation;
      }
      break;
    }
      
    case BlockTypes.OUTPUT_PORT: {
      // Validate portName (accept legacy signalName alias if portName omitted)
      const rawPortName = parameters.portName !== undefined ? parameters.portName : parameters.signalName;
      if (rawPortName !== undefined) {
        if (typeof rawPortName !== 'string' || !isValidIdentifier(rawPortName)) {
          errors.push('portName must be a valid C-style identifier');
        } else {
          sanitized.portName = rawPortName;
        }
      } else {
        sanitized.portName = defaults.portName;
      }
      break;
    }
      
    case BlockTypes.SIGNAL_DISPLAY:
      // Validate maxSamples
      if (parameters.maxSamples !== undefined) {
        const samples = Number(parameters.maxSamples);
        if (!Number.isInteger(samples) || samples < 1 || samples > 10000) {
          errors.push('maxSamples must be an integer between 1 and 10000');
        } else {
          sanitized.maxSamples = samples;
        }
      } else {
        sanitized.maxSamples = defaults.maxSamples;
      }
      break;
      
    case BlockTypes.SIGNAL_LOGGER:
      // No parameters to validate
      break;
      
    case BlockTypes.SHEET_LABEL_SINK:
    case BlockTypes.SHEET_LABEL_SOURCE:
      // Validate signalName
      if (parameters.signalName !== undefined) {
        if (typeof parameters.signalName !== 'string') {
          errors.push('signalName must be a string');
        } else {
          sanitized.signalName = parameters.signalName;
        }
      } else {
        sanitized.signalName = defaults.signalName;
      }
      break;

    case BlockTypes.MATRIX_MULTIPLY:
      // Matrix multiply has no configurable parameters
      // Type checking is done at connection time
      break;

    case BlockTypes.MUX:
      // Validate outputShape
      if (parameters.outputShape !== undefined) {
        if (!['vector', 'matrix'].includes(parameters.outputShape)) {
          errors.push('outputShape must be "vector" or "matrix"');
        } else {
          sanitized.outputShape = parameters.outputShape;
        }
      } else {
        sanitized.outputShape = defaults.outputShape || 'matrix';
      }

      // Validate rows
      if (parameters.rows !== undefined) {
        const rows = Number(parameters.rows);
        if (!Number.isInteger(rows) || rows < 1 || rows > 100) {
          errors.push('rows must be an integer between 1 and 100');
        } else {
          sanitized.rows = rows;
        }
      } else {
        sanitized.rows = defaults.rows;
      }

      // Validate cols
      if (parameters.cols !== undefined) {
        const cols = Number(parameters.cols);
        if (!Number.isInteger(cols) || cols < 1 || cols > 100) {
          errors.push('cols must be an integer between 1 and 100');
        } else {
          sanitized.cols = cols;
        }
      } else {
        sanitized.cols = defaults.cols;
      }

      // Validate baseType
      if (parameters.baseType !== undefined) {
        if (!['double', 'float', 'int', 'long'].includes(parameters.baseType)) {
          errors.push('baseType must be double, float, int, or long');
        } else {
          sanitized.baseType = parameters.baseType;
        }
      } else {
        sanitized.baseType = defaults.baseType;
      }

      // Generate outputType based on outputShape, rows, cols, and baseType
      if (sanitized.baseType) {
        if (sanitized.outputShape === 'vector') {
          // For vector, use cols as the size (rows should be 1)
          const size = sanitized.cols || 1;
          sanitized.outputType = `${sanitized.baseType}[${size}]`;
          // Ensure rows is 1 for vector output
          sanitized.rows = 1;
        } else if (sanitized.rows && sanitized.cols) {
          // For matrix output
          sanitized.outputType = `${sanitized.baseType}[${sanitized.rows}][${sanitized.cols}]`;
        }
      }
      break;

    case BlockTypes.DEMUX:
      // outputCount is dynamically determined based on input
      // but we can validate if it's manually set
      if (parameters.outputCount !== undefined) {
        const count = Number(parameters.outputCount);
        if (!Number.isInteger(count) || count < 1 || count > 1000) {
          errors.push('outputCount must be an integer between 1 and 1000');
        } else {
          sanitized.outputCount = count;
        }
      } else {
        sanitized.outputCount = defaults.outputCount;
      }
      break;
      
    case BlockTypes.SUBSYSTEM:
    case BlockTypes.FOR_ITERATOR_SUBSYSTEM:
      // The For Iterator Subsystem has the parameters of a subsystem, and
      // four parameters of its own (see the end of this case).
      // Validate sheets array - optional for updates, required content checked separately
      if (parameters.sheets !== undefined) {
        if (!Array.isArray(parameters.sheets)) {
          errors.push('sheets must be an array');
        } else if (parameters.sheets.length === 0) {
          errors.push('subsystem must have at least one sheet');
        } else {
          sanitized.sheets = parameters.sheets;
        }
      }
      // Note: sheets is not required for parameter updates - only for block creation

      // Validate inputPorts array
      if (parameters.inputPorts !== undefined) {
        if (!Array.isArray(parameters.inputPorts)) {
          errors.push('inputPorts must be an array of strings');
        } else if (!parameters.inputPorts.every((p: unknown) => typeof p === 'string')) {
          errors.push('inputPorts must contain only strings');
        } else {
          sanitized.inputPorts = parameters.inputPorts;
        }
      } else {
        sanitized.inputPorts = defaults.inputPorts;
      }

      // Validate outputPorts array
      if (parameters.outputPorts !== undefined) {
        if (!Array.isArray(parameters.outputPorts)) {
          errors.push('outputPorts must be an array of strings');
        } else if (!parameters.outputPorts.every((p: unknown) => typeof p === 'string')) {
          errors.push('outputPorts must contain only strings');
        } else {
          sanitized.outputPorts = parameters.outputPorts;
        }
      } else {
        sanitized.outputPorts = defaults.outputPorts;
      }

      // Validate showEnableInput (optional)
      if (parameters.showEnableInput !== undefined) {
        if (typeof parameters.showEnableInput !== 'boolean') {
          errors.push('showEnableInput must be a boolean');
        } else {
          sanitized.showEnableInput = parameters.showEnableInput;
        }
      }

      // Validate showPortNames (optional)
      if (parameters.showPortNames !== undefined) {
        if (typeof parameters.showPortNames !== 'boolean') {
          errors.push('showPortNames must be a boolean');
        } else {
          sanitized.showPortNames = parameters.showPortNames;
        }
      }

      // Validate subsystemFunction (optional): the function in a control loop,
      // for the layout only (subsystemRole.ts). null or '' clears it.
      if (parameters.subsystemFunction !== undefined) {
        if (parameters.subsystemFunction === null || parameters.subsystemFunction === '') {
          sanitized.subsystemFunction = undefined;
        } else if (!isSubsystemFunction(parameters.subsystemFunction)) {
          errors.push(`subsystemFunction must be one of: ${SUBSYSTEM_FUNCTIONS.join(', ')}`);
        } else {
          sanitized.subsystemFunction = parameters.subsystemFunction;
        }
      }

      // Validate codeGenStrategy. A For Iterator body is always a separate
      // C module (the parent calls it in a loop), thus 'flatten' is not valid.
      const validStrategies = blockType === BlockTypes.FOR_ITERATOR_SUBSYSTEM
        ? ['segregated', 'segregated_atomic']
        : ['flatten', 'segregated', 'segregated_atomic'];
      if (parameters.codeGenStrategy !== undefined) {
        if (typeof parameters.codeGenStrategy !== 'string') {
          errors.push('codeGenStrategy must be a string');
        } else if (!validStrategies.includes(parameters.codeGenStrategy)) {
          errors.push(`codeGenStrategy must be one of: ${validStrategies.join(', ')}`);
        } else {
          sanitized.codeGenStrategy = parameters.codeGenStrategy;
        }
      } else if (parameters.segregated !== undefined) {
        // Handle legacy 'segregated: true/false' parameter - convert to codeGenStrategy
        if (parameters.segregated === true) {
          sanitized.codeGenStrategy = 'segregated';
        } else {
          sanitized.codeGenStrategy = 'flatten';
        }
        // Warn about deprecated parameter (not an error, just normalize it)
      } else {
        sanitized.codeGenStrategy = defaults.codeGenStrategy || 'flatten';
      }

      // Validate subsystem parameters array
      // Supports both schemas used in the codebase:
      // - C99 initializer schema (from block-parameter handlers): { name, dataType, defaultValue }
      // - Numeric/typed schema: { name, signalType, value }
      if (parameters.parameters !== undefined) {
        if (!Array.isArray(parameters.parameters)) {
          errors.push('parameters must be an array');
        } else {
          const validatedParams: Array<Record<string, any>> = [];
          const seenNames = new Set<string>();

          for (let i = 0; i < parameters.parameters.length; i++) {
            const param = parameters.parameters[i];

            if (typeof param !== 'object' || param === null) {
              errors.push(`parameters[${i}] must be an object with name, dataType/signalType, and defaultValue/value`);
              continue;
            }

            // Validate name (C-style identifier)
            if (typeof param.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(param.name)) {
              errors.push(`parameters[${i}].name must be a valid C-style identifier`);
              continue;
            }

            if (seenNames.has(param.name)) {
              errors.push(`Duplicate parameter name: "${param.name}"`);
              continue;
            }
            seenNames.add(param.name);

            const typeStr = param.dataType !== undefined ? param.dataType : param.signalType;
            if (typeof typeStr !== 'string' || !isValidType(typeStr)) {
              errors.push(
                `parameters[${i}].${param.dataType !== undefined ? 'dataType' : 'signalType'} is invalid: ` +
                `${typeof typeStr === 'string' ? getTypeValidationError(typeStr) : 'must be a string'}`
              );
              continue;
            }

            if (param.defaultValue !== undefined) {
              const formattedDefault =
                typeof param.defaultValue === 'string'
                  ? param.defaultValue
                  : formatC99Initializer(param.defaultValue);
              if (typeof formattedDefault !== 'string' || !isValidC99Initializer(formattedDefault, typeStr)) {
                errors.push(
                  `parameters[${i}].defaultValue is invalid: ` +
                  `${typeof formattedDefault === 'string' ? getC99InitializerError(formattedDefault, typeStr) : 'must be a C99 initializer string'}`
                );
                continue;
              }
              const entry: Record<string, any> = {
                name: param.name,
                dataType: typeStr,
                defaultValue: formattedDefault
              };
              if (param.signalType !== undefined) entry.signalType = typeStr;
              if (param.value !== undefined) entry.value = param.value;
              validatedParams.push(entry);
            } else if (param.value !== undefined) {
              if (typeof param.value === 'number' && isNaN(param.value)) {
                errors.push(`parameters[${i}].value must not be NaN`);
                continue;
              }
              const entry: Record<string, any> = {
                name: param.name,
                signalType: typeStr,
                value: param.value
              };
              if (param.dataType !== undefined) entry.dataType = typeStr;
              validatedParams.push(entry);
            } else {
              errors.push(`parameters[${i}] must specify defaultValue or value`);
              continue;
            }
          }

          if (errors.length === 0 || validatedParams.length > 0) {
            sanitized.parameters = validatedParams;
          }
        }
      }

      if (blockType === BlockTypes.FOR_ITERATOR_SUBSYSTEM) {
        // iterationLimit: number of passes of the body in each time step
        if (parameters.iterationLimit !== undefined) {
          const n = Number(parameters.iterationLimit);
          if (typeof parameters.iterationLimit === 'boolean' || !Number.isInteger(n) || n < 1) {
            errors.push('iterationLimit must be an integer of 1 or more');
          } else {
            sanitized.iterationLimit = n;
          }
        } else {
          sanitized.iterationLimit = defaults.iterationLimit;
        }
        // indexBase: value of the Iteration Index on the first pass
        if (parameters.indexBase !== undefined) {
          if (parameters.indexBase !== 0 && parameters.indexBase !== 1) {
            errors.push('indexBase must be 0 or 1');
          } else {
            sanitized.indexBase = parameters.indexBase;
          }
        } else {
          sanitized.indexBase = defaults.indexBase;
        }
        // resetStates: 'held' keeps the body states from pass to pass,
        // 'reset' sets them to their initial values before each pass
        if (parameters.resetStates !== undefined) {
          if (parameters.resetStates !== 'held' && parameters.resetStates !== 'reset') {
            errors.push('resetStates must be "held" or "reset"');
          } else {
            sanitized.resetStates = parameters.resetStates;
          }
        } else {
          sanitized.resetStates = defaults.resetStates;
        }
        // accumulateOutputs: true sums the outputs of all passes
        if (parameters.accumulateOutputs !== undefined) {
          if (typeof parameters.accumulateOutputs !== 'boolean') {
            errors.push('accumulateOutputs must be a boolean');
          } else {
            sanitized.accumulateOutputs = parameters.accumulateOutputs;
          }
        } else {
          sanitized.accumulateOutputs = defaults.accumulateOutputs;
        }
      }
      break;

    case BlockTypes.ITERATION_INDEX:
      // No parameters with an effect: the parent For Iterator Subsystem sets
      // the index range. indexBase is accepted (0 or 1) and has no effect.
      if (parameters.indexBase !== undefined) {
        if (parameters.indexBase !== 0 && parameters.indexBase !== 1) {
          errors.push('indexBase must be 0 or 1 (it has no effect: the parent For Iterator Subsystem sets the index base)');
        } else {
          sanitized.indexBase = parameters.indexBase;
        }
      }
      break;

    case BlockTypes.DERIVATIVE: {
      // initialCondition: the value of u_prev before the first step
      const ic = parameters.initialCondition ?? parameters.initialValue;
      if (ic !== undefined) {
        const v = Number(ic);
        if (typeof ic === 'boolean' || ic === null || ic === '' || !Number.isFinite(v)) {
          errors.push('initialCondition must be a finite number');
        } else {
          sanitized.initialCondition = v;
        }
      } else {
        sanitized.initialCondition = defaults.initialCondition ?? 0;
      }
      break;
    }

    case BlockTypes.VARIABLE_TRANSPORT_DELAY: {
      const num = (key: string): number | undefined => {
        const raw = parameters[key];
        if (raw === undefined) return defaults[key];
        const v = Number(raw);
        if (typeof raw === 'boolean' || raw === null || raw === '' || !Number.isFinite(v)) {
          errors.push(`${key} must be a finite number`);
          return undefined;
        }
        return v;
      };
      const maximumDelay = num('maximumDelay');
      if (maximumDelay !== undefined) {
        if (maximumDelay <= 0) errors.push('maximumDelay must be greater than 0 (seconds)');
        else sanitized.maximumDelay = maximumDelay;
      }
      const maximumPoints = num('maximumPoints');
      if (maximumPoints !== undefined) {
        if (!Number.isInteger(maximumPoints) || maximumPoints < 2 || maximumPoints > 1000000) {
          errors.push('maximumPoints must be an integer from 2 to 1000000');
        } else {
          sanitized.maximumPoints = maximumPoints;
        }
      }
      const initialInput = num('initialInput');
      if (initialInput !== undefined) sanitized.initialInput = initialInput;
      break;
    }

    case BlockTypes.CONDITION:
      // Validate condition parameter
      if (parameters.condition !== undefined) {
        if (typeof parameters.condition !== 'string') {
          errors.push('condition must be a string');
        } else {
          // Validate condition format
          // Longer operators MUST come first — otherwise `>=` matches as `>` + `= value`
          const operatorMatch = parameters.condition.match(/^\s*(>=|<=|==|!=|>|<)\s*(.+)$/)
          if (!operatorMatch) {
            errors.push('condition must be in format: operator value (e.g., "> 10.0")');
          } else {
            const value = operatorMatch[2].trim();
            // Numeric literal, M_PI, or model parameter / #define identifier
            const valuePattern =
              /^(?:-?\d+(\.\d+)?([eE][+-]?\d+)?[fFlL]?|M_PI|\(-M_PI\)|-?M_PI|[A-Za-z_][A-Za-z0-9_]*)$/;
            if (!valuePattern.test(value)) {
              errors.push('condition value must be a valid numeric constant');
            } else {
              sanitized.condition = parameters.condition;
            }
          }
        }
      } else {
        sanitized.condition = defaults.condition;
      }
      break;

    case BlockTypes.TRANSPOSE:
      // Transpose block has no configurable parameters
      break;

    case BlockTypes.CROSS:
    case BlockTypes.DOT:
    case BlockTypes.MAG:
      // Vector math blocks have no configurable parameters
      break;

    case BlockTypes.RELAY: {
      const onThr = parameters.onThreshold !== undefined
        ? Number(parameters.onThreshold)
        : (defaults.onThreshold ?? 0)
      const offThr = parameters.offThreshold !== undefined
        ? Number(parameters.offThreshold)
        : (defaults.offThreshold ?? 0)
      if (isNaN(onThr)) {
        errors.push('onThreshold must be a number')
      } else {
        sanitized.onThreshold = onThr
      }
      if (isNaN(offThr)) {
        errors.push('offThreshold must be a number')
      } else {
        sanitized.offThreshold = offThr
      }
      if (!isNaN(onThr) && !isNaN(offThr) && onThr < offThr) {
        errors.push('onThreshold must be >= offThreshold')
      }
      if (parameters.onOutput !== undefined) {
        const v = Number(parameters.onOutput)
        if (isNaN(v)) errors.push('onOutput must be a number')
        else sanitized.onOutput = v
      } else {
        sanitized.onOutput = defaults.onOutput ?? 1
      }
      if (parameters.offOutput !== undefined) {
        const v = Number(parameters.offOutput)
        if (isNaN(v)) errors.push('offOutput must be a number')
        else sanitized.offOutput = v
      } else {
        sanitized.offOutput = defaults.offOutput ?? 0
      }
      if (parameters.initialOn !== undefined) {
        if (typeof parameters.initialOn !== 'boolean') {
          errors.push('initialOn must be a boolean')
        } else {
          sanitized.initialOn = parameters.initialOn
        }
      } else {
        sanitized.initialOn = defaults.initialOn ?? false
      }
      break
    }

    case BlockTypes.RATE_LIMITER: {
      const rising = parameters.risingSlewLimit !== undefined
        ? Number(parameters.risingSlewLimit)
        : (defaults.risingSlewLimit ?? 1)
      const falling = parameters.fallingSlewLimit !== undefined
        ? Number(parameters.fallingSlewLimit)
        : (defaults.fallingSlewLimit ?? -1)
      if (isNaN(rising) || rising <= 0) {
        errors.push('risingSlewLimit must be a number > 0')
      } else {
        sanitized.risingSlewLimit = rising
      }
      if (isNaN(falling) || falling >= 0) {
        errors.push('fallingSlewLimit must be a number < 0')
      } else {
        sanitized.fallingSlewLimit = falling
      }
      if (parameters.initialOutput !== undefined) {
        const v = Number(parameters.initialOutput)
        if (isNaN(v)) errors.push('initialOutput must be a number')
        else sanitized.initialOutput = v
      } else {
        sanitized.initialOutput = defaults.initialOutput ?? 0
      }
      break
    }

    case BlockTypes.QUANTIZER: {
      if (parameters.quantum !== undefined) {
        const q = Number(parameters.quantum)
        if (isNaN(q) || q <= 0) {
          errors.push('quantum must be a number > 0')
        } else {
          sanitized.quantum = q
        }
      } else {
        sanitized.quantum = defaults.quantum ?? 1
      }
      break
    }

    case BlockTypes.SELECTOR: {
      if (parameters.indices !== undefined) {
        if (!Array.isArray(parameters.indices) || parameters.indices.length === 0) {
          errors.push('indices must be a non-empty array of non-negative integers')
        } else {
          const idx = parameters.indices.map((n: any) => Number(n))
          if (idx.some((n: number) => isNaN(n) || n < 0 || !Number.isInteger(n))) {
            errors.push('indices must be non-negative integers')
          } else {
            sanitized.indices = idx
          }
        }
      } else {
        sanitized.indices = defaults.indices ?? [0]
      }
      break
    }

    case BlockTypes.DATA_STORE_WRITE:
    case BlockTypes.DATA_STORE_READ: {
      const storeName = parameters.storeName !== undefined
        ? String(parameters.storeName)
        : (defaults.storeName ?? 'store')
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(storeName)) {
        errors.push('storeName must be a valid C identifier')
      } else {
        sanitized.storeName = storeName
      }
      if (parameters.dataType !== undefined) {
        if (!isValidType(parameters.dataType)) {
          errors.push(`Invalid dataType: ${getTypeValidationError(parameters.dataType)}`)
        } else {
          sanitized.dataType = parameters.dataType
        }
      } else {
        sanitized.dataType = defaults.dataType ?? 'double'
      }
      if (blockType === BlockTypes.DATA_STORE_WRITE) {
        if (parameters.initialValue !== undefined) {
          sanitized.initialValue = String(parameters.initialValue)
        } else {
          sanitized.initialValue = defaults.initialValue ?? '0'
        }
      }
      break
    }

    case BlockTypes.EDGE_DETECT: {
      const edge = parameters.edge ?? defaults.edge ?? 'rising'
      if (!['rising', 'falling', 'either'].includes(edge)) {
        errors.push("edge must be 'rising', 'falling', or 'either'")
      } else {
        sanitized.edge = edge
      }
      if (parameters.threshold !== undefined) {
        const t = Number(parameters.threshold)
        if (isNaN(t)) errors.push('threshold must be a number')
        else sanitized.threshold = t
      } else {
        sanitized.threshold = defaults.threshold ?? 0.5
      }
      break
    }

    case BlockTypes.ATMOSPHERE: {
      const model = parameters.model ?? defaults.model ?? 'coesa1976'
      if (!['coesa1976', 'table'].includes(model)) {
        errors.push("model must be 'coesa1976' or 'table'")
      } else {
        sanitized.model = model
      }
      const extr = parameters.extrapolation ?? defaults.extrapolation ?? 'clamp'
      if (!['clamp', 'extrapolate'].includes(extr)) {
        errors.push("extrapolation must be 'clamp' or 'extrapolate'")
      } else {
        sanitized.extrapolation = extr
      }
      // Optional custom tables
      if (parameters.altitudeBreakpoints) sanitized.altitudeBreakpoints = parameters.altitudeBreakpoints
      if (parameters.temperatureValues) sanitized.temperatureValues = parameters.temperatureValues
      if (parameters.pressureValues) sanitized.pressureValues = parameters.pressureValues
      if (parameters.densityValues) sanitized.densityValues = parameters.densityValues
      if (parameters.speedOfSoundValues) sanitized.speedOfSoundValues = parameters.speedOfSoundValues
      break
    }

    case BlockTypes.ABS:
    case BlockTypes.UMINUS:
    case BlockTypes.DIVIDE:
    case BlockTypes.SIGN:
    case BlockTypes.SATURATION_DYNAMIC:
      // These blocks have no configurable parameters
    case BlockTypes.IF:
      // type validation performed at connection time
      break;

    case BlockTypes.EVALUATE:
      // Validate numInputs
      if (parameters.numInputs !== undefined) {
        const num = Number(parameters.numInputs);
        if (!Number.isInteger(num) || num < 1 || num > 10) {
          errors.push('numInputs must be an integer between 1 and 10');
        } else {
          sanitized.numInputs = num;
        }
      } else {
        sanitized.numInputs = defaults.numInputs;
      }

      // Validate expression
      if (parameters.expression !== undefined) {
        if (typeof parameters.expression !== 'string') {
          errors.push('expression must be a string');
        } else if (parameters.expression.trim().length === 0) {
          errors.push('expression cannot be empty');
        } else {
          sanitized.expression = parameters.expression;
        }
      } else {
        sanitized.expression = defaults.expression;
      }
      break;

    case BlockTypes.LIMIT:
      // Validate lowerLimit
      if (parameters.lowerLimit !== undefined) {
        const lower = Number(parameters.lowerLimit);
        if (isNaN(lower)) {
          errors.push('lowerLimit must be a number');
        } else {
          sanitized.lowerLimit = lower;
        }
      } else {
        sanitized.lowerLimit = defaults.lowerLimit;
      }

      // Validate upperLimit
      if (parameters.upperLimit !== undefined) {
        const upper = Number(parameters.upperLimit);
        if (isNaN(upper)) {
          errors.push('upperLimit must be a number');
        } else {
          sanitized.upperLimit = upper;
        }
      } else {
        sanitized.upperLimit = defaults.upperLimit;
      }

      // Validate that lowerLimit <= upperLimit
      if (sanitized.lowerLimit !== undefined && sanitized.upperLimit !== undefined) {
        if (sanitized.lowerLimit > sanitized.upperLimit) {
          errors.push('lowerLimit must be less than or equal to upperLimit');
        }
      }
      break;

    case BlockTypes.INTEGRATOR:
      // Validate initialValue
      if (parameters.initialValue !== undefined) {
        const init = Number(parameters.initialValue);
        if (isNaN(init)) {
          errors.push('initialValue must be a number');
        } else {
          sanitized.initialValue = init;
        }
      } else {
        sanitized.initialValue = defaults.initialValue;
      }

      // Validate showInitPort (x(0) left-side data port)
      if (parameters.showInitPort !== undefined) {
        if (typeof parameters.showInitPort !== 'boolean') {
          errors.push('showInitPort must be a boolean');
        } else {
          sanitized.showInitPort = parameters.showInitPort;
        }
      } else {
        sanitized.showInitPort = defaults.showInitPort ?? false;
      }

      // Validate showEnableInput
      if (parameters.showEnableInput !== undefined) {
        if (typeof parameters.showEnableInput !== 'boolean') {
          errors.push('showEnableInput must be a boolean');
        } else {
          sanitized.showEnableInput = parameters.showEnableInput;
        }
      } else {
        sanitized.showEnableInput = defaults.showEnableInput;
      }

      // Validate showResetInput
      if (parameters.showResetInput !== undefined) {
        if (typeof parameters.showResetInput !== 'boolean') {
          errors.push('showResetInput must be a boolean');
        } else {
          sanitized.showResetInput = parameters.showResetInput;
        }
      } else {
        sanitized.showResetInput = defaults.showResetInput;
      }

      // Validate useLimits
      if (parameters.useLimits !== undefined) {
        if (typeof parameters.useLimits !== 'boolean') {
          errors.push('useLimits must be a boolean');
        } else {
          sanitized.useLimits = parameters.useLimits;
        }
      } else {
        sanitized.useLimits = defaults.useLimits;
      }

      // Validate upperLimit
      if (parameters.upperLimit !== undefined) {
        const upper = Number(parameters.upperLimit);
        if (isNaN(upper)) {
          errors.push('upperLimit must be a number');
        } else {
          sanitized.upperLimit = upper;
        }
      } else {
        sanitized.upperLimit = defaults.upperLimit;
      }

      // Validate lowerLimit
      if (parameters.lowerLimit !== undefined) {
        const lower = Number(parameters.lowerLimit);
        if (isNaN(lower)) {
          errors.push('lowerLimit must be a number');
        } else {
          sanitized.lowerLimit = lower;
        }
      } else {
        sanitized.lowerLimit = defaults.lowerLimit;
      }

      // Validate that lowerLimit <= upperLimit when useLimits is true
      if (sanitized.useLimits && sanitized.lowerLimit !== undefined && sanitized.upperLimit !== undefined) {
        if (sanitized.lowerLimit > sanitized.upperLimit) {
          errors.push('lowerLimit must be less than or equal to upperLimit');
        }
      }
      break;

    case BlockTypes.UNIT_DELAY:
      if (parameters.initialValue !== undefined) {
        const init = Number(parameters.initialValue);
        if (isNaN(init)) {
          errors.push('initialValue must be a number');
        } else {
          sanitized.initialValue = init;
        }
      } else {
        sanitized.initialValue = defaults.initialValue ?? 0;
      }

      if (parameters.sampleInterval !== undefined) {
        const si = Number(parameters.sampleInterval);
        if (isNaN(si) || si < 0) {
          errors.push('sampleInterval must be a non-negative number');
        } else {
          sanitized.sampleInterval = si;
        }
      } else {
        sanitized.sampleInterval = defaults.sampleInterval ?? 0;
      }
      break;

    case BlockTypes.ORIENTATION_CONVERSION:
      // Validate conversionType
      const validConversionTypes = [
        'euler_to_dcm',
        'euler_to_quaternion',
        'dcm_to_euler',
        'dcm_to_quaternion',
        'quaternion_to_dcm',
        'quaternion_to_euler',
        'body_to_quaternion_rates'
      ];
      if (parameters.conversionType !== undefined) {
        if (typeof parameters.conversionType !== 'string') {
          errors.push('conversionType must be a string');
        } else if (!validConversionTypes.includes(parameters.conversionType)) {
          errors.push(`conversionType must be one of: ${validConversionTypes.join(', ')}`);
        } else {
          sanitized.conversionType = parameters.conversionType;
        }
      } else {
        sanitized.conversionType = defaults.conversionType;
      }
      break;

    case BlockTypes.COMMENT:
      // Validate text
      if (parameters.text !== undefined) {
        if (typeof parameters.text !== 'string') {
          errors.push('text must be a string');
        } else {
          sanitized.text = parameters.text;
        }
      } else {
        sanitized.text = defaults.text;
      }

      // Validate width
      if (parameters.width !== undefined) {
        const width = Number(parameters.width);
        if (isNaN(width) || width < 100 || width > 800) {
          errors.push('width must be a number between 100 and 800');
        } else {
          sanitized.width = width;
        }
      } else {
        sanitized.width = defaults.width;
      }

      // Validate autoHeight (must be validated before height)
      if (parameters.autoHeight !== undefined) {
        if (typeof parameters.autoHeight !== 'boolean') {
          errors.push('autoHeight must be a boolean');
        } else {
          sanitized.autoHeight = parameters.autoHeight;
        }
      } else {
        sanitized.autoHeight = defaults.autoHeight;
      }

      // Validate height (optional when autoHeight is true)
      if (parameters.height !== undefined) {
        const height = Number(parameters.height);
        if (isNaN(height) || height < 50 || height > 600) {
          errors.push('height must be a number between 50 and 600');
        } else {
          sanitized.height = height;
        }
      } else if (!sanitized.autoHeight) {
        // Only use default height when autoHeight is false
        sanitized.height = defaults.height;
      }

      // Validate backgroundColor
      if (parameters.backgroundColor !== undefined) {
        if (typeof parameters.backgroundColor !== 'string') {
          errors.push('backgroundColor must be a string');
        } else {
          sanitized.backgroundColor = parameters.backgroundColor;
        }
      } else {
        sanitized.backgroundColor = defaults.backgroundColor;
      }

      // Validate borderColor
      if (parameters.borderColor !== undefined) {
        if (typeof parameters.borderColor !== 'string') {
          errors.push('borderColor must be a string');
        } else {
          sanitized.borderColor = parameters.borderColor;
        }
      } else {
        sanitized.borderColor = defaults.borderColor;
      }
      break;

    default:
      errors.push(`No validation rules defined for block type: ${blockType}`);
  }
  
  // `flipped` (optional, every block type except comments): drawn mirrored,
  // inputs on the right and outputs on the left. Diagram only: no effect on
  // simulation or code generation. null clears it.
  if (parameters.flipped !== undefined) {
    if (parameters.flipped === null) {
      sanitized.flipped = undefined;
    } else if (typeof parameters.flipped !== 'boolean') {
      errors.push('flipped must be a boolean');
    } else if (blockType === BlockTypes.COMMENT) {
      errors.push('flipped is not available on comment blocks');
    } else {
      sanitized.flipped = parameters.flipped;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitizedParameters: errors.length === 0 ? sanitized : undefined
  };
}

/**
 * Validate C-style identifier
 */
function isValidIdentifier(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0) return false;
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name);
}

/**
 * Check if array values are sorted (non-decreasing order)
 */
function isSorted(arr: number[]): boolean {
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] < arr[i - 1]) {
      return false;
    }
  }
  return true;
}
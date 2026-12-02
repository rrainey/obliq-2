/**
 * Tests for cache key generation utilities
 */

import {
  generateCacheKey,
  hashModel,
  isValidCacheKey,
  parseCacheKey,
  shortCacheKey
} from '@/lib/wasm/cache/cacheKey'
import type { Sheet } from '@/lib/simulationTypes'

describe('Cache Key Generation', () => {
  const createSimpleModel = (): Sheet[] => [
    {
      id: 'main',
      name: 'Main',
      blocks: [
        {
          id: 'input1',
          name: 'Input1',
          type: 'input_port',
          position: { x: 100, y: 100 },
          parameters: { portName: 'a', initialValue: 0 }
        },
        {
          id: 'gain1',
          name: 'Gain1',
          type: 'scale',
          position: { x: 300, y: 100 },
          parameters: { gain: 2.0 }
        }
      ],
      connections: [
        {
          id: 'wire1',
          sourceBlockId: 'input1',
          sourcePortIndex: 0,
          targetBlockId: 'gain1',
          targetPortIndex: 0
        }
      ],
      extents: { width: 800, height: 600 }
    }
  ]

  describe('generateCacheKey', () => {
    it('should generate a valid cache key', () => {
      const model = createSimpleModel()
      const modelId = '550e8400-e29b-41d4-a716-446655440000'

      const cacheKey = generateCacheKey(modelId, { sheets: model })

      expect(cacheKey).toBeTruthy()
      expect(typeof cacheKey).toBe('string')
      expect(cacheKey).toContain(modelId)
      expect(cacheKey).toContain('-O2') // Default optimization level
    })

    it('should include optimization level', () => {
      const model = createSimpleModel()
      const modelId = 'test-model-id'

      const keyO0 = generateCacheKey(modelId, { sheets: model }, { optimizationLevel: 'O0' })
      const keyO3 = generateCacheKey(modelId, { sheets: model }, { optimizationLevel: 'O3' })

      expect(keyO0).toContain('-O0')
      expect(keyO3).toContain('-O3')
      expect(keyO0).not.toEqual(keyO3)
    })

    it('should include debug flag when specified', () => {
      const model = createSimpleModel()
      const modelId = 'test-model-id'

      const keyWithDebug = generateCacheKey(
        modelId,
        { sheets: model },
        { includeDebugInfo: true }
      )
      const keyWithoutDebug = generateCacheKey(
        modelId,
        { sheets: model },
        { includeDebugInfo: false }
      )

      expect(keyWithDebug).toContain('-debug')
      expect(keyWithoutDebug).not.toContain('-debug')
    })

    it('should include simd flag when specified', () => {
      const model = createSimpleModel()
      const modelId = 'test-model-id'

      const keyWithSimd = generateCacheKey(
        modelId,
        { sheets: model },
        { enableSimd: true }
      )
      const keyWithoutSimd = generateCacheKey(
        modelId,
        { sheets: model },
        { enableSimd: false }
      )

      expect(keyWithSimd).toContain('-simd')
      expect(keyWithoutSimd).not.toContain('-simd')
    })

    it('should include both simd and debug flags when specified', () => {
      const model = createSimpleModel()
      const modelId = 'test-model-id'

      const key = generateCacheKey(
        modelId,
        { sheets: model },
        { enableSimd: true, includeDebugInfo: true }
      )

      expect(key).toContain('-simd')
      expect(key).toContain('-debug')
      expect(key).toMatch(/-simd-debug$/)
    })

    it('should generate different keys for different models', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      // Modify the second model
      model2[0].blocks[1].parameters = { gain: 3.0 }

      const key1 = generateCacheKey('model1', { sheets: model1 })
      const key2 = generateCacheKey('model2', { sheets: model2 })

      expect(key1).not.toEqual(key2)
    })

    it('should generate same key for identical models regardless of position', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      // Change only position (should not affect hash)
      model2[0].blocks[0].position = { x: 200, y: 200 }

      const key1 = generateCacheKey('model-id', { sheets: model1 })
      const key2 = generateCacheKey('model-id', { sheets: model2 })

      // Extract hash parts (they should be equal)
      const hash1 = key1.split('-').slice(-2, -1)[0]
      const hash2 = key2.split('-').slice(-2, -1)[0]

      expect(hash1).toEqual(hash2)
    })
  })

  describe('hashModel', () => {
    it('should generate a 16-character hex hash', () => {
      const model = createSimpleModel()
      const hash = hashModel({ sheets: model })

      expect(hash).toHaveLength(16)
      expect(hash).toMatch(/^[a-f0-9]{16}$/)
    })

    it('should generate same hash for identical models', () => {
      const model1 = createSimpleModel()
      const model2 = JSON.parse(JSON.stringify(model1)) // Deep clone

      const hash1 = hashModel({ sheets: model1 })
      const hash2 = hashModel({ sheets: model2 })

      expect(hash1).toEqual(hash2)
    })

    it('should generate different hashes for different block types', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      model2[0].blocks[1].type = 'different_type'

      const hash1 = hashModel({ sheets: model1 })
      const hash2 = hashModel({ sheets: model2 })

      expect(hash1).not.toEqual(hash2)
    })

    it('should generate different hashes for different parameters', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      model2[0].blocks[1].parameters = { gain: 3.0 }

      const hash1 = hashModel({ sheets: model1 })
      const hash2 = hashModel({ sheets: model2 })

      expect(hash1).not.toEqual(hash2)
    })

    it('should generate different hashes for different connections', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      model2[0].connections = []

      const hash1 = hashModel({ sheets: model1 })
      const hash2 = hashModel({ sheets: model2 })

      expect(hash1).not.toEqual(hash2)
    })

    it('should ignore position changes', () => {
      const model1 = createSimpleModel()
      const model2 = createSimpleModel()
      model2[0].blocks[0].position = { x: 999, y: 999 }

      const hash1 = hashModel({ sheets: model1 })
      const hash2 = hashModel({ sheets: model2 })

      expect(hash1).toEqual(hash2)
    })

    it('should generate different hashes when top-level model parameters change', () => {
      const sheets = createSimpleModel()
      const hashNoParams = hashModel({ sheets })
      const hashEmptyParams = hashModel({ sheets, parameters: [] })
      const hashParam1 = hashModel({
        sheets,
        parameters: [{ name: 'GAIN', signalType: 'double', value: 2.0 }]
      })
      const hashParam2 = hashModel({
        sheets,
        parameters: [{ name: 'GAIN', signalType: 'double', value: 3.0 }]
      })
      const hashParamType = hashModel({
        sheets,
        parameters: [{ name: 'GAIN', signalType: 'float', value: 2.0 }]
      })

      expect(hashNoParams).toEqual(hashEmptyParams)
      expect(hashParam1).not.toEqual(hashNoParams)
      expect(hashParam1).not.toEqual(hashParam2)
      expect(hashParam1).not.toEqual(hashParamType)
    })

    it('should be insensitive to top-level parameter ordering', () => {
      const sheets = createSimpleModel()
      const hashA = hashModel({
        sheets,
        parameters: [
          { name: 'ALPHA', signalType: 'double', value: 1.0 },
          { name: 'BETA', signalType: 'double', value: 2.0 }
        ]
      })
      const hashB = hashModel({
        sheets,
        parameters: [
          { name: 'BETA', signalType: 'double', value: 2.0 },
          { name: 'ALPHA', signalType: 'double', value: 1.0 }
        ]
      })

      expect(hashA).toEqual(hashB)
    })
  })

  describe('isValidCacheKey', () => {
    it('should validate correct cache keys', () => {
      const validKeys = [
        'v28-550e8400-e29b-41d4-a716-446655440000-a1b2c3d4e5f67890-O2',
        'v28-test-model-id-0123456789abcdef-O0',
        'v28-model-id-fedcba9876543210-O3-debug',
        'v28-model-id-fedcba9876543210-O2-simd',
        'v28-model-id-fedcba9876543210-O3-simd-debug'
      ]

      validKeys.forEach(key => {
        expect(isValidCacheKey(key)).toBe(true)
      })
    })

    it('should reject invalid cache keys', () => {
      const invalidKeys = [
        '',
        'invalid',
        'model-O2', // Missing hash
        'model-tooshort-O2', // Hash too short
        'model-0123456789abcdef-O4', // Invalid optimization level
        'model-0123456789ABCDEF-O2' // Uppercase hex (should be lowercase)
      ]

      invalidKeys.forEach(key => {
        expect(isValidCacheKey(key)).toBe(false)
      })
    })
  })

  describe('parseCacheKey', () => {
    it('should parse a valid cache key', () => {
      const cacheKey = 'v28-550e8400-e29b-41d4-a716-446655440000-0123456789abcdef-O2'
      const parsed = parseCacheKey(cacheKey)

      expect(parsed).not.toBeNull()
      expect(parsed!.version).toBe('v28')
      expect(parsed!.modelId).toBe('550e8400-e29b-41d4-a716-446655440000')
      expect(parsed!.hash).toBe('0123456789abcdef')
      expect(parsed!.optimizationLevel).toBe('O2')
      expect(parsed!.enableSimd).toBe(false)
      expect(parsed!.debugInfo).toBe(false)
    })

    it('should parse cache key with debug flag', () => {
      const cacheKey = 'v28-test-model-fedcba9876543210-O3-debug'
      const parsed = parseCacheKey(cacheKey)

      expect(parsed).not.toBeNull()
      expect(parsed!.version).toBe('v28')
      expect(parsed!.modelId).toBe('test-model')
      expect(parsed!.hash).toBe('fedcba9876543210')
      expect(parsed!.optimizationLevel).toBe('O3')
      expect(parsed!.enableSimd).toBe(false)
      expect(parsed!.debugInfo).toBe(true)
    })

    it('should parse cache key with simd flag', () => {
      const cacheKey = 'v28-test-model-fedcba9876543210-O2-simd'
      const parsed = parseCacheKey(cacheKey)

      expect(parsed).not.toBeNull()
      expect(parsed!.version).toBe('v28')
      expect(parsed!.modelId).toBe('test-model')
      expect(parsed!.hash).toBe('fedcba9876543210')
      expect(parsed!.optimizationLevel).toBe('O2')
      expect(parsed!.enableSimd).toBe(true)
      expect(parsed!.debugInfo).toBe(false)
    })

    it('should parse cache key with simd and debug flags', () => {
      const cacheKey = 'v28-test-model-fedcba9876543210-O3-simd-debug'
      const parsed = parseCacheKey(cacheKey)

      expect(parsed).not.toBeNull()
      expect(parsed!.version).toBe('v28')
      expect(parsed!.modelId).toBe('test-model')
      expect(parsed!.hash).toBe('fedcba9876543210')
      expect(parsed!.optimizationLevel).toBe('O3')
      expect(parsed!.enableSimd).toBe(true)
      expect(parsed!.debugInfo).toBe(true)
    })

    it('should return null for invalid cache key', () => {
      const parsed = parseCacheKey('invalid-cache-key')
      expect(parsed).toBeNull()
    })
  })

  describe('shortCacheKey', () => {
    it('should create shortened version of cache key', () => {
      const cacheKey = 'v28-550e8400-e29b-41d4-a716-446655440000-0123456789abcdef-O2'
      const short = shortCacheKey(cacheKey)

      expect(short).toContain('01234567') // First 8 chars of hash
      expect(short).toContain('O2')
      expect(short).toContain('...')
      expect(short.length).toBeLessThan(cacheKey.length)
    })

    it('should return original key if invalid', () => {
      const invalidKey = 'invalid-key'
      const short = shortCacheKey(invalidKey)

      expect(short).toBe(invalidKey)
    })
  })
})

describe('integration algorithm in cache keys', () => {
  const structure = {
    sheets: [{ id: 'main', name: 'Main', blocks: [], connections: [], extents: { width: 1, height: 1 } }]
  } as any

  it('keeps RK4 keys unchanged and gives Euler its own key', () => {
    const rk4 = generateCacheKey('model-1', structure)
    expect(generateCacheKey('model-1', structure, { integrationAlgorithm: 'rk4' })).toBe(rk4)
    const euler = generateCacheKey('model-1', structure, { integrationAlgorithm: 'euler' })
    expect(euler).toBe(`${rk4}-euler`)
  })

  it('validates and parses the -euler suffix alongside -simd and -debug', () => {
    const key = generateCacheKey('a-b-c', structure, {
      integrationAlgorithm: 'euler',
      enableSimd: true,
      includeDebugInfo: true
    })
    expect(key).toMatch(/-O2-euler-simd-debug$/)
    expect(isValidCacheKey(key)).toBe(true)
    expect(parseCacheKey(key)).toMatchObject({
      modelId: 'a-b-c',
      optimizationLevel: 'O2',
      integrationAlgorithm: 'euler',
      enableSimd: true,
      debugInfo: true
    })
    expect(parseCacheKey(generateCacheKey('a-b-c', structure, { enableSimd: true }))).toMatchObject({
      modelId: 'a-b-c',
      integrationAlgorithm: 'rk4',
      enableSimd: true
    })
  })
})

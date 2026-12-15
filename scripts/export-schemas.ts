#!/usr/bin/env npx tsx
/**
 * Export JSON Schemas for obliq-2 model, component, and library manifest files
 * directly from the Zod v4 schemas.
 *
 * Usage:
 *   npm run obliq:schemas
 *   npm run obliq:schemas -- --out-dir schemas
 */
import * as fs from 'fs'
import * as path from 'path'
import { z } from 'zod'
import {
  AuthoringComponentDocumentSchema,
  AuthoringModelDataSchema,
} from '../src/lib/modelSchema'
import { LIBRARY_MANIFEST_FORMAT } from '../src/lib/libraries/types'

const LibraryManifestExportSchema = z.object({
  format: z.literal(LIBRARY_MANIFEST_FORMAT).optional(),
  schemaVersion: z.literal('1.0'),
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_-]*$/),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  license: z.string().optional(),
  repository: z.string().optional(),
  minObliqVersion: z.string().optional(),
  categories: z.array(z.string()).optional(),
  dependencies: z.array(
    z.object({
      id: z.string().min(1),
      repoUrl: z.string().optional(),
      defaultRef: z.string().optional(),
    })
  ).optional(),
  components: z.array(
    z.object({
      id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_-]*$/),
      path: z.string().min(1),
      category: z.string().optional(),
      tags: z.array(z.string()).optional(),
    })
  ),
})

function buildJsonSchema(schema: z.ZodTypeAny, meta: { id: string; title: string; description: string }) {
  const jsonSchema = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    unrepresentable: 'any',
  }) as Record<string, unknown>
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: meta.id,
    title: meta.title,
    description: meta.description,
    ...jsonSchema,
  }
}

function main() {
  const argv = process.argv.slice(2)
  const outIdx = argv.indexOf('--out-dir')
  const outDir = path.resolve(outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1]! : 'schemas')
  fs.mkdirSync(outDir, { recursive: true })

  const outputs: Array<{ file: string; schema: Record<string, unknown> }> = [
    {
      file: 'obliq-model.schema.json',
      schema: buildJsonSchema(AuthoringModelDataSchema, {
        id: 'https://obliq-2.local/schemas/obliq-model.schema.json',
        title: 'obliq-2 ModelData (Authoring & Canonical)',
        description:
          'JSON Schema for obliq-2 model files (v1.0–v2.3). Accepts both canonical ModelData and minimal authoring JSON (omitted boilerplate defaults, JSON array/number C99 initializers, and block/port name wire references).',
      }),
    },
    {
      file: 'obliq-component.schema.json',
      schema: buildJsonSchema(AuthoringComponentDocumentSchema, {
        id: 'https://obliq-2.local/schemas/obliq-component.schema.json',
        title: 'obliq-2 Component Document',
        description:
          'JSON Schema for reusable component files inside an obliq-2 component library (components/<id>.json).',
      }),
    },
    {
      file: 'obliq-library.schema.json',
      schema: buildJsonSchema(LibraryManifestExportSchema, {
        id: 'https://obliq-2.local/schemas/obliq-library.schema.json',
        title: 'obliq-2 Component Library Manifest',
        description:
          'JSON Schema for obliq-library.json at the root of an obliq-2 component library repository.',
      }),
    },
  ]

  for (const item of outputs) {
    const dest = path.join(outDir, item.file)
    fs.writeFileSync(dest, JSON.stringify(item.schema, null, 2) + '\n', 'utf8')
    console.log(`Wrote ${path.relative(process.cwd(), dest)}`)
  }
}

main()

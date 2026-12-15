// mcp-server/src/tools/component-libraries.ts
// MCP tools for browsing, instantiating, upgrading, swapping, and testing Component Subsystem Libraries.

import fetch from 'node-fetch';
import { ToolWithHandler } from '../types.js';
import { config } from '../config.js';

async function apiJson(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiToken) headers['Authorization'] = `Bearer ${config.apiToken}`;
  const res = await fetch(`${config.apiBaseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = { error: text };
  }
  if (!res.ok) {
    return { success: false, status: res.status, error: json.error || `HTTP ${res.status}`, details: json };
  }
  return json.success !== undefined ? json : { success: true, data: json };
}

export const listLibrariesTool: ToolWithHandler = {
  name: 'list_libraries',
  description: 'List registered obliq-2 Component Libraries and their available components.',
  inputSchema: {
    type: 'object',
    properties: {
      include_hidden: { type: 'boolean', description: 'Include libraries hidden from the editor palette' },
    },
  },
  handler: async (args: any) => {
    const q = args?.include_hidden ? '&includeHidden=true' : '';
    return apiJson(`/api/model-builder?action=listLibraries${q}`, 'GET');
  },
};

export const listLibraryComponentsTool: ToolWithHandler = {
  name: 'list_library_components',
  description: 'List all components in a specific Component Library (optionally at a Git tag or commit SHA).',
  inputSchema: {
    type: 'object',
    properties: {
      library_id: { type: 'string', description: 'Library ID (e.g. "obliq-engineering-core")' },
      ref: { type: 'string', description: 'Optional Git tag, commit SHA, or "local"' },
    },
    required: ['library_id'],
  },
  handler: async (args: any) => {
    const q = args.ref ? `?ref=${encodeURIComponent(args.ref)}` : '';
    return apiJson(`/api/libraries/${encodeURIComponent(args.library_id)}/components${q}`, 'GET');
  },
};

export const getLibraryComponentTool: ToolWithHandler = {
  name: 'get_library_component',
  description: 'Inspect a library component interface contract (ports, types, units, defaults), parameter schema, and documentation.',
  inputSchema: {
    type: 'object',
    properties: {
      library_id: { type: 'string', description: 'Library ID' },
      component_id: { type: 'string', description: 'Component ID' },
      ref: { type: 'string', description: 'Optional Git tag, commit SHA, or "local"' },
    },
    required: ['library_id', 'component_id'],
  },
  handler: async (args: any) => {
    const params = new URLSearchParams({
      action: 'getComponent',
      libraryId: args.library_id,
      componentId: args.component_id,
    });
    if (args.ref) params.set('ref', args.ref);
    return apiJson(`/api/model-builder?${params.toString()}`, 'GET');
  },
};

export const addComponentReferenceTool: ToolWithHandler = {
  name: 'add_component_reference',
  description: 'Instantiate a versioned Component Library subsystem on a sheet, embedding a deduplicated read-only snapshot in the host model.',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Host model UUID' },
      sheet_id: { type: 'string', description: 'Target sheet ID' },
      library_id: { type: 'string', description: 'Library ID' },
      component_id: { type: 'string', description: 'Component ID' },
      ref: { type: 'string', description: 'Optional Git tag, commit SHA, or "local"' },
      name: { type: 'string', description: 'Optional instance block name' },
      position: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' } },
      },
      parameters: {
        type: 'array',
        description: 'Optional per-instance parameter overrides [{ name, dataType, defaultValue }]',
        items: { type: 'object' },
      },
    },
    required: ['model_id', 'sheet_id', 'library_id', 'component_id'],
  },
  handler: async (args: any) =>
    apiJson('/api/model-builder', 'POST', {
      action: 'addComponentReference',
      modelId: args.model_id,
      sheetId: args.sheet_id,
      libraryId: args.library_id,
      componentId: args.component_id,
      ref: args.ref,
      name: args.name,
      position: args.position,
      parameters: args.parameters,
    }),
};

export const upgradeComponentReferenceTool: ToolWithHandler = {
  name: 'upgrade_component_reference',
  description: 'Upgrade a library component instance (or all instances of it in the model) to a newer Git tag or commit, remapping wires by port name.',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Host model UUID' },
      block_id: { type: 'string', description: 'Component instance block ID' },
      ref: { type: 'string', description: 'Target Git tag or commit SHA (default HEAD)' },
      upgrade_all: { type: 'boolean', description: 'Upgrade every instance of this component in the model' },
      drop_missing_wires: { type: 'boolean', description: 'Drop wires connected to ports removed in the new version' },
    },
    required: ['model_id', 'block_id'],
  },
  handler: async (args: any) =>
    apiJson('/api/model-builder', 'PUT', {
      action: 'upgradeComponentReference',
      modelId: args.model_id,
      blockId: args.block_id,
      ref: args.ref,
      upgradeAll: args.upgrade_all,
      dropMissingWires: args.drop_missing_wires,
    }),
};

export const swapComponentReferenceTool: ToolWithHandler = {
  name: 'swap_component_reference',
  description: 'Swap a library component instance to another interface-compatible component, preserving wires by port name.',
  inputSchema: {
    type: 'object',
    properties: {
      model_id: { type: 'string', description: 'Host model UUID' },
      block_id: { type: 'string', description: 'Component instance block ID' },
      library_id: { type: 'string', description: 'Replacement library ID' },
      component_id: { type: 'string', description: 'Replacement component ID' },
      ref: { type: 'string', description: 'Optional Git tag or commit SHA' },
      drop_missing_wires: { type: 'boolean', description: 'Drop wires connected to ports absent on the replacement' },
    },
    required: ['model_id', 'block_id', 'library_id', 'component_id'],
  },
  handler: async (args: any) =>
    apiJson('/api/model-builder', 'PUT', {
      action: 'swapComponentReference',
      modelId: args.model_id,
      blockId: args.block_id,
      libraryId: args.library_id,
      componentId: args.component_id,
      ref: args.ref,
      dropMissingWires: args.drop_missing_wires,
    }),
};

export const runLibraryTestsTool: ToolWithHandler = {
  name: 'run_library_tests',
  description: 'Run native Assert test benches for a Component Library or one component inside it.',
  inputSchema: {
    type: 'object',
    properties: {
      library_id: { type: 'string', description: 'Library ID' },
      component_id: { type: 'string', description: 'Optional component ID (omit to run all library tests)' },
    },
    required: ['library_id'],
  },
  handler: async (args: any) =>
    apiJson(`/api/libraries/${encodeURIComponent(args.library_id)}/test`, 'POST', {
      componentId: args.component_id,
    }),
};

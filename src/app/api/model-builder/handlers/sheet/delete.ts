// handlers/sheet/delete.ts
// Sheet delete action handlers (DELETE_SHEET, CLEAR_SHEET)

import { NextResponse } from 'next/server';
import { HandlerContext } from '@/lib/api-support/types';
import { successResponse, errorResponse, ErrorResponses } from '@/lib/api-support/responses';
import { findSheetRecursively } from '@/lib/api-support/sheet-search';
import { syncSubsystemPortsFromSheets } from '@/lib/blockFactory';
import { loadModelData, persistModelData } from '@/lib/api-support/auth';

/**
 * DELETE_SHEET - Delete a sheet from a model
 */
export async function handleDeleteSheet(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, searchParams, body } = ctx;
  const modelId = searchParams?.get('modelId') || body?.modelId;
  const sheetId = searchParams?.get('sheetId') || body?.sheetId;

  // Validate required parameters
  if (!modelId) {
    return ErrorResponses.missingParameter('modelId');
  }
  if (!sheetId) {
    return ErrorResponses.missingParameter('sheetId');
  }

  // Load the model and its current data
  const authResult = loadModelData(storage, modelId);
  if (!authResult.authorized) {
    return authResult.errorResponse!;
  }

  const versionData = authResult.versionData!;

  // Extract current model data
  const modelData = versionData.data;
  const sheets = modelData.sheets || [];

  // Find the sheet to delete (searching both top-level and subsystem sheets)
  const sheetResult = findSheetRecursively(sheets, sheetId);

  if (!sheetResult) {
    return ErrorResponses.sheetNotFound(sheetId);
  }

  const { sheetIndex, parentArray, parentBlock } = sheetResult;

  // Prevent deletion of the last sheet in the model or subsystem
  if (parentArray.length <= 1) {
    return errorResponse(
      parentBlock
        ? 'Cannot delete the last sheet in a subsystem'
        : 'Cannot delete the last sheet in a model',
      'LAST_SHEET_ERROR',
      400
    );
  }

  // Prevent deletion of main sheet
  if (!parentBlock && (sheetId === 'main' || sheetId.endsWith('_main'))) {
    return errorResponse('Cannot delete the main sheet', 'MAIN_SHEET_ERROR', 400);
  }

  // Remove the sheet
  const deletedSheet = parentArray.splice(sheetIndex, 1)[0];

  // If deleting a nested subsystem sheet, keep parent ports in sync
  if (parentBlock) {
    syncSubsystemPortsFromSheets(parentBlock);
  }

  // Persist in place (a version snapshot is recorded only on checkpoint)
  const saved = persistModelData(ctx, modelId, modelData, versionData.hash);
  if (!saved.ok) {
    return saved.errorResponse;
  }

  // Return success response
  return successResponse({
    modelId,
    newVersion: saved.version,
    hash: saved.hash,
    deletedSheet: {
      id: deletedSheet.id,
      name: deletedSheet.name,
      blockCount: deletedSheet.blocks?.length || 0,
      connectionCount: deletedSheet.connections?.length || 0
    },
    remainingSheets: parentArray.length
  });
}

/**
 * CLEAR_SHEET - Clear all blocks and connections from a sheet
 */
export async function handleClearSheet(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, searchParams, body } = ctx;
  const modelId = searchParams?.get('modelId') || body?.modelId;
  const sheetId = searchParams?.get('sheetId') || body?.sheetId;

  // Validate required parameters
  if (!modelId) {
    return ErrorResponses.missingParameter('modelId');
  }
  if (!sheetId) {
    return ErrorResponses.missingParameter('sheetId');
  }

  // Load the model and its current data
  const authResult = loadModelData(storage, modelId);
  if (!authResult.authorized) {
    return authResult.errorResponse!;
  }

  const versionData = authResult.versionData!;

  // Extract current model data
  const modelData = versionData.data;
  const sheets = modelData.sheets || [];

  // Find the sheet to clear (searching both top-level and subsystem sheets)
  const sheetResult = findSheetRecursively(sheets, sheetId);

  if (!sheetResult) {
    return ErrorResponses.sheetNotFound(sheetId);
  }

  const targetSheet = sheetResult.sheet;

  // Store counts before clearing
  const removedBlockCount = targetSheet.blocks?.length || 0;
  const removedConnectionCount = targetSheet.connections?.length || 0;

  // Clear blocks and connections
  targetSheet.blocks = [];
  targetSheet.connections = [];

  // If clearing a nested subsystem sheet, keep parent ports in sync
  if (sheetResult.parentBlock) {
    syncSubsystemPortsFromSheets(sheetResult.parentBlock);
  }

  // Persist in place (a version snapshot is recorded only on checkpoint)
  const saved = persistModelData(ctx, modelId, modelData, versionData.hash);
  if (!saved.ok) {
    return saved.errorResponse;
  }

  // Return success response
  return successResponse({
    modelId,
    sheetId,
    newVersion: saved.version,
    hash: saved.hash,
    clearedSheet: {
      id: sheetId,
      name: targetSheet.name
    },
    removedBlockCount,
    removedConnectionCount
  });
}

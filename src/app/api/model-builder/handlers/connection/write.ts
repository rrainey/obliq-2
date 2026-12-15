// handlers/connection/write.ts
// Connection write action handlers (ADD_CONNECTION)

import { NextResponse } from 'next/server';
import { HandlerContext } from '@/lib/api-support/types';
import { successResponse, errorResponse, ErrorResponses } from '@/lib/api-support/responses';
import { findSheetRecursively } from '@/lib/api-support/sheet-search';
import { loadModelData, persistModelData } from '@/lib/api-support/auth';
import { getBlockPortNames } from '@/lib/portResolution';

/**
 * ADD_CONNECTION - Add a new connection between blocks
 */
export async function handleAddConnection(ctx: HandlerContext): Promise<NextResponse> {
  const { storage, body } = ctx;
  const {
    modelId,
    sheetId,
    sourceBlockId,
    sourcePort,
    sourcePortName,
    sourcePortIndex,
    targetBlockId,
    targetPort,
    targetPortName,
    targetPortIndex
  } = body || {};
  const effectiveSourcePortName = sourcePortName ?? sourcePort;
  const effectiveTargetPortName = targetPortName ?? targetPort;

  // Validate required parameters
  if (!modelId) {
    return ErrorResponses.missingParameter('modelId');
  }
  if (!sheetId) {
    return ErrorResponses.missingParameter('sheetId');
  }
  if (!sourceBlockId) {
    return ErrorResponses.missingParameter('sourceBlockId');
  }
  if (effectiveSourcePortName === undefined && sourcePortIndex === undefined) {
    return errorResponse('Either sourcePort, sourcePortName, or sourcePortIndex must be provided', 'MISSING_PARAMETER', 400);
  }
  if (!targetBlockId) {
    return ErrorResponses.missingParameter('targetBlockId');
  }
  if (effectiveTargetPortName === undefined && targetPortIndex === undefined) {
    return errorResponse('Either targetPort, targetPortName, or targetPortIndex must be provided', 'MISSING_PARAMETER', 400);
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

  // Find the target sheet (searching both top-level and subsystem sheets)
  const sheetResult = findSheetRecursively(sheets, sheetId);

  if (!sheetResult) {
    return ErrorResponses.sheetNotFound(sheetId);
  }

  const sheet = sheetResult.sheet;
  const blocks = sheet.blocks || [];
  const connections = sheet.connections || [];

  // Find source and target blocks
  const sourceBlock = blocks.find((b: any) => b.id === sourceBlockId);
  const targetBlock = blocks.find((b: any) => b.id === targetBlockId);

  if (!sourceBlock) {
    return ErrorResponses.blockNotFound(sourceBlockId);
  }
  if (!targetBlock) {
    return ErrorResponses.blockNotFound(targetBlockId);
  }

  // Resolve port indices - convert port names to indices if needed
  const srcOutputs: string[] =
    Array.isArray(sourceBlock.outputs) && sourceBlock.outputs.length > 0
      ? sourceBlock.outputs
      : getBlockPortNames(sourceBlock, 'output');
  const tgtInputs: string[] =
    Array.isArray(targetBlock.inputs) && targetBlock.inputs.length > 0
      ? targetBlock.inputs
      : getBlockPortNames(targetBlock, 'input');

  let resolvedSourcePortIndex: number;
  let resolvedTargetPortIndex: number;

  if (sourcePortIndex !== undefined) {
    resolvedSourcePortIndex = sourcePortIndex;
    if (!srcOutputs.length || resolvedSourcePortIndex < 0 || resolvedSourcePortIndex >= srcOutputs.length) {
      return errorResponse(
        `Block '${sourceBlockId}' does not have output port at index ${resolvedSourcePortIndex}`,
        'INVALID_PORT',
        400
      );
    }
  } else {
    if (!srcOutputs.includes(effectiveSourcePortName)) {
      return errorResponse(
        `Block '${sourceBlockId}' does not have output port '${effectiveSourcePortName}'`,
        'INVALID_PORT',
        400
      );
    }
    resolvedSourcePortIndex = srcOutputs.indexOf(effectiveSourcePortName);
  }

  if (targetPortIndex !== undefined) {
    resolvedTargetPortIndex = targetPortIndex;
    if (!tgtInputs.length || resolvedTargetPortIndex < 0 || resolvedTargetPortIndex >= tgtInputs.length) {
      return errorResponse(
        `Block '${targetBlockId}' does not have input port at index ${resolvedTargetPortIndex}`,
        'INVALID_PORT',
        400
      );
    }
  } else {
    if (!tgtInputs.includes(effectiveTargetPortName)) {
      return errorResponse(
        `Block '${targetBlockId}' does not have input port '${effectiveTargetPortName}'`,
        'INVALID_PORT',
        400
      );
    }
    resolvedTargetPortIndex = tgtInputs.indexOf(effectiveTargetPortName);
  }

  // Check for existing connection on target port (single input rule)
  const existingConnection = connections.find((conn: any) =>
    conn.targetBlockId === targetBlockId && conn.targetPortIndex === resolvedTargetPortIndex
  );

  if (existingConnection) {
    const portName = targetBlock.inputs[resolvedTargetPortIndex];
    return errorResponse(
      `Input port '${portName}' (index ${resolvedTargetPortIndex}) on block '${targetBlockId}' already has a connection`,
      'PORT_ALREADY_CONNECTED',
      400
    );
  }

  // Check for self-connection
  if (sourceBlockId === targetBlockId) {
    return errorResponse(
      'Cannot connect a block to itself',
      'SELF_CONNECTION',
      400
    );
  }

  // Check for duplicate connection
  const duplicateConnection = connections.find((conn: any) =>
    conn.sourceBlockId === sourceBlockId &&
    conn.sourcePortIndex === resolvedSourcePortIndex &&
    conn.targetBlockId === targetBlockId &&
    conn.targetPortIndex === resolvedTargetPortIndex
  );

  if (duplicateConnection) {
    return errorResponse(
      'This connection already exists',
      'PORT_ALREADY_CONNECTED',
      400
    );
  }

  // Generate connection ID
  const connectionId = `wire_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  // Create the new connection with port indices only (canonical form)
  const newConnection: any = {
    id: connectionId,
    sourceBlockId,
    sourcePortIndex: resolvedSourcePortIndex,
    ...(srcOutputs[resolvedSourcePortIndex] ? { sourcePortName: srcOutputs[resolvedSourcePortIndex] } : {}),
    targetBlockId,
    targetPortIndex: resolvedTargetPortIndex,
    ...(tgtInputs[resolvedTargetPortIndex] ? { targetPortName: tgtInputs[resolvedTargetPortIndex] } : {})
  };

  // Add connection to sheet
  sheet.connections.push(newConnection);

  // Persist in place (a version snapshot is recorded only on checkpoint)
  const saved = persistModelData(ctx, modelId, modelData, versionData.hash);
  if (!saved.ok) {
    return saved.errorResponse;
  }

  // Return the created connection (include computed port names for display)
  return successResponse({
    modelId,
    sheetId,
    newVersion: saved.version,
    hash: saved.hash,
    connection: {
      id: newConnection.id,
      sourceBlockId: newConnection.sourceBlockId,
      sourcePortIndex: newConnection.sourcePortIndex,
      sourcePort: srcOutputs[newConnection.sourcePortIndex],
      ...(newConnection.sourcePortName ? { sourcePortName: newConnection.sourcePortName } : {}),
      targetBlockId: newConnection.targetBlockId,
      targetPortIndex: newConnection.targetPortIndex,
      targetPort: tgtInputs[newConnection.targetPortIndex],
      ...(newConnection.targetPortName ? { targetPortName: newConnection.targetPortName } : {}),
    }
  }, 201);
}

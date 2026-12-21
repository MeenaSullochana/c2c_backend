import type { Request } from 'express';
import mongoose from 'mongoose';
import { AuditLogModel } from './models';

/** Best-effort audit trail. Never pass secrets or passwords in `metadata`. */
export async function writeAudit(
  req: Request,
  action: string,
  resource: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await AuditLogModel.create({
      tenantId: req.authUser ? new mongoose.Types.ObjectId(req.authUser.tenantId) : undefined,
      actorUserId: req.authUser ? new mongoose.Types.ObjectId(req.authUser.id) : undefined,
      action,
      resource,
      metadata,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'audit.write_failed',
        action,
        error: error instanceof Error ? error.message : 'unknown',
      }),
    );
  }
}

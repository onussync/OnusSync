import type { Request, Response } from 'express';
import { validateUuid } from '../auth/auth.validation.js';
import {
  approveTenantBooking,
  getTenantApprovalDetail,
  listTenantApprovals,
  rejectTenantBooking,
  retryTenantApprovalResume,
} from './approvals.service.js';
import {
  validateDecideApprovalInput,
  validateListApprovalsQuery,
} from './approvals.validation.js';

export async function listApprovalsHandler(req: Request, res: Response): Promise<void> {
  const query = validateListApprovalsQuery(req.query as Record<string, unknown>);
  const result = await listTenantApprovals(req.tenant!, query);
  res.status(200).json(result);
}

export async function getApprovalHandler(req: Request, res: Response): Promise<void> {
  const approvalId = validateUuid(req.params.approvalId, 'approvalId');
  const result = await getTenantApprovalDetail(req.tenant!, approvalId);
  res.status(200).json(result);
}

export async function approveBookingHandler(req: Request, res: Response): Promise<void> {
  const approvalId = validateUuid(req.params.approvalId, 'approvalId');
  const rawIdem = req.header('idempotency-key');
  const input = validateDecideApprovalInput(req.body, rawIdem);
  const result = await approveTenantBooking(
    req.tenant!,
    req.auth!,
    approvalId,
    input,
    req.requestId,
  );
  res.status(200).json(result);
}

export async function rejectBookingHandler(req: Request, res: Response): Promise<void> {
  const approvalId = validateUuid(req.params.approvalId, 'approvalId');
  const input = validateDecideApprovalInput(req.body);
  const result = await rejectTenantBooking(
    req.tenant!,
    req.auth!,
    approvalId,
    input,
    req.requestId,
  );
  res.status(200).json(result);
}

export async function retryApprovalResumeHandler(req: Request, res: Response): Promise<void> {
  const approvalId = validateUuid(req.params.approvalId, 'approvalId');
  const result = await retryTenantApprovalResume(
    req.tenant!,
    req.auth!,
    approvalId,
    req.requestId,
  );
  res.status(200).json(result);
}


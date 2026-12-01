import type { Request, Response } from 'express';
import { HttpError } from '../../utils/http-error.js';
import { validateUuid } from '../auth/auth.validation.js';
import { requireRequestOrigin } from './widget.middleware.js';
import {
  bootstrapVisitorSession,
  createTenantWidgetInstallation,
  executeVisitorTurn,
  getTenantWidgetInstallation,
  getTenantWidgetInstallations,
  getVisitorConversation,
  getVisitorConversationMessages,
  postVisitorHandoffMessage,
  requestVisitorHandoff,
  returnVisitorHandoffToAi,
  serializeVisitorConversation,
  serializeVisitorMessage,
  startVisitorConversation,
  toVisitorActions,
  updateTenantWidgetInstallation,
} from './widget.service.js';
import type { VisitorContext, WidgetInstallation } from './widget.types.js';
import {
  validateCreateVisitorSessionInput,
  validateCreateWidgetInstallationInput,
  validateUpdateWidgetInstallationInput,
  validateVisitorHandoffInput,
  validateVisitorMessageInput,
  validateVisitorMessagesQuery,
  validateVisitorTurnInput,
} from './widget.validation.js';

function requireTenant(req: Request) {
  if (!req.tenant) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return req.tenant;
}

function requireAuthContext(req: Request) {
  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  return req.auth;
}

function requireVisitor(req: Request): VisitorContext {
  if (!req.visitor) {
    throw new HttpError(401, 'VISITOR_SESSION_REQUIRED', 'A visitor session token is required.');
  }

  return req.visitor;
}

function serializeInstallation(installation: WidgetInstallation) {
  return {
    id: installation.id,
    businessId: installation.businessId,
    assistantId: installation.assistantId,
    name: installation.name,
    allowedOrigins: installation.allowedOrigins,
    template: installation.template,
    status: installation.status,
    createdByUserId: installation.createdByUserId,
    createdAt: installation.createdAt.toISOString(),
    updatedAt: installation.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Staff: /api/v1/businesses/:businessId/widget-installations
// ---------------------------------------------------------------------------------------------

export async function handleListWidgetInstallations(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const installations = await getTenantWidgetInstallations(tenant);

  res.status(200).json({
    businessId: tenant.businessId,
    installations: installations.map(serializeInstallation),
  });
}

export async function handleGetWidgetInstallation(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const installationId = validateUuid(req.params.installationId, 'installationId');
  const installation = await getTenantWidgetInstallation(tenant, installationId);

  res.status(200).json({ businessId: tenant.businessId, installation: serializeInstallation(installation) });
}

export async function handleCreateWidgetInstallation(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const auth = requireAuthContext(req);
  const tenant = requireTenant(req);
  const input = validateCreateWidgetInstallationInput(req.body);
  const installation = await createTenantWidgetInstallation(tenant, auth, input);

  res.status(201).json({ businessId: tenant.businessId, installation: serializeInstallation(installation) });
}

export async function handleUpdateWidgetInstallation(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const tenant = requireTenant(req);
  const installationId = validateUuid(req.params.installationId, 'installationId');
  const input = validateUpdateWidgetInstallationInput(req.body);
  const installation = await updateTenantWidgetInstallation(tenant, installationId, input);

  res.status(200).json({ businessId: tenant.businessId, installation: serializeInstallation(installation) });
}

// ---------------------------------------------------------------------------------------------
// Public visitor API: /api/v1/widget
// ---------------------------------------------------------------------------------------------

export async function handleCreateVisitorSession(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const origin = requireRequestOrigin(req);
  const { installationId } = validateCreateVisitorSessionInput(req.body);
  const session = await bootstrapVisitorSession(installationId, origin);

  res.status(201).json({
    session: {
      token: session.token,
      tokenType: 'Bearer',
      expiresAt: session.expiresAt.toISOString(),
    },
    installationId: session.installationId,
    assistant: session.assistant,
    businessHours: session.businessHours,
    template: session.template,
    limits: session.limits,
  });
}

export async function handleCreateVisitorConversation(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversation = await startVisitorConversation(visitor);

  res.status(201).json({ conversation: serializeVisitorConversation(conversation) });
}

export async function handleGetVisitorConversation(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const conversation = await getVisitorConversation(visitor, conversationId);

  res.status(200).json({ conversation: serializeVisitorConversation(conversation) });
}

export async function handleListVisitorMessages(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const query = validateVisitorMessagesQuery(req.query as Record<string, unknown>);
  const result = await getVisitorConversationMessages(visitor, conversationId, query);

  res.status(200).json({
    conversationId,
    messages: result.messages.map(serializeVisitorMessage),
    hasMore: result.hasMore,
  });
}

export async function handleCreateVisitorTurn(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const input = validateVisitorTurnInput(req.body, req.header('idempotency-key'));
  const result = await executeVisitorTurn(visitor, conversationId, input, req.requestId);

  // Model, prompt version, token usage, tool results, and internal request IDs stay server-side.
  res.status(result.created ? 201 : 200).json({
    conversationId: result.conversationId,
    userMessage: serializeVisitorMessage(result.userMessage),
    assistantMessage: serializeVisitorMessage(result.assistantMessage),
    answer: {
      grounded: result.ai.grounded,
      status: result.ai.status,
    },
    actions: toVisitorActions(result.toolExecutions),
    idempotentReplay: !result.created,
  });
}

export async function handleRequestVisitorHandoff(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const { reason } = validateVisitorHandoffInput(req.body);
  const result = await requestVisitorHandoff(visitor, conversationId, reason);

  res.status(result.created ? 201 : 200).json({
    conversation: serializeVisitorConversation(result.conversation),
    handoff: {
      status: result.handoff.status,
      createdAt: result.handoff.createdAt.toISOString(),
    },
    created: result.created,
  });
}

export async function handleVisitorReturnToAi(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const conversation = await returnVisitorHandoffToAi(visitor, conversationId);

  res.status(200).json({ conversation: serializeVisitorConversation(conversation) });
}

export async function handlePostVisitorMessage(req: Request, res: Response): Promise<void> {
  const visitor = requireVisitor(req);
  const conversationId = validateUuid(req.params.conversationId, 'conversationId');
  const input = validateVisitorMessageInput(req.body, req.header('idempotency-key'));
  const result = await postVisitorHandoffMessage(visitor, conversationId, input);

  res.status(result.created ? 201 : 200).json({
    conversationId,
    message: serializeVisitorMessage(result.message),
    idempotentReplay: !result.created,
  });
}

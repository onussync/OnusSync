import { HttpError } from '../../utils/http-error.js';

/** Tools this MCP server can ever expose. Anything else is never registered. */
export const MCP_SERVER_TOOL_ALLOWLIST = ['lookup_availability'] as const;
export type McpServerToolId = (typeof MCP_SERVER_TOOL_ALLOWLIST)[number];

/**
 * Tenant delegation carried inside the AI worker's `mcp:tools` token.
 * Tenant identity comes only from this signed claim, never from tool arguments.
 */
export interface McpDelegation {
  businessId: string;
  locationId: string | null;
  assistantId: string;
  assistantVersionId: string;
  conversationId: string;
  allowedTools: string[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DELEGATION_KEYS = new Set([
  'businessId',
  'locationId',
  'assistantId',
  'assistantVersionId',
  'conversationId',
  'allowedTools',
]);
const MAX_ALLOWED_TOOLS = 10;
const TOOL_ID_PATTERN = /^[a-z_]{1,64}$/;

function forbidden(): HttpError {
  return new HttpError(403, 'MCP_DELEGATION_INVALID', 'A valid tenant delegation is required.');
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw forbidden();
  }
  return value;
}

/** Strictly validate the raw `delegation` claim; any deviation is a 403. */
export function validateMcpDelegation(raw: unknown): McpDelegation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw forbidden();
  }

  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== DELEGATION_KEYS.size || keys.some((key) => !DELEGATION_KEYS.has(key))) {
    throw forbidden();
  }

  const { allowedTools } = obj;
  if (!Array.isArray(allowedTools) || allowedTools.length > MAX_ALLOWED_TOOLS) {
    throw forbidden();
  }
  const tools: string[] = [];
  for (const tool of allowedTools) {
    if (typeof tool !== 'string' || !TOOL_ID_PATTERN.test(tool)) {
      throw forbidden();
    }
    if (!tools.includes(tool)) {
      tools.push(tool);
    }
  }

  return {
    businessId: uuid(obj.businessId),
    locationId: obj.locationId === null ? null : uuid(obj.locationId),
    assistantId: uuid(obj.assistantId),
    assistantVersionId: uuid(obj.assistantVersionId),
    conversationId: uuid(obj.conversationId),
    allowedTools: tools,
  };
}

/** Tools visible to this caller: server allowlist ∩ delegated assistant allowlist. */
export function exposedMcpTools(delegation: McpDelegation): McpServerToolId[] {
  return MCP_SERVER_TOOL_ALLOWLIST.filter((tool) => delegation.allowedTools.includes(tool));
}

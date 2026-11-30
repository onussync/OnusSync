import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { HttpError } from '../../utils/http-error.js';
import type { InternalAvailabilityQuery, InternalAvailabilitySlot } from '../appointments/appointments.types.js';
import { validateInternalAvailabilityQuery } from '../appointments/appointments.validation.js';
import { exposedMcpTools, type McpDelegation, type McpServerToolId } from './mcp.delegation.js';

export interface McpServerDeps {
  authorizeTool(delegation: McpDelegation, tool: McpServerToolId): Promise<boolean>;
  queryAvailability(query: InternalAvailabilityQuery): Promise<InternalAvailabilitySlot[]>;
}

// Tenant fields are deliberately absent: business/location come from the signed delegation.
const lookupAvailabilityInput = z
  .object({
    resourceId: z.uuid().optional(),
    serviceType: z.string().trim().min(1).max(80).optional(),
    from: z.string().min(1).max(64).optional(),
    to: z.string().min(1).max(64).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();

const slotOutput = z
  .object({
    slotId: z.string(),
    businessId: z.string(),
    locationId: z.string().nullable(),
    resourceId: z.string(),
    resourceName: z.string(),
    serviceType: z.string(),
    startsAt: z.string(),
    endsAt: z.string(),
    capacity: z.number().int(),
  })
  .strict();

const lookupAvailabilityOutput = z.object({ businessId: z.string(), slots: z.array(slotOutput) }).strict();

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/**
 * Build a fresh, stateless MCP server bound to one verified delegation.
 * Only tools in (server allowlist ∩ delegated allowedTools) are registered,
 * so an unpermitted tool is invisible to tools/list and fails tools/call.
 */
export function createBusinessMcpServer(delegation: McpDelegation, deps: McpServerDeps): McpServer {
  const server = new McpServer({ name: 'business-tools', version: '1.0.0' });

  if (exposedMcpTools(delegation).includes('lookup_availability')) {
    server.registerTool(
      'lookup_availability',
      {
        description:
          'Read-only lookup of available appointment slots for the delegated business. Never creates or confirms a booking.',
        inputSchema: lookupAvailabilityInput,
        outputSchema: lookupAvailabilityOutput,
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async (args): Promise<CallToolResult> => {
        try {
          if (!(await deps.authorizeTool(delegation, 'lookup_availability'))) {
            return toolError('Tool is not permitted for this assistant.');
          }

          // Same validator as the direct internal endpoint → identical semantics.
          const query = validateInternalAvailabilityQuery({
            businessId: delegation.businessId,
            locationId: delegation.locationId,
            resourceId: args.resourceId,
            serviceType: args.serviceType,
            from: args.from,
            to: args.to,
            limit: args.limit,
          });
          const slots = await deps.queryAvailability(query);
          const structured = {
            businessId: query.businessId,
            slots: slots.map((s) => ({
              slotId: s.slotId,
              businessId: s.businessId,
              locationId: s.locationId,
              resourceId: s.resourceId,
              resourceName: s.resourceName,
              serviceType: s.serviceType,
              startsAt: s.startsAt.toISOString(),
              endsAt: s.endsAt.toISOString(),
              capacity: s.capacity,
            })),
          };
          return {
            structuredContent: structured,
            content: [{ type: 'text', text: JSON.stringify(structured) }],
          };
        } catch (error) {
          if (error instanceof HttpError && error.statusCode === 404) {
            return toolError('Requested resource or location was not found for this business.');
          }
          if (error instanceof HttpError && error.statusCode === 400) {
            return toolError('Invalid availability query.');
          }
          console.error('MCP lookup_availability failed.');
          return toolError('Availability lookup failed.');
        }
      },
    );
  }

  return server;
}

import { postgresPool } from '../../integrations/database/postgres.js';
import type { McpDelegation, McpServerToolId } from './mcp.delegation.js';

/**
 * Re-check the delegated tool permission against PostgreSQL: the assistant
 * version must belong to the delegated business and assistant, and its stored
 * `allowed_tools` must include the tool. Signed claims alone are not trusted.
 */
export async function assistantVersionAllowsTool(
  delegation: McpDelegation,
  tool: McpServerToolId,
): Promise<boolean> {
  const result = await postgresPool.query<{ allowed: boolean }>(
    `SELECT $4 = ANY (av.allowed_tools) AS allowed
       FROM assistant_versions av
      WHERE av.business_id = $1 AND av.assistant_id = $2 AND av.id = $3`,
    [delegation.businessId, delegation.assistantId, delegation.assistantVersionId, tool],
  );
  return result.rows[0]?.allowed === true;
}

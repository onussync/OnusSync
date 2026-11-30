import type { IncomingMessage } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { requireInternalWorkerAuth } from '../../middlewares/internal-auth.js';
import { queryInternalAvailability } from '../appointments/appointments.repository.js';
import { validateMcpDelegation } from './mcp.delegation.js';
import { assistantVersionAllowsTool } from './mcp.repository.js';
import { createBusinessMcpServer, type McpServerDeps } from './mcp.server.js';

export const MCP_TOOLS_SCOPE = 'mcp:tools';

const defaultDeps: McpServerDeps = {
  authorizeTool: assistantVersionAllowsTool,
  queryAvailability: queryInternalAvailability,
};

/**
 * Stateless Streamable HTTP MCP endpoint. Each POST gets its own server bound
 * to the verified token delegation; no MCP sessions or SSE streams are kept.
 */
export function createInternalMcpRouter(deps: McpServerDeps = defaultDeps): Router {
  const router = Router();

  router.post(
    '/',
    requireInternalWorkerAuth(MCP_TOOLS_SCOPE),
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      let delegation;
      try {
        delegation = validateMcpDelegation(req.internalWorker?.delegation);
      } catch (error) {
        next(error);
        return;
      }

      const server = createBusinessMcpServer(delegation, deps);
      // Omitting sessionIdGenerator selects stateless mode.
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      res.setHeader('Cache-Control', 'no-store');
      res.on('close', () => {
        void transport.close();
        void server.close();
      });

      try {
        await server.connect(transport);
        // Pass a plain IncomingMessage: this route never carries OAuth authInfo.
        await transport.handleRequest(req as IncomingMessage, res, req.body);
      } catch {
        console.error('MCP request handling failed.');
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal error.' },
            id: null,
          });
        }
      }
    },
  );

  // Stateless server: no standalone SSE stream (GET) and no sessions to delete.
  router.all('/', (_req: Request, res: Response) => {
    res.setHeader('Allow', 'POST');
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });

  return router;
}

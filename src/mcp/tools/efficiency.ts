import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppContext } from '../context.js';
import type { EfficiencyResult } from '../../ast/types.js';
import { firstCallAt, queryMetricsSummary, querySessionSummary } from '../../telemetry/metrics.js';
import { TOKENIZER_LABEL } from '../../telemetry/tokenizer.js';

export function registerEfficiencyTool(server: McpServer, ctx: AppContext): void {
  server.tool(
    'mast_efficiency',
    'Token savings report: how many tokens MAST returned vs. how many a naive full-file read would have cost, for this session or globally.',
    {
      scope: z.enum(['session', 'global']).describe('"session" = current MCP session only; "global" = all-time from metrics DB'),
      since_minutes: z.number().int().min(1).optional().describe('Only include calls within the last N minutes (global scope only)'),
    },
    async (args) => {
      const sessionId = args.scope === 'session' ? ctx.sessionId : undefined;
      const sinceMs = args.since_minutes === undefined ? undefined : Date.now() - args.since_minutes * 60_000;
      const rows = sessionId === undefined
        ? await queryMetricsSummary(ctx.db, sinceMs ?? 0)
        : await querySessionSummary(ctx.db, sessionId, sinceMs);
      const windowStart = sinceMs === undefined ? ((await firstCallAt(ctx.db, sessionId)) ?? new Date()) : new Date(sinceMs);

      const tokensReturned = rows.reduce((s, r) => s + r.tokens_returned_total, 0);
      const tokensFullFile = rows.reduce((s, r) => s + r.tokens_full_file_total, 0);
      const callsTotal     = rows.reduce((s, r) => s + r.calls, 0);
      const callsByTool    = Object.fromEntries(rows.map((r) => [r.tool_name, r.calls]));

      const efficiencyRatio =
        tokensFullFile > 0 ? 1 - tokensReturned / tokensFullFile : 0;

      const saved = tokensFullFile - tokensReturned;
      const result: EfficiencyResult = {
        scope:                        args.scope,
        window_started_at:            windowStart.toISOString(),
        tokens_returned:              tokensReturned,
        tokens_full_file_upper_bound: tokensFullFile,
        efficiency_ratio:             efficiencyRatio,
        calls_total:                  callsTotal,
        calls_by_tool:                callsByTool,
        tokenizer:                    TOKENIZER_LABEL,
        counterfactual:
          tokensFullFile > 0
            ? `Would have cost ~${tokensFullFile} tokens with naive full-file reads; saved ~${saved} tokens (${(efficiencyRatio * 100).toFixed(1)}%).`
            : 'No tool calls recorded yet.',
      };

      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    },
  );
}

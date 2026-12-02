export interface ChannelUsageCost {
  configured: boolean;
  micros: number | null;
  usd: number | null;
}

export interface ChannelUsage {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHits: number;
  /** Present for owners only; operators receive counts without cost. */
  cost?: ChannelUsageCost;
}

export interface TenantUsage {
  businessId: string;
  subscription: { status: string; serviceable: boolean; periodStart: string; periodEnd: string; resetsAt: string } | null;
  limits: { aiRequests: number | null; aiTokens: number | null };
  period: {
    requests: number;
    tokens: number;
    remainingRequests: number | null;
    remainingTokens: number | null;
    unattributedRequests: number;
    unattributedTokens: number;
  };
  channels: {
    byChannel: { widget: ChannelUsage; mobile: ChannelUsage; playground: ChannelUsage };
    total: ChannelUsage;
    inFlightRequests: number;
    refundedRequests: number;
  };
}

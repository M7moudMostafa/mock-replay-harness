export declare function runChaosEngineeringExample(): Promise<{
  outageStatuses: number[];
  recoveredBody: { orderId: string; customer: string; total: number };
  malformedBody: Record<string, unknown>;
  networkFailureCode: string;
  stats: {
    totalInjected: number;
    httpErrors: number;
    malformedResponses: number;
    networkFailures: number;
  };
}>;

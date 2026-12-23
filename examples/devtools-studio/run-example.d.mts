export declare function runDevToolsStudioExample(options?: { port?: number }): Promise<{
  recordingsCount: number;
  overriddenBody: { user: string; plan: string; beta: boolean };
  diffSummary: { added: number; removed: number; changed: number; total: number };
  networkProfile: string;
  activityCount: number;
}>;

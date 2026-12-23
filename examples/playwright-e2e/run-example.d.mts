export function runPlaywrightE2EExample(): Promise<{
  checkoutBody: { orderId: string; confirmed: boolean };
  sseBody: string;
}>;

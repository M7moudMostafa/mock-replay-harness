export function runVitestTestingExample(): Promise<{
  orders: { orders: Array<{ id: string; total: number }> };
  profile: { data: { me: { name: string } } };
  wsMessage: { event: string; id: string };
  strictErrorKind: string | null;
}>;

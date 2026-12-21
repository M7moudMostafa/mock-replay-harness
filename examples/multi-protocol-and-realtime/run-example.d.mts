export function runMultiProtocolExample(): Promise<{
  users: { users: Array<{ id: number; name: string }> };
  rpc: { id: string; result: { model: string; unit: string } };
  gql: { data: { movies: Array<{ id: string; title: string }> } };
  realtimeCount: number;
  logs: string[];
}>;

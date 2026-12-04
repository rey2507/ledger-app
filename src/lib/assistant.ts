/**
 * The public assistant snapshot. It deliberately carries only the aggregate
 * figures the panel needs to enable a question; the answer engine receives a
 * fuller context on the server and nothing else leaves the workspace.
 */
export interface AssistantSummary {
  received: number;
  paid: number;
  net: number;
  receivable: number;
  payable: number;
  cashMinor: number;
  bankMinor: number;
  totalMinor: number;
  monthEntries: number;
  /** Only entries reconciled to an imported bank/UPI record. */
  verifiedEntries: number;
  topCustomer: { name: string; outstanding: number } | null;
  topSupplier: { name: string; outstanding: number } | null;
}

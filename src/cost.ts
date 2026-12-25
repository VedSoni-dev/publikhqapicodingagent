// cost.ts — per-task cost from the gateway's x-publik-* meter events. A "task" is one prompt, which may
// make several model calls (read, edit, answer).
//
// What Publik's headers give us (verified against the live API, streaming): x-publik-balance is the balance
// AFTER a hold of x-publik-reserved-micros was taken, and the final charge is not sent. So the balance before
// a task is balance + reserved on its first call, and the task's cost is that minus the wallet balance read
// once the task has settled. If a response ever carries x-publik-charge-micros, that exact figure is used.
export type Meter = { balance: string | null; charge: string | null; reserved?: string | null };
const micros = (value: string | null | undefined): number | null => (value != null && /^\d+$/.test(value) ? Number(value) : null);

export function createCostTracker() {
  let exact: number | null = null; // sum of explicit charges this task
  let startBalance: number | null = null; // balance before the task's first call
  let turn: number | null = null; // the task's cost once known
  let session = 0; let calls = 0; let balance: number | null = null;
  const snapshot = () => ({ turnMicros: turn, sessionMicros: session, calls, balanceMicros: balance });
  const settle = (walletBalance: number | null) => {
    if (turn === null) {
      if (exact !== null) turn = exact;
      else if (startBalance !== null && walletBalance !== null) turn = Math.max(0, startBalance - walletBalance);
      if (turn !== null) session += turn;
    }
    if (walletBalance !== null) balance = walletBalance;
    return snapshot();
  };
  return {
    /** A new prompt starts a new task. */
    begin() { exact = null; startBalance = null; turn = null; calls = 0; },
    add(meter: Meter) {
      const charge = micros(meter.charge); const header = micros(meter.balance); const reserved = micros(meter.reserved);
      calls++;
      if (charge !== null) exact = (exact ?? 0) + charge;
      else if (startBalance === null && header !== null && reserved !== null) startBalance = header + reserved;
      if (header !== null) balance = header;
      // With explicit charges the cost is known immediately.
      if (exact !== null) { const before = turn ?? 0; turn = exact; session += turn - before; }
      return snapshot();
    },
    /** True while a task has made calls but its cost is not known yet (waiting for the wallet read). */
    pending: () => turn === null && calls > 0 && startBalance !== null,
    settle,
    snapshot,
  };
}
export const formatMicros = (value: number) => {
  const dollars = value / 1e6;
  return dollars > 0 && dollars < 0.01 ? `$${dollars.toFixed(4)}` : `$${dollars.toFixed(2)}`;
};

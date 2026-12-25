// cost.ts — per-task cost from the gateway's x-publik-* meter events. A "task" is one prompt, which may
// make several model calls (read, edit, answer); each call's charge arrives as a header before its stream.
export type Meter = { balance: string | null; charge: string | null };
const micros = (value: string | null): number | null => (value !== null && /^\d+$/.test(value) ? Number(value) : null);

export function createCostTracker() {
  let turn: number | null = null; // null until a call reports a charge
  let session = 0; let calls = 0; let balance: number | null = null;
  const snapshot = () => ({ turnMicros: turn, sessionMicros: session, calls, balanceMicros: balance });
  return {
    /** A new prompt starts a new task. */
    begin() { turn = null; calls = 0; },
    add(meter: Meter) {
      const charge = micros(meter.charge); const next = micros(meter.balance);
      calls++;
      if (charge !== null) { turn = (turn ?? 0) + charge; session += charge; }
      if (next !== null) balance = next;
      return snapshot();
    },
    snapshot,
  };
}
export const formatMicros = (value: number) => {
  const dollars = value / 1e6;
  return dollars > 0 && dollars < 0.01 ? `$${dollars.toFixed(4)}` : `$${dollars.toFixed(2)}`;
};

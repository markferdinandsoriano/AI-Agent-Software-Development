/** Exact USD arithmetic in integer micro-dollars (6 decimal places), so budgets never touch binary floats. */

export function toMicros(usd: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,6})\d*)?$/.exec(usd.trim());
  if (!match) throw new Error(`Invalid USD amount: ${usd}`);
  return BigInt(match[1] ?? '0') * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}

export function fromMicros(micros: bigint): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  return `${sign}${abs / 1_000_000n}.${(abs % 1_000_000n).toString().padStart(6, '0')}`;
}

/** A transport-reported float cost rounded half-up to six places. */
export function usdFromNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0.000000';
  // Go through a 12-place decimal string first: 0.0002665 * 1e6 is 266.49999… in binary floating point.
  const [whole = '0', fraction = ''] = value.toFixed(12).split('.');
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction.slice(0, 6));
  return fromMicros(Number(fraction[6] ?? '0') >= 5 ? micros + 1n : micros);
}

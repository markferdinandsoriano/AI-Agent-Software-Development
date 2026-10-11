/** USD amounts as exact six-decimal strings. Phase 7: cost is the CLI's API-equivalent figure, recorded and never enforced. */

/** A transport-reported float cost rounded half-up to six places. */
export function usdFromNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0.000000';
  // Go through a 12-place decimal string first: 0.0002665 * 1e6 is 266.49999… in binary floating point.
  const [whole = '0', fraction = ''] = value.toFixed(12).split('.');
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction.slice(0, 6));
  return formatMicros(Number(fraction[6] ?? '0') >= 5 ? micros + 1n : micros);
}

function formatMicros(micros: bigint): string {
  return `${micros / 1_000_000n}.${(micros % 1_000_000n).toString().padStart(6, '0')}`;
}

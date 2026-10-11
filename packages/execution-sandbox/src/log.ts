/** Logs are stored at most this large (CHECK_LOG_MAX_BYTES in @aico/shared), marker included. */
export const DEFAULT_LOG_CAP_BYTES = 256 * 1024;
const HEAD_SHARE = 0.25;

/**
 * Keeps the first quarter and the last bytes of a stream within `capBytes` in total, including the truncation
 * marker. Works on bytes (no decoding), so the result never grows and never exceeds the cap.
 */
export class CappedLog {
  private readonly head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private dropped = 0;
  private readonly headCap: number;
  private readonly tailCap: number;

  constructor(private readonly capBytes = DEFAULT_LOG_CAP_BYTES) {
    // Reserve room for the marker so head + marker + tail always fits.
    const room = Math.max(0, capBytes - 128);
    this.headCap = Math.floor(room * HEAD_SHARE);
    this.tailCap = room - this.headCap;
  }

  write(chunk: Buffer | string): void {
    let data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (this.headBytes < this.headCap) {
      const take = Math.min(this.headCap - this.headBytes, data.length);
      this.head.push(data.subarray(0, take));
      this.headBytes += take;
      data = data.subarray(take);
    }
    if (data.length === 0) return;
    this.tail.push(data);
    this.tailBytes += data.length;
    if (this.tailBytes > this.tailCap * 2) this.compact();
  }

  private compact(): void {
    const all = Buffer.concat(this.tail);
    const keep = all.subarray(Math.max(0, all.length - this.tailCap));
    this.dropped += all.length - keep.length;
    this.tail = [keep];
    this.tailBytes = keep.length;
  }

  get truncated(): boolean {
    return this.dropped > 0 || this.tailBytes > this.tailCap;
  }

  toBuffer(): Buffer {
    this.compact();
    const head = Buffer.concat(this.head);
    const tail = Buffer.concat(this.tail);
    if (this.dropped === 0) return Buffer.concat([head, tail]);
    const marker = Buffer.from(`\n…[log truncated: ${this.dropped} bytes omitted]…\n`, 'utf8');
    const result = Buffer.concat([head, marker, tail]);
    return result.length <= this.capBytes ? result : result.subarray(0, this.capBytes);
  }
}

/** The last `maxBytes` of a log as text (for the corrective prompt), cut on a character boundary. */
export function logTail(log: Buffer, maxBytes = 8 * 1024): string {
  let start = Math.max(0, log.length - maxBytes);
  while (start < log.length && ((log[start] ?? 0) & 0xc0) === 0x80) start++;
  return log.subarray(start).toString('utf8');
}

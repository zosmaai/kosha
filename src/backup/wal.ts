/**
 * WAL segment-name math for restore staging (Phase 8 / E1).
 * A segment filename is %08X timeline, %08X log id (high 32 bits of the LSN),
 * %08X segment number (low 32 bits >> 24). Pure — unit-tested.
 */

/** LSN ("hi/lo" hex, e.g. "0/16B6C40") -> its 24-char WAL segment name. */
export function walSegmentForLsn(lsn: string, timeline = 1): string {
  // pg_lsn prints "%X/%X" unpadded, so the low part is 7-8 hex digits.
  const m = /^([0-9A-Fa-f]+)\/([0-9A-Fa-f]{7,8})$/.exec(lsn.trim());
  if (!m) throw new Error(`invalid LSN "${lsn}" — expected hex "hi/lo" form like 0/16B6C40`);
  const hex = (n: bigint) => n.toString(16).toUpperCase().padStart(8, "0");
  return hex(BigInt(timeline)) + hex(BigInt("0x" + m[1])) + hex(BigInt("0x" + m[2]) >> 24n);
}

/** WAL names at or after the start segment (lexicographic == chronological within one timeline). */
export function stageableWalNames(names: string[], startSeg: string): string[] {
  return names.filter((n) => n >= startSeg).sort();
}

/** Next 24-char WAL segment name (increment the low 32 bits). */
export function nextWalName(name: string): string {
  if (!/^[0-9A-Fa-f]{24}$/.test(name)) throw new Error(`invalid WAL segment name "${name}"`);
  const lo = (BigInt(`0x${name.slice(16)}`) + 1n).toString(16).toUpperCase().padStart(8, "0");
  return `${name.slice(0, 16)}${lo}`;
}
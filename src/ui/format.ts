const UNIT = 1_000_000_000_000n;

export function formatMfc(value: string): string {
  if (!/^\d+$/.test(value)) return 'Invalid amount';
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0').replace(/0+$/, '');
  return `${whole.toString()}${fraction ? `.${fraction}` : ''} MFC`;
}

export function formatMfcExact(value: string): string {
  if (!/^\d+$/.test(value)) return 'Invalid amount';
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0');
  return `${whole}.${fraction} MFC`;
}

export function formatMfcBalance(value: string): { whole: string; fraction: string; exact: string } {
  if (!/^\d+$/.test(value)) return { whole: 'Invalid amount', fraction: '', exact: 'Invalid amount' };
  const units = BigInt(value);
  const whole = (units / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (units % UNIT).toString().padStart(12, '0').slice(0, 7);
  return { whole, fraction, exact: formatMfc(value) };
}

export function formatAsset(value: string, decimals: number, symbol: string): string {
  if (!/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return 'Unsupported asset';
  const units = BigInt(value);
  const base = 10n ** BigInt(decimals);
  const whole = (units / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = decimals ? (units % base).toString().padStart(decimals, '0').replace(/0+$/, '') : '';
  return `${whole.toString()}${fraction ? `.${fraction}` : ''}${symbol ? ` ${symbol}` : ''}`;
}

export function shortHash(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-8)}`;
}

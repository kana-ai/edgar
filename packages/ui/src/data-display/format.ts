const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const COMPACT_USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Whole cents to dollars, exact to the cent below $1,000 and short from there: 405 → "$4.05", 123456 → "$1.2K", 900719925474 → "$9B". */
export const formatCents = (cents: number): string => {
  const dollars = Math.round(cents) / 100;
  return Math.abs(dollars) < 1000 ? USD.format(dollars) : COMPACT_USD.format(dollars);
};

const pad = (n: number): string => String(n).padStart(2, '0');

/** Seconds to "36s", "2m 36s", "21m", "1h", "1h 02m"; seconds drop once an hour is reached. */
export const formatDuration = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total}s`;
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s === 0 ? `${m}m` : `${m}m ${pad(s)}s`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return m === 0 ? `${h}h` : `${h}h ${pad(m)}m`;
};

/** Added and removed line counts, with a true minus sign: "+118", "−12". */
export const formatAdded = (n: number): string => `+${n}`;
export const formatRemoved = (n: number): string => `−${n}`;

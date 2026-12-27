/**
 * Amounts typed by people: a comma works as the decimal separator ("1,5" = 1.5), as on many keyboards.
 * Thousands separators are never guessed: "1,000" or "1.000,5" is refused instead of becoming 1 or 1000.5,
 * because a wrong guess would send a different amount.
 */
export function normalizeAmountInput(value: string): string {
  const text = value.trim();
  if (!text.includes(',')) return text;
  if (text.includes('.') || (text.match(/,/g) || []).length > 1) {
    throw new Error('Use one decimal separator and no thousands separators, for example 1000.5 or 1000,5');
  }
  if (/^[1-9]\d{0,2},\d{3}$/.test(text)) {
    throw new Error(`Is this ${text.replace(',', '')} or ${text.replace(',', '.')}? Write it without a thousands separator, for example ${text.replace(',', '')} or ${text.replace(',', '.')}`);
  }
  return text.replace(',', '.');
}

// Pure local checks. Only a contracted issuer feed may classify real instruments.
const fail = (code, message) => ({ ok: false, code, message });
const digit = (part, weights) =>
  (10 - [...part].reduce((sum, value, i) => sum + Number(value) * Number(weights[i]), 0) % 10) % 10;

// Never fall back to a complete previous instrument after a rejected replacement.
// This is input formatting only. validateDebit still checks it before consent.
export function debitInput(method, value, previous) {
  const length = method === 'card' ? 16 : 22;
  const digits = value.replace(/[ -]/g, '');
  const numeric = /^[0-9]*$/.test(digits);
  const rejected = !numeric || digits.length > length;
  // Keep an extra digit visible so a single backspace can fix a typo.
  const displayed = numeric ? digits : (previous.length >= length ? '' : previous);
  return { displayed, rejected, length, complete: !rejected && displayed.length === length };
}

export function validateDebit(method, input, issuers = {}) {
  if (typeof input !== 'string' || /[^\d -]/.test(input))
    return fail('FORMAT', 'Usá solo números, espacios o guiones.');
  const number = input.replace(/[ -]/g, '');
  const last = number.slice(-4);
  if (method === 'account') {
    if (!/^\d{22}$/.test(number)) return fail('LENGTH', 'El CBU debe tener 22 números.');
    if (number.startsWith('000')) return fail('CVU', 'Necesitás un CBU bancario. No se acepta CVU.');
    if (digit(number.slice(0, 7), '7139713') !== +number[7] ||
        digit(number.slice(8, 21), '3971397139713') !== +number[21] || /^0+$/.test(number.slice(8)))
      return fail('CHECK', 'Revisá los números del CBU.');
    return { ok: true, label: 'CBU', last };
  }
  if (method !== 'card') return fail('METHOD', 'Elegí un medio de pago.');
  if (!/^\d{16}$/.test(number)) return fail('LENGTH', 'La tarjeta debe tener 16 números.');
  const first = Number(number.slice(0, 4));
  const brand = number.startsWith('4') ? 'Visa' :
    (/^5[1-5]/.test(number) || (first >= 2221 && first <= 2720)) ? 'Mastercard' : '';
  if (!brand) return fail('BRAND', 'Elegí una Visa o Mastercard de crédito bancaria.');
  const sum = [...number].reduce((total, n, i) => {
    const value = Number(n) * (i % 2 ? 1 : 2);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  if (sum % 10) return fail('CHECK', 'Revisá los números de la tarjeta.');
  const prefix = [number.slice(0, 8), number.slice(0, 6)].find(key => Object.hasOwn(issuers, key));
  const record = prefix && issuers[prefix];
  if (record?.type === 'debit') return fail('DEBIT', 'Es una tarjeta de débito. Podés usar el CBU de tu cuenta.');
  if (record?.type === 'prepaid') return fail('PREPAID', 'Las tarjetas prepagas no sirven para esta adhesión.');
  if (record?.bank === false) return fail('NONBANK', 'Necesitás una tarjeta emitida por un banco.');
  if (record?.type !== 'credit' || record.bank !== true || record.brand !== brand)
    return fail('UNKNOWN', 'No pudimos confirmar el tipo de tarjeta. Probá con un CBU bancario.');
  return { ok: true, label: brand + ' crédito', last };
}

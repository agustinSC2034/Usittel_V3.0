// Synthetic fixtures only. These assignments have no meaning outside this demo.
export const examples = {
  card: [
    ['Visa crédito', '4111111111111111'],
    ['Mastercard crédito', '5555555555554444'],
    ['Débito', '4000000100000001'],
    ['Prepaga', '4000000200000000'],
    ['No bancaria', '4000000300000009'],
    ['Sin identificar', '4000000400000008'],
    ['Número erróneo', '4111111111111112'],
  ],
  account: [
    ['CBU bancario', '2850001012345678901233'],
    ['CVU', '0000001712345678901233'],
    ['CBU erróneo', '2850001012345678901234'],
  ],
};
export const sampleIssuers = {
  41111111: { type: 'credit', bank: true, brand: 'Visa' },
  55555555: { type: 'credit', bank: true, brand: 'Mastercard' },
  40000001: { type: 'debit' },
  40000002: { type: 'prepaid' },
  40000003: { type: 'credit', bank: false },
};

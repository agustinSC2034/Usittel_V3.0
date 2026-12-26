import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
const source = name => import('data:text/javascript;base64,' +
  readFileSync(new URL('../js/' + name + '.js', import.meta.url)).toString('base64'));
const { validateDebit: check, debitInput } = await source('debit-validation');
const { examples, sampleIssuers } = await source('debit-examples');
for (const [key, codes] of Object.entries({
  card: ['OK', 'OK', 'DEBIT', 'PREPAID', 'NONBANK', 'UNKNOWN', 'CHECK'],
  account: ['OK', 'CVU', 'CHECK'],
})) {
  for (const [index, [label, sample]] of examples[key].entries()) {
    test(label, () => {
      const result = check(key, sample, sampleIssuers);
      assert.equal(result.ok ? 'OK' : result.code, codes[index]);
      assert.ok(!JSON.stringify(result).includes(sample));
    });
  }
}
test('Un BIN sin fuente, ambiguo o contradictorio nunca aprueba', () => {
  const credit = sampleIssuers[41111111];
  assert.equal(check('card', '4111 1111 1111 1111').code, 'UNKNOWN');
  assert.equal(check('card', '4111111111111111', {411111:credit,41111111:{type:'debit'}}).code, 'DEBIT');
  assert.equal(check('card', '4111111111111111', {411111:{...credit,brand:'Mastercard'}}).code, 'UNKNOWN');
  assert.equal(check('card', '2221000000000009', {222100:sampleIssuers[55555555]}).ok, true);
});
test('Formato, red y ambos bloques del CBU', () => {
  assert.equal(check('card', '1e22').code, 'FORMAT');
  assert.equal(check('card', '4111').code, 'LENGTH');
  assert.equal(check('card', '6011111111111117').code, 'BRAND');
  assert.equal(check('account', '28500011-12345678901233').code, 'CHECK');
  assert.equal(check('account', '28500010-12345678901233').ok, true);
  assert.equal(check('account', '0000000000000000000000').ok, false);
  assert.equal(check('account', '1').code, 'LENGTH');
});

const { createDebitDemo } = await source('debit-demo');
function simulate(method, demo) {
  const sample = examples[method][demo.exampleIndex(method)][1];
  return check(method, sample, sampleIssuers);
}
for (const [id, brand] of [['1', 'Visa'], ['5', 'Mastercard']]) {
  test('ID ' + id + ' · solo crédito o CBU con ejemplos válidos y resultado local', () => {
    const demo = createDebitDemo('?prueba=' + id);
    assert.equal(demo.id, id);
    assert.equal(demo.controls, false);
    assert.equal(demo.switchId(), id);
    const card = simulate('card', demo);
    assert.equal(card.label, brand + ' crédito');
    assert.equal(demo.submit(card, false), null);
    assert.equal(demo.submit(card, true), 'pending');
    assert.equal(demo.respond('rejected'), 'pending');
    demo.reset();
    const account = simulate('account', demo);
    assert.equal(account.label, 'CBU');
    assert.equal(demo.submit(account, true), 'pending');
  });
}
test('El laboratorio conserva por separado el estado de ambos ID y no permite duplicar una adhesión', () => {
  const demo = createDebitDemo('?validador=1&prueba=1');
  assert.equal(demo.controls, true);
  assert.equal(demo.submit(simulate('card', demo), true), 'pending');
  assert.equal(demo.switchId(), '5');
  assert.equal(demo.read(), null);
  assert.equal(demo.submit(simulate('account', demo), true), 'pending');
  assert.equal(demo.respond('rejected'), 'rejected');
  assert.equal(demo.switchId(), '1');
  assert.equal(demo.read(), 'pending');
  assert.equal(demo.respond('active'), 'active');
  assert.equal(demo.submit(simulate('card', demo), true), 'active');
  assert.equal(demo.switchId(), '5');
  assert.equal(demo.read(), 'rejected');
  demo.reset();
  assert.equal(demo.read(), null);
  demo.switchId();
  assert.equal(demo.read(), 'active');
});
test('El laboratorio no inicia un trámite con un medio inválido, sin validación o sin consentimiento', () => {
  const demo = createDebitDemo('?validador=1');
  assert.equal(demo.submit(null, true), null);
  assert.equal(demo.submit(simulate('card', demo), 'yes'), null);
  for (const method of ['card', 'account']) {
    for (const [, sample] of examples[method]) {
      const result = check(method, sample, sampleIssuers);
      if (!result.ok) assert.equal(demo.submit(result, true), null);
    }
  }
  assert.equal(demo.respond('active'), null);
});
test('Un ID arbitrario no selecciona otro contrato ni abre las herramientas de laboratorio', () => {
  const demo = createDebitDemo('?prueba=999&validador=true');
  assert.equal(demo.id, '1');
  assert.equal(demo.controls, false);
  assert.equal(demo.read(), null);
});

for (const method of ['account', 'card']) {
  test(method + ' mantiene Continuar sincronizado con el número visible', () => {
    const value = examples[method][0][1].replace(/[ -]/g, '');
    const entered = debitInput(method, value, '');
    assert.equal(entered.complete, true);
    for (const extra of ['7', 'a']) {
      const result = debitInput(method, value + extra, entered.displayed);
      assert.equal(result.displayed, extra === '7' ? value + extra : '');
      assert.equal(result.complete, false);
      assert.equal(result.rejected, true);
      assert.equal(check(method, result.displayed, sampleIssuers).ok, false);
    }
    const partial = value.slice(0, -1);
    assert.equal(debitInput(method, value + '2', partial).complete, false);
    assert.equal(debitInput(method, partial, value).complete, false);
    assert.equal(debitInput(method, value + '7', '').complete, false);
    assert.equal(debitInput(method, value.slice(0,4) + ' - ' + value.slice(4), '').displayed, value);
  });
}

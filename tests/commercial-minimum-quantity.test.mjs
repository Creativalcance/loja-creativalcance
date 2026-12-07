import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEffectiveMinimumOrderQuantity as minimum } from '../src/lib/commerce/minimum-order-quantity.ts';

test('legacy defaults and hamper exception remain unchanged', () => {
  assert.equal(minimum(1, 'standard'), 10);
  assert.equal(minimum(1, 'christmas_hamper_2026'), 1);
  assert.equal(minimum(25, 'standard'), 25);
});
test('explicit commercial minimum allows small orders without bypassing supplier', () => {
  assert.equal(minimum(1, 'standard', 1), 1);
  assert.equal(minimum(5, 'standard', 1), 5);
  assert.equal(minimum(25, 'standard', 1), 25);
  assert.equal(minimum(1, 'standard', 20), 20);
});
test('invalid overrides retain the safe default', () => {
  for (const value of [null, undefined, 0, -1, NaN, Infinity]) {
    assert.equal(minimum(1, 'standard', value), 10);
  }
  assert.equal(minimum(2.5, 'standard', 1), 3);
});

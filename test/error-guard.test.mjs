import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PlanValidationError, isPlanValidationError,
} from 'substrait/errors';
import { isPlanValidationError as fromRoot } from 'substrait';

test('isPlanValidationError matches the public class', () => {
  assert.equal(fromRoot, isPlanValidationError);
  const error = new PlanValidationError(
    [{ path: 'root', message: 'Unknown field' }],
  );
  assert.ok(isPlanValidationError(error));
  assert.equal(isPlanValidationError(new Error(error.message)), false);
  assert.equal(isPlanValidationError(null), false);
});

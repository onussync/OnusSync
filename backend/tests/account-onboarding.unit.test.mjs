import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  validateAcceptInvitationInput,
  validateCreateBusinessInput,
  validateInviteStaffInput,
} from '../dist/modules/account-onboarding/account-onboarding.validation.js';
import { generateOpaqueToken, hashToken } from '../dist/utils/tokens.js';

test('platform business input normalizes email and rejects caller-controlled role or tenant fields', () => {
  assert.deepEqual(
    validateCreateBusinessInput({ businessName: ' Northwind ', ownerName: ' Owner One ', ownerEmail: 'OWNER@EXAMPLE.TEST' }),
    { businessName: 'Northwind', ownerName: 'Owner One', ownerEmail: 'owner@example.test' },
  );
  assert.throws(() => validateCreateBusinessInput({
    businessName: 'Northwind', ownerName: 'Owner One', ownerEmail: 'owner@example.test', role: 'platform_admin',
  }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validateCreateBusinessInput({
    businessName: 'Northwind', ownerName: 'Owner One', ownerEmail: 'owner@example.test', businessId: 'foreign-business',
  }), { code: 'VALIDATION_ERROR' });
});

test('business owners can invite only the operator role and cannot select a tenant in the body', () => {
  assert.deepEqual(
    validateInviteStaffInput({ displayName: 'Operator', email: 'OPERATOR@EXAMPLE.TEST', role: 'operator' }),
    { displayName: 'Operator', email: 'operator@example.test', role: 'operator' },
  );
  for (const role of ['owner', 'platform_admin', 'admin', 'operator']) {
    if (role === 'operator') continue;
    assert.throws(() => validateInviteStaffInput({ displayName: 'Escalation', email: 'escalation@example.test', role }), { code: 'VALIDATION_ERROR' });
  }
  assert.throws(() => validateInviteStaffInput({ displayName: 'Operator', email: 'operator@example.test', role: 'operator', businessId: 'other-business' }), { code: 'VALIDATION_ERROR' });
});

test('invitation acceptance requires a sufficiently long password and opaque token', () => {
  assert.deepEqual(validateAcceptInvitationInput({ token: 't'.repeat(43), password: 'Twelve-Characters!' }), {
    token: 't'.repeat(43), password: 'Twelve-Characters!',
  });
  assert.throws(() => validateAcceptInvitationInput({ token: 'short', password: 'Twelve-Characters!' }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => validateAcceptInvitationInput({ token: 't'.repeat(43), password: 'short' }), { code: 'VALIDATION_ERROR' });
});

test('invitation tokens are random bearer secrets and storage values are one-way hashes', () => {
  const first = generateOpaqueToken();
  const second = generateOpaqueToken();
  assert.equal(first.length, 43);
  assert.notEqual(first, second);
  assert.match(hashToken(first), /^[a-f0-9]{64}$/);
  assert.notEqual(hashToken(first), first);
});

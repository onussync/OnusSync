// Step 12.03: consent context sent to the AI service. Verified only under the same conditions the
// tool executor enforces; strict contract validation; never a grant of authority.
import assert from 'node:assert/strict';
import { test } from 'node:test';

Object.assign(process.env, {
  NODE_ENV: 'test',
  AI_INTERNAL_AUTH_SECRET: 'test-internal-auth-secret-at-least-32-characters',
  DATABASE_URL: 'postgresql://test:example-password@127.0.0.1:5433/onussync',
});

const { verifiedConsentForAi } = await import('../dist/modules/conversations/conversations.service.js');
const { validateAiRespondRequest } = await import('../dist/integrations/ai/ai-contract.js');
const fixture = (await import('../../packages/ai-contract/respond-v1.fixture.json', { with: { type: 'json' } })).default;

test('consent is verified only when granted with consent text; scopes default to all', () => {
  assert.deepEqual(verifiedConsentForAi({ granted: true, consentText: 'I agree', scope: ['lead_capture'] }), { grantedScopes: ['lead_capture'] });
  assert.deepEqual(verifiedConsentForAi({ granted: true, consentText: 'I agree', scope: ['appointment_booking', 'appointment_booking'] }), { grantedScopes: ['appointment_booking'] });
  assert.deepEqual(verifiedConsentForAi({ granted: true, consentText: 'I agree' }), { grantedScopes: ['lead_capture', 'appointment_booking'] });

  // Missing, declined, or text-less consent is no consent (the executor would refuse it too).
  assert.equal(verifiedConsentForAi(undefined), null);
  assert.equal(verifiedConsentForAi({ granted: false, consentText: 'I agree', scope: ['lead_capture'] }), null);
  assert.equal(verifiedConsentForAi({ granted: true, scope: ['lead_capture'] }), null);
  assert.equal(verifiedConsentForAi({ granted: true, consentText: '   ', scope: ['lead_capture'] }), null);
});

test('the AI request contract accepts only well-formed consent context', () => {
  const base = { ...fixture.request, deadlineAtMs: Date.now() + 10_000 };
  assert.deepEqual(validateAiRespondRequest({ ...base, consent: { grantedScopes: ['lead_capture', 'lead_capture'] } }).consent, { grantedScopes: ['lead_capture'] });
  assert.equal(validateAiRespondRequest(base).consent, undefined);
  for (const consent of [{ grantedScopes: [] }, { grantedScopes: ['marketing'] }, { grantedScopes: ['lead_capture'], consentText: 'x' }, { granted: true }, 'yes']) {
    assert.throws(() => validateAiRespondRequest({ ...base, consent }), { code: 'AI_CONTRACT_VALIDATION_ERROR' }, JSON.stringify(consent));
  }
});

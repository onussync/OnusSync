import { env } from '../../config/env.js';
import type { InvitationDelivery } from './account-onboarding.types.js';

/** Sends through Resend's HTTPS API. Callers intentionally never persist or log inviteUrl. */
export async function sendAccountInvitationEmail(message: InvitationDelivery): Promise<boolean> {
  if (!env.accountInvitationEmailApiKey || !env.accountInvitationEmailFrom) return false;

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.accountInvitationEmailApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.accountInvitationEmailFrom,
      to: [message.email],
      subject: `You're invited to ${message.businessName} on OnusSync`,
      text: [
        `Hello ${message.displayName},`,
        '',
        `You have been invited to join ${message.businessName} on OnusSync.`,
        'Use this secure, single-use link to create your password and activate your account:',
        message.inviteUrl,
        '',
        'This invitation expires in 7 days. If you did not expect it, you can ignore this email.',
      ].join('\n'),
    }),
    signal: AbortSignal.timeout(10_000),
  });

  return response.ok;
}

import type { Request, Response } from 'express';
import { env } from '../../config/env.js';
import { parseCookies } from '../../utils/cookies.js';
import { HttpError } from '../../utils/http-error.js';
import {
  buildCsrfCookieOptions,
  buildSessionCookieOptions,
  clearAuthCookies,
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from './auth.constants.js';
import { getCurrentAuthContext, loginStaff, logoutStaff, registerCustomer, type LoginResult } from './auth.service.js';
import { validateLoginInput, validateRegisterInput } from './auth.validation.js';

function sendAuthSessionResponse(res: Response, statusCode: number, result: LoginResult): void {
  res.cookie(SESSION_COOKIE_NAME, result.sessionToken, buildSessionCookieOptions(env.authSessionTtlMs));
  res.cookie(CSRF_COOKIE_NAME, result.csrfToken, buildCsrfCookieOptions(env.authSessionTtlMs));

  res.status(statusCode).json({
    user: result.user,
    memberships: result.memberships,
    session: {
      expiresAt: result.expiresAt.toISOString(),
      csrfToken: result.csrfToken,
    },
  });
}

export async function handleLogin(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const { email, password } = validateLoginInput(req.body);
  const result = await loginStaff({
    email,
    password,
    clientIp: req.ip ?? 'unknown',
    requestId: req.requestId,
  });

  sendAuthSessionResponse(res, 200, result);
}

export async function handleRegister(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');
  const input = validateRegisterInput(req.body);
  const result = await registerCustomer(input);
  sendAuthSessionResponse(res, 201, result);
}

export async function handleLogout(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');

  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  await logoutStaff(req.auth.session.id);
  clearAuthCookies(res);
  res.status(200).json({ status: 'ok' });
}

export async function handleGetMe(req: Request, res: Response): Promise<void> {
  res.set('Cache-Control', 'no-store');

  if (!req.auth) {
    throw new HttpError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  const cookies = parseCookies(req.headers.cookie);
  const payload = await getCurrentAuthContext(req.auth, cookies[CSRF_COOKIE_NAME]);
  res.status(200).json(payload);
}


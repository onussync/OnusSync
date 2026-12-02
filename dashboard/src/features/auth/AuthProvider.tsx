import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ApiClientError,
  setCsrfToken,
  setUnauthorizedHandler,
} from '../../services/api/client';
import { fetchCurrentSession, loginStaff, logoutStaff, registerCustomer } from './api';
import { AuthContext } from './authContext';
import { getSessionCheckDelayMs, SESSION_EXPIRED_NOTICE } from './sessionExpiry';
import type {
  AuthContextPayload,
  AuthSessionMeta,
  AuthStatus,
  AuthenticatedUser,
  LoginInput,
  RegisterInput,
  UserMembershipSummary,
} from './types';

interface AuthState {
  status: AuthStatus;
  user: AuthenticatedUser | null;
  memberships: UserMembershipSummary[];
  session: AuthSessionMeta | null;
  sessionNotice: string | null;
  restoreError: string | null;
}

const UNAUTHENTICATED_STATE: AuthState = {
  status: 'unauthenticated',
  user: null,
  memberships: [],
  session: null,
  sessionNotice: null,
  restoreError: null,
};

function toAuthenticatedState(payload: AuthContextPayload): AuthState {
  return {
    status: 'authenticated',
    user: payload.user,
    memberships: payload.memberships,
    session: payload.session,
    sessionNotice: null,
    restoreError: null,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    ...UNAUTHENTICATED_STATE,
    status: 'loading',
  });

  const applyAuthenticatedPayload = useCallback((payload: AuthContextPayload) => {
    setCsrfToken(payload.session.csrfToken);
    setState(toAuthenticatedState(payload));
  }, []);

  const handleSessionRestoreError = useCallback((error: unknown, signal?: AbortSignal) => {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
      return;
    }

    setCsrfToken(null);

    if (error instanceof ApiClientError && error.status === 401) {
      setState(UNAUTHENTICATED_STATE);
      return;
    }

    const message =
      error instanceof ApiClientError
        ? error.message
        : 'Unable to verify your current session.';

    setState({
      ...UNAUTHENTICATED_STATE,
      restoreError: message,
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadSession() {
      try {
        const payload = await fetchCurrentSession(controller.signal);

        if (controller.signal.aborted) {
          return;
        }

        applyAuthenticatedPayload(payload);
      } catch (error) {
        handleSessionRestoreError(error, controller.signal);
      }
    }

    void loadSession();

    return () => {
      controller.abort();
    };
  }, [applyAuthenticatedPayload, handleSessionRestoreError]);

  // Ends an active session once (repeat calls are no-ops) and leaves a notice for the
  // sign-in page. ProtectedRoute then performs the single redirect to sign-in. Callers
  // only reach this for the current session (epoch-guarded 401s, aborted timers).
  const endExpiredSession = useCallback(() => {
    setCsrfToken(null);
    setState((previous) => {
      if (previous.status !== 'authenticated') {
        return previous;
      }

      return {
        ...UNAUTHENTICATED_STATE,
        sessionNotice: SESSION_EXPIRED_NOTICE,
      };
    });
  }, []);

  // Any API 401 during an active session (expired, revoked, or signed out elsewhere).
  useEffect(() => {
    setUnauthorizedHandler(endExpiredSession);

    return () => {
      setUnauthorizedHandler(null);
    };
  }, [endExpiredSession]);

  // Proactive expiry: when the session's absolute expiry passes, re-verify with the server
  // so an idle dashboard does not keep showing a session that no longer exists.
  const expiresAt = state.status === 'authenticated' ? state.session?.expiresAt ?? null : null;
  const checkedExpiryRef = useRef<string | null>(null);
  const [expiryCheckRound, setExpiryCheckRound] = useState(0);

  useEffect(() => {
    if (!expiresAt) {
      return undefined;
    }

    const delay = getSessionCheckDelayMs(
      expiresAt,
      Date.now(),
      checkedExpiryRef.current === expiresAt,
    );

    if (delay === null) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const payload = await fetchCurrentSession(controller.signal);

        if (controller.signal.aborted) {
          return;
        }

        if (payload.session.expiresAt === expiresAt) {
          // Server still accepts it (client clock ahead): check again later.
          checkedExpiryRef.current = expiresAt;
          setExpiryCheckRound((round) => round + 1);
          return;
        }

        applyAuthenticatedPayload(payload);
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }

        if (error instanceof ApiClientError && error.status === 401) {
          endExpiredSession();
          return;
        }

        // Network or server failure: keep the session; any API 401 still ends it.
        checkedExpiryRef.current = expiresAt;
        setExpiryCheckRound((round) => round + 1);
      }
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [expiresAt, expiryCheckRound, applyAuthenticatedPayload, endExpiredSession]);

  const login = useCallback(async (input: LoginInput) => {
    const payload = await loginStaff(input);
    applyAuthenticatedPayload(payload);
  }, [applyAuthenticatedPayload]);

  const register = useCallback(async (input: RegisterInput) => {
    const payload = await registerCustomer(input);
    applyAuthenticatedPayload(payload);
  }, [applyAuthenticatedPayload]);

  const logout = useCallback(async () => {
    try {
      await logoutStaff();
    } catch (error) {
      // Treat an already-expired server session (401) as signed out locally.
      if (!(error instanceof ApiClientError && error.status === 401)) {
        throw error;
      }
    } finally {
      setCsrfToken(null);
      setState(UNAUTHENTICATED_STATE);
    }
  }, []);

  const clearSessionNotice = useCallback(() => {
    setState((previous) =>
      previous.sessionNotice ? { ...previous, sessionNotice: null } : previous,
    );
  }, []);

  const handleManualRestore = useCallback(async () => {
    setState((previous) => ({
      ...previous,
      status: 'loading',
      restoreError: null,
    }));

    try {
      const payload = await fetchCurrentSession();
      applyAuthenticatedPayload(payload);
    } catch (error) {
      handleSessionRestoreError(error);
    }
  }, [applyAuthenticatedPayload, handleSessionRestoreError]);

  return (
    <AuthContext.Provider
      value={{
        ...state,
        clearSessionNotice,
        login,
        register,
        logout,
        restoreSession: handleManualRestore,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

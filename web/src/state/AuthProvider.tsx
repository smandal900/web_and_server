import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, setUnauthorizedHandler } from '../api/client';
import { getMe, login as apiLogin, logout as apiLogout } from '../api/core';
import type { User } from '../api/types';
import { useIdleLogout } from './useIdleLogout';

interface AuthValue {
  /** undefined while loading, null when nobody is logged in. */
  user: User | null | undefined;
  isLoading: boolean;
  isError: boolean;
  /** Why the question "who is logged in" failed (when isError). */
  error: unknown;
  isAdmin: boolean;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<unknown>;
  /** Says the user is active although nothing is touched (an upload is running). Only matters for a login made without "remember me". */
  markActive: () => void;
}
/** How often, and at most how long each time, the "who am I" question is repeated after a 429. */
const ME_MAX_RETRIES = 5;
const ME_MAX_WAIT_SECONDS = 30;
const AuthContext = createContext<AuthValue>(null!);
export const useAuth = () => useContext(AuthContext);

/** Who is logged in. The session itself is an HttpOnly cookie, so JavaScript never touches the token. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await getMe();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    // Over the server's request limit (429) is a short wait, not a failure: the page keeps its spinner and asks again after the
    // time the server named. Any other error shows at once (the guards offer "Try again").
    retry: (count, error) => error instanceof ApiError && error.status === 429 && count < ME_MAX_RETRIES,
    retryDelay: (_count, error) => Math.min((error instanceof ApiError && error.retryAfterSeconds) || 1, ME_MAX_WAIT_SECONDS) * 1000,
    staleTime: Infinity,
  });

  // Any 401 from any request means the session ended: forget the user and the guards redirect to login.
  useEffect(() => {
    setUnauthorizedHandler(() => qc.setQueryData(['me'], null));
    return () => {
      setUnauthorizedHandler();
    };
  }, [qc]);

  const login = useCallback(
    async (email: string, password: string, rememberMe = true) => {
      await apiLogin({ email, password, rememberMe });
      // A login that ended by itself (idle, revoked) is not cleared by logout(): drop what the closed pages of the last one cached,
      // so this login cannot show it. Queries a page is using right now (the login page's own config) stay.
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' && q.getObserversCount() === 0 });
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
    [qc],
  );

  const logout = useCallback(async () => {
    try {
      await apiLogout();
    } finally {
      // Not qc.clear(): it also removes the 'me' query that the guards are watching, so they would never see the null.
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' }); // drop every cached picture list of the previous user
      qc.getMutationCache().clear();
    }
  }, [qc]);

  // A login made without "remember me" ends after the server's session.idleMinutes (30) without activity.
  const markActive = useIdleLogout(!!me.data);

  const value = useMemo<AuthValue>(
    () => ({
      user: me.data,
      isLoading: me.isLoading,
      isError: me.isError,
      error: me.error,
      isAdmin: !!me.data?.isAdmin,
      login,
      logout,
      refresh: () => me.refetch(),
      markActive,
    }),
    [me.data, me.isLoading, me.isError, login, logout, me, markActive],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

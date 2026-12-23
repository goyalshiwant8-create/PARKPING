import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  api,
  getStoredToken,
  getStoredUser,
  isApiError,
  setStoredToken,
  setStoredUser,
  TOKEN_KEY,
} from '../lib/api';
import type { OwnerProfile } from '../lib/types';

interface AuthContextValue {
  token: string | null;
  user: OwnerProfile | null;
  loading: boolean;
  signIn: (token: string, user: OwnerProfile) => void;
  signOut: () => Promise<void>;
  refreshUser: () => Promise<OwnerProfile | null>;
  updateUser: (user: OwnerProfile) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<OwnerProfile | null>(() => getStoredUser());
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredToken()));

  const updateUser = useCallback((nextUser: OwnerProfile) => {
    setUser(nextUser);
    setStoredUser(nextUser);
  }, []);

  const signIn = useCallback((nextToken: string, nextUser: OwnerProfile) => {
    setStoredToken(nextToken);
    setStoredUser(nextUser);
    setToken(nextToken);
    setUser(nextUser);
    setLoading(false);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* Logging out locally must always succeed. */
    }
    setStoredToken(null);
    setStoredUser(null);
    setToken(null);
    setUser(null);
    setLoading(false);
  }, []);

  const refreshUser = useCallback(async (): Promise<OwnerProfile | null> => {
    try {
      const response = await api.me();
      updateUser(response.user);
      return response.user;
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        setStoredToken(null);
        setStoredUser(null);
        setToken(null);
        setUser(null);
      }
      return null;
    } finally {
      setLoading(false);
    }
  }, [updateUser]);

  // Validate the stored session once on mount / whenever the token changes.
  useEffect(() => {
    let cancelled = false;

    if (!token) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    (async () => {
      try {
        const response = await api.me();
        if (cancelled) return;
        setUser(response.user);
        setStoredUser(response.user);
      } catch (error) {
        if (cancelled) return;
        if (isApiError(error) && error.status === 401) {
          setStoredToken(null);
          setStoredUser(null);
          setToken(null);
          setUser(null);
        }
        // Network errors keep the cached profile so the dashboard can retry.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [token]);

  // Keep tabs in sync when one tab logs out.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== TOKEN_KEY) return;
      if (!event.newValue) {
        setToken(null);
        setUser(null);
        setStoredUser(null);
      } else {
        setToken(event.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const value = useMemo(
    () => ({ token, user, loading, signIn, signOut, refreshUser, updateUser }),
    [token, user, loading, signIn, signOut, refreshUser, updateUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  clearStoredToken,
  getStoredToken,
  storeToken,
  TOKEN_KEY,
} from "./api";
import { AuthContext, type AuthResponse, type AuthUser } from "./auth";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getStoredToken());
  // A stored token is not proof of a session: it has to survive one round trip
  // to /auth/me, which is also what catches a deactivated account.
  const [isLoading, setIsLoading] = useState<boolean>(() => getStoredToken() !== null);
  const queryClient = useQueryClient();

  const endSession = useCallback(() => {
    clearStoredToken();
    setToken(null);
    setUser(null);
    queryClient.clear();
  }, [queryClient]);

  useEffect(() => {
    if (!token) {
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const me = await api<{ user: AuthUser }>("/auth/me");
        if (cancelled) return;
        setUser(me.user);
      } catch (error) {
        if (cancelled) return;
        // An expired or revoked token is cleared; so is any failure to reach
        // /auth/me, because the alternative is showing a portal shell that
        // silently fails on every request behind it.
        if (error instanceof ApiError && error.status === 0) {
          setUser(null);
        } else {
          // A rejected token must not leave a signed-in shell behind: the user
          // would keep the old role's screens while every request went out
          // without a valid session.
          endSession();
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [endSession, token]);

  // The token is shared across every tab in this browser. Signing in or out in
  // another tab must therefore update this one too: otherwise a tab left on the
  // vendor inbox keeps its old `user` while every request starts carrying the
  // other account's token, and the backend answers the mismatch as a 403 that
  // looks like the vendor lost access.
  useEffect(() => {
    const adoptStoredToken = (nextToken: string | null) => {
      if (nextToken === token) return;
      if (!nextToken) {
        endSession();
        return;
      }
      // Drop the previous account's cached rows before asking /auth/me who the
      // new token belongs to.
      queryClient.clear();
      setUser(null);
      setIsLoading(true);
      setToken(nextToken);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== TOKEN_KEY) return;
      adoptStoredToken(event.newValue);
    };
    // `focus` and `pageshow` also catch a tab that was frozen or restored from
    // the back/forward cache while another tab changed the account.
    const onFocus = () => adoptStoredToken(getStoredToken());

    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onFocus);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onFocus);
    };
  }, [endSession, queryClient, token]);

  const setSession = useCallback(
    (auth: AuthResponse) => {
      storeToken(auth.token);
      setToken(auth.token);
      setUser(auth.user);
      setIsLoading(false);
    },
    [],
  );

  const login = useCallback(
    async (identifier: string, password: string) => {
      const auth = await api<AuthResponse>("/auth/login", {
        method: "POST",
        body: { identifier, password },
        anonymous: true,
      });
      setSession(auth);
      return auth.user;
    },
    [setSession],
  );

  const loginWithOtp = useCallback(
    async (email: string, code: string) => {
      const auth = await api<AuthResponse>("/auth/otp/verify", {
        method: "POST",
        body: { email, code },
        anonymous: true,
      });
      setSession(auth);
      return auth.user;
    },
    [setSession],
  );

  const logout = useCallback(() => {
    endSession();
  }, [endSession]);

  const value = useMemo(
    () => ({
      user,
      token,
      isAuthenticated: user !== null,
      isLoading,
      login,
      loginWithOtp,
      logout,
      setSession,
    }),
    [user, token, isLoading, login, loginWithOtp, logout, setSession],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}
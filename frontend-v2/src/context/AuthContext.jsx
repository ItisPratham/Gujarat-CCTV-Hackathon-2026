import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { api } from "../api.js";

const AuthCtx = createContext(null);

const RANK = { viewer: 1, operator: 2 };

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser(await api("/auth/me"));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const unauthorised = () => setUser(null);
    window.addEventListener("sentinel:unauthorised", unauthorised);
    return () => window.removeEventListener("sentinel:unauthorised", unauthorised);
  }, [refresh]);

  const login = useCallback(async (email, password) => {
    const signedIn = await api("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    setUser(signedIn);
    return signedIn;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(() => ({ user, loading, login, logout, refresh }), [user, loading, login, logout, refresh]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}

export function isSuperAdmin(user) {
  return user?.role === "super_admin";
}

export function isDepartmentAdmin(user) {
  return user?.role === "department_admin";
}

export function canAccessDepartment(user, department, clearance = "viewer") {
  if (!user || !department) return false;
  if (isSuperAdmin(user)) return true;
  const grant = user.grants?.find((item) => item.department === department);
  return Boolean(grant && RANK[grant.clearance] >= RANK[clearance]);
}

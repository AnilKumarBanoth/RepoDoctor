import "server-only";
import { cookies } from "next/headers";
import { getServerConfig } from "@/lib/config";
import { signPayload, verifySignedPayload } from "@/lib/security/crypto";
import type { UserSession } from "@/types/repodoctor";

const SESSION_COOKIE_NAME = "repodoctor_session";
const OAUTH_STATE_COOKIE_NAME = "repodoctor_oauth_state";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

export async function createUserSessionCookie(
  user: Omit<UserSession, "exp">
): Promise<void> {
  const { sessionSecret } = getServerConfig();
  const payload: UserSession = {
    ...user,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const signed = signPayload(payload, sessionSecret);

  const jar = await cookies();
  jar.set(SESSION_COOKIE_NAME, signed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function getCurrentSession(): Promise<UserSession | null> {
  const jar = await cookies();
  const raw = jar.get(SESSION_COOKIE_NAME)?.value;
  if (!raw) return null;

  const { sessionSecret } = getServerConfig();
  const decoded = verifySignedPayload<UserSession>(raw, sessionSecret);
  if (!decoded) return null;

  if (typeof decoded.exp !== "number" || decoded.exp < Math.floor(Date.now() / 1000)) {
    return null;
  }
  return decoded;
}

export async function clearUserSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE_NAME);
}

export async function setOAuthStateCookie(state: string): Promise<void> {
  const { sessionSecret } = getServerConfig();
  const signed = signPayload(
    { state, exp: Math.floor(Date.now() / 1000) + 600 },
    sessionSecret
  );
  const jar = await cookies();
  jar.set(OAUTH_STATE_COOKIE_NAME, signed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
}

export async function verifyAndClearOAuthStateCookie(state: string): Promise<boolean> {
  const jar = await cookies();
  const raw = jar.get(OAUTH_STATE_COOKIE_NAME)?.value;
  jar.delete(OAUTH_STATE_COOKIE_NAME);
  if (!raw) return false;

  const { sessionSecret } = getServerConfig();
  const decoded = verifySignedPayload<{ state: string; exp: number }>(raw, sessionSecret);
  if (!decoded) return false;
  if (decoded.exp < Math.floor(Date.now() / 1000)) return false;
  return decoded.state === state;
}

import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { setOAuthStateCookie } from "@/lib/auth/session";
import { getServerConfig, isGitHubOAuthConfigured } from "@/lib/config";

export const dynamic = "force-dynamic";

/**
 * Minimal GitHub OAuth scopes:
 * - read:user : read GitHub user ID, login, name, and avatar for session identity
 * - repo (or public_repo if GITHUB_PUBLIC_ONLY=true): list user repositories,
 *   clone selected repositories, push ai-fixes-<date> branch, and open Pull Requests
 */
export async function GET() {
  const cfg = getServerConfig();

  if (!isGitHubOAuthConfigured()) {
    return NextResponse.redirect(
      `${cfg.appUrl}/?authError=${encodeURIComponent(
        "GitHub OAuth is not configured. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to .env.local (or click 'Try demo' to explore without keys)."
      )}`
    );
  }

  const state = crypto.randomBytes(24).toString("hex");
  await setOAuthStateCookie(state);

  const scope = cfg.githubPublicOnly ? "read:user public_repo" : "read:user repo";
  const params = new URLSearchParams({
    client_id: cfg.githubClientId,
    redirect_uri: `${cfg.appUrl}/api/auth/github/callback`,
    scope,
    state,
  });

  return NextResponse.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
}

import { NextRequest, NextResponse } from "next/server";
import {
  createUserSessionCookie,
  verifyAndClearOAuthStateCookie,
} from "@/lib/auth/session";
import { getServerConfig } from "@/lib/config";
import { upsertUserWithEncryptedToken } from "@/lib/db/store";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = getServerConfig();
  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const errorParam = searchParams.get("error");

  if (errorParam) {
    return NextResponse.redirect(
      `${cfg.appUrl}/?authError=${encodeURIComponent(`GitHub OAuth denied: ${errorParam}`)}`
    );
  }

  if (!code || !state) {
    return NextResponse.redirect(
      `${cfg.appUrl}/?authError=${encodeURIComponent("Missing OAuth code or state parameter.")}`
    );
  }

  const validState = await verifyAndClearOAuthStateCookie(state);
  if (!validState) {
    return NextResponse.redirect(
      `${cfg.appUrl}/?authError=${encodeURIComponent("Invalid or expired OAuth state. Please try again.")}`
    );
  }

  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: cfg.githubClientId,
        client_secret: cfg.githubClientSecret,
        code,
        redirect_uri: `${cfg.appUrl}/api/auth/github/callback`,
      }),
      cache: "no-store",
    });

    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      error_description?: string;
      error?: string;
    };

    if (!tokenRes.ok || !tokenJson.access_token) {
      throw new Error(
        tokenJson.error_description || tokenJson.error || "Failed to exchange OAuth code."
      );
    }

    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "RepoDoctor",
      },
      cache: "no-store",
    });

    if (!userRes.ok) {
      throw new Error(`Failed to fetch GitHub profile (${userRes.status}).`);
    }

    const ghUser = (await userRes.json()) as {
      id: number;
      login: string;
      name: string | null;
      avatar_url: string | null;
    };

    const storedUser = await upsertUserWithEncryptedToken({
      githubId: ghUser.id,
      login: ghUser.login,
      name: ghUser.name,
      avatarUrl: ghUser.avatar_url,
      githubAccessToken: tokenJson.access_token,
    });

    await createUserSessionCookie({
      userId: storedUser.id,
      githubId: storedUser.githubId,
      login: storedUser.login,
      name: storedUser.name,
      avatarUrl: storedUser.avatarUrl,
    });

    return NextResponse.redirect(`${cfg.appUrl}/`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Authentication failed.";
    return NextResponse.redirect(
      `${cfg.appUrl}/?authError=${encodeURIComponent(msg)}`
    );
  }
}

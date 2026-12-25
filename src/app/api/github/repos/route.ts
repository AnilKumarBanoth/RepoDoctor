import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { getDecryptedGitHubTokenForUser } from "@/lib/db/store";
import { fetchAuthenticatedUserRepos } from "@/lib/github/client";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  if (session.isDemo) {
    return NextResponse.json({ repos: [] });
  }

  try {
    const token = await getDecryptedGitHubTokenForUser(session.userId);
    if (!token) {
      return NextResponse.json(
        { error: "GitHub token unavailable. Please sign in again." },
        { status: 401 }
      );
    }

    const repos = await fetchAuthenticatedUserRepos(token);
    return NextResponse.json({ repos });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load repositories.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import {
  getDecryptedGitHubTokenForUser,
  getScanWithIssuesForUser,
} from "@/lib/db/store";
import { createPullRequestForFixes } from "@/lib/github/pr-creator";

export const dynamic = "force-dynamic";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  const scan = await getScanWithIssuesForUser(id, session.userId);
  if (!scan) {
    return NextResponse.json({ error: "Scan not found." }, { status: 404 });
  }

  const acceptedIssues = (scan.issues || []).filter((i) => i.status === "accepted");
  const githubToken = scan.isDemo
    ? null
    : await getDecryptedGitHubTokenForUser(session.userId);

  try {
    const pullRequest = await createPullRequestForFixes({
      scan,
      acceptedIssues,
      githubToken,
    });
    return NextResponse.json({ pullRequest }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create Pull Request.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

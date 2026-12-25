import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { runScanPipeline } from "@/lib/analyzer/pipeline";
import { getCurrentSession } from "@/lib/auth/session";
import { getServerConfig } from "@/lib/config";
import {
  createScanRecord,
  getDecryptedGitHubTokenForUser,
  listScansForUser,
} from "@/lib/db/store";
import { fetchGitHubRepoMetadata } from "@/lib/github/client";
import { enforceUserScanRateLimit } from "@/lib/security/rate-limit";
import {
  sanitizeBranchName,
  validateGitHubRepoUrl,
  validateRepoSizeKb,
} from "@/lib/security/validation";

export const dynamic = "force-dynamic";

const CreateScanBodySchema = z.object({
  repoUrl: z.string().min(1),
  branch: z.string().optional(),
});

export async function GET() {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  try {
    const scans = await listScansForUser(session.userId, 25);
    return NextResponse.json({ scans });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load scan history.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: z.infer<typeof CreateScanBodySchema>;
  try {
    const json = await request.json();
    body = CreateScanBodySchema.parse(json);
  } catch {
    return NextResponse.json(
      { error: "Invalid request body. Provide a valid GitHub repoUrl." },
      { status: 400 }
    );
  }

  let parsedRepo;
  try {
    parsedRepo = validateGitHubRepoUrl(body.repoUrl);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid GitHub URL." },
      { status: 400 }
    );
  }

  const rateLimit = await enforceUserScanRateLimit(session.userId);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error: `Rate limit exceeded (${rateLimit.limit} scans/hour). Please try again later.`,
        rateLimit,
      },
      { status: 429 }
    );
  }

  const cfg = getServerConfig();
  const githubToken = session.isDemo
    ? null
    : await getDecryptedGitHubTokenForUser(session.userId);

  let metadata;
  try {
    metadata = await fetchGitHubRepoMetadata(
      parsedRepo.owner,
      parsedRepo.repo,
      githubToken
    );
    validateRepoSizeKb(metadata.sizeKb, cfg.maxRepoSizeMb);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unable to verify GitHub repository.";
    const status = message.includes("limit") ? 413 : 400;
    return NextResponse.json({ error: message }, { status });
  }

  let targetBranch = metadata.defaultBranch;
  if (body.branch) {
    try {
      targetBranch = sanitizeBranchName(body.branch);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid branch name." },
        { status: 400 }
      );
    }
  }

  const scan = await createScanRecord({
    userId: session.userId,
    repoFullName: parsedRepo.fullName,
    repoUrl: parsedRepo.canonicalUrl,
    defaultBranch: targetBranch,
    sandboxMode: cfg.sandboxMode,
  });

  // Launch scan pipeline asynchronously; client polls GET /api/scans/[id]
  void runScanPipeline({
    scanId: scan.id,
    repoFullName: parsedRepo.fullName,
    repoUrl: parsedRepo.canonicalUrl,
    defaultBranch: targetBranch,
    githubToken: metadata.private ? githubToken : githubToken,
  });

  return NextResponse.json({ scan, rateLimit }, { status: 202 });
}

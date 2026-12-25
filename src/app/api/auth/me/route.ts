import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import {
  getServerConfig,
  isGitHubOAuthConfigured,
  isSupabaseConfigured,
  isWorkerConfigured,
} from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  const cfg = getServerConfig();

  return NextResponse.json({
    user: session
      ? {
          id: session.userId,
          githubId: session.githubId,
          login: session.login,
          name: session.name,
          avatarUrl: session.avatarUrl,
          isDemo: Boolean(session.isDemo),
        }
      : null,
    capabilities: {
      githubOAuthConfigured: isGitHubOAuthConfigured(),
      supabaseConfigured: isSupabaseConfigured(),
      claudeConfigured: Boolean(cfg.anthropicApiKey),
      workerConfigured: isWorkerConfigured(),
      sandboxMode: cfg.sandboxMode,
      maxRepoSizeMb: cfg.maxRepoSizeMb,
      scanRateLimitPerHour: cfg.scanRateLimitPerHour,
    },
  });
}

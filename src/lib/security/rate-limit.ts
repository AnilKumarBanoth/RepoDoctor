import "server-only";
import { getServerConfig } from "@/lib/config";
import { countRecentScansByUser, recordScanRateLimitEvent } from "@/lib/db/store";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
}

export async function enforceUserScanRateLimit(userId: string): Promise<RateLimitResult> {
  const { scanRateLimitPerHour } = getServerConfig();
  const windowMs = 60 * 60 * 1000;
  const sinceIso = new Date(Date.now() - windowMs).toISOString();

  const recentCount = await countRecentScansByUser(userId, sinceIso);
  if (recentCount >= scanRateLimitPerHour) {
    return {
      allowed: false,
      limit: scanRateLimitPerHour,
      remaining: 0,
      resetSeconds: 3600,
    };
  }

  await recordScanRateLimitEvent(userId);
  return {
    allowed: true,
    limit: scanRateLimitPerHour,
    remaining: Math.max(0, scanRateLimitPerHour - recentCount - 1),
    resetSeconds: 3600,
  };
}

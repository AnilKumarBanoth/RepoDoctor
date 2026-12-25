import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function getOrCreateDevSecrets(): { sessionSecret: string; encryptionKey: string } {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Missing required security environment variables (SESSION_SECRET / TOKEN_ENCRYPTION_KEY) in production."
    );
  }

  const devDir = path.join(/*turbopackIgnore: true*/ process.cwd(), ".repodoctor-data");
  const devFile = path.join(devDir, ".dev-keys.json");

  if (fs.existsSync(devFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(devFile, "utf8")) as {
        sessionSecret?: string;
        encryptionKey?: string;
      };
      if (raw.sessionSecret && raw.encryptionKey) {
        return {
          sessionSecret: raw.sessionSecret,
          encryptionKey: raw.encryptionKey,
        };
      }
    } catch {
      // Regenerate below if corrupted
    }
  }

  fs.mkdirSync(devDir, { recursive: true });
  const generated = {
    sessionSecret: crypto.randomBytes(32).toString("hex"),
    encryptionKey: crypto.randomBytes(32).toString("hex"),
  };
  fs.writeFileSync(devFile, JSON.stringify(generated, null, 2), { mode: 0o600 });
  console.warn(
    "[RepoDoctor] Generated ephemeral dev secrets in .repodoctor-data/.dev-keys.json. Set SESSION_SECRET and TOKEN_ENCRYPTION_KEY in .env.local for persistent/production use."
  );
  return generated;
}

let cachedDevSecrets: { sessionSecret: string; encryptionKey: string } | null = null;
function devSecrets() {
  if (!cachedDevSecrets) {
    cachedDevSecrets = getOrCreateDevSecrets();
  }
  return cachedDevSecrets;
}

export function getServerConfig() {
  const sessionSecret = process.env.SESSION_SECRET || devSecrets().sessionSecret;
  const tokenEncryptionKey = process.env.TOKEN_ENCRYPTION_KEY || devSecrets().encryptionKey;

  const maxRepoSizeMb = Number(process.env.MAX_REPO_SIZE_MB || "50");
  const scanRateLimitPerHour = Number(process.env.SCAN_RATE_LIMIT_PER_HOUR || "10");
  const sandboxTimeoutMs = Number(process.env.SANDBOX_TIMEOUT_MS || "90000");

  return {
    appUrl: (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, ""),
    githubClientId: process.env.GITHUB_CLIENT_ID || "",
    githubClientSecret: process.env.GITHUB_CLIENT_SECRET || "",
    githubPublicOnly: process.env.GITHUB_PUBLIC_ONLY === "true",
    sessionSecret,
    tokenEncryptionKey,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
    anthropicModel: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-20250514",
    supabaseUrl: process.env.SUPABASE_URL || "",
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
    workerUrl: (process.env.WORKER_URL || "").replace(/\/+$/, ""),
    workerSharedSecret: process.env.WORKER_SHARED_SECRET || "",
    sandboxMode: (process.env.SANDBOX_MODE || "docker") as "docker" | "local-static",
    sandboxImage: process.env.SANDBOX_IMAGE || "repodoctor-sandbox:latest",
    sandboxTimeoutMs: Number.isFinite(sandboxTimeoutMs) ? Math.max(10_000, sandboxTimeoutMs) : 90_000,
    maxRepoSizeMb: Number.isFinite(maxRepoSizeMb) ? Math.max(1, Math.min(250, maxRepoSizeMb)) : 50,
    scanRateLimitPerHour: Number.isFinite(scanRateLimitPerHour) ? Math.max(1, scanRateLimitPerHour) : 10,
  };
}

export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function isGitHubOAuthConfigured(): boolean {
  return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
}

export function isWorkerConfigured(): boolean {
  return Boolean(process.env.WORKER_URL && process.env.WORKER_SHARED_SECRET);
}

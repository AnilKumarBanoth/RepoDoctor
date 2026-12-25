import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getServerConfig, isSupabaseConfigured } from "@/lib/config";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import type {
  DependencyGraph,
  Issue,
  IssueStatus,
  PullRequestRecord,
  ScanRecord,
  ScanStatus,
  StaticToolReport,
  StoredUser,
  TestRunRecord,
} from "@/types/repodoctor";

interface LocalStoreData {
  users: StoredUser[];
  scans: ScanRecord[];
  issues: Issue[];
  dependencyGraphs: Record<string, DependencyGraph>;
  testRuns: TestRunRecord[];
  pullRequests: PullRequestRecord[];
  rateLimits: { id: string; userId: string; action: string; createdAt: string }[];
}

let supabaseClient: SupabaseClient | null = null;
function getSupabase(): SupabaseClient {
  if (!supabaseClient) {
    const { supabaseUrl, supabaseServiceRoleKey } = getServerConfig();
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      throw new Error("Supabase is not configured.");
    }
    supabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

const LOCAL_STORE_PATH = path.join(
  /*turbopackIgnore: true*/ process.cwd(),
  ".repodoctor-data",
  "store.json"
);

function ensureLocalStoreAllowed() {
  if (process.env.NODE_ENV === "production" && !isSupabaseConfigured()) {
    throw new Error(
      "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured in production."
    );
  }
}

function readLocalStore(): LocalStoreData {
  ensureLocalStoreAllowed();
  if (!fs.existsSync(LOCAL_STORE_PATH)) {
    return {
      users: [],
      scans: [],
      issues: [],
      dependencyGraphs: {},
      testRuns: [],
      pullRequests: [],
      rateLimits: [],
    };
  }
  try {
    const parsed = JSON.parse(
      fs.readFileSync(LOCAL_STORE_PATH, "utf8")
    ) as Partial<LocalStoreData>;
    return {
      users: parsed.users || [],
      scans: parsed.scans || [],
      issues: parsed.issues || [],
      dependencyGraphs: parsed.dependencyGraphs || {},
      testRuns: parsed.testRuns || [],
      pullRequests: parsed.pullRequests || [],
      rateLimits: parsed.rateLimits || [],
    };
  } catch {
    return {
      users: [],
      scans: [],
      issues: [],
      dependencyGraphs: {},
      testRuns: [],
      pullRequests: [],
      rateLimits: [],
    };
  }
}

function writeLocalStore(data: LocalStoreData): void {
  ensureLocalStoreAllowed();
  fs.mkdirSync(path.dirname(LOCAL_STORE_PATH), { recursive: true });
  fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(data, null, 2), { mode: 0o600 });
}

export async function upsertUserWithEncryptedToken(params: {
  githubId: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  githubAccessToken: string;
}): Promise<StoredUser> {
  const { tokenEncryptionKey } = getServerConfig();
  const encryptedGithubToken = encryptSecret(params.githubAccessToken, tokenEncryptionKey);
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_users")
      .upsert(
        {
          github_id: params.githubId,
          login: params.login,
          name: params.name,
          avatar_url: params.avatarUrl,
          encrypted_github_token: encryptedGithubToken,
          updated_at: now,
        },
        { onConflict: "github_id" }
      )
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to persist user: ${error?.message || "unknown error"}`);
    }
    return mapUserRow(data);
  }

  const store = readLocalStore();
  const existingIdx = store.users.findIndex((u) => u.githubId === params.githubId);
  if (existingIdx >= 0) {
    const updated: StoredUser = {
      ...store.users[existingIdx],
      login: params.login,
      name: params.name,
      avatarUrl: params.avatarUrl,
      encryptedGithubToken,
      updatedAt: now,
    };
    store.users[existingIdx] = updated;
    writeLocalStore(store);
    return updated;
  }

  const created: StoredUser = {
    id: crypto.randomUUID(),
    githubId: params.githubId,
    login: params.login,
    name: params.name,
    avatarUrl: params.avatarUrl,
    encryptedGithubToken,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(created);
  writeLocalStore(store);
  return created;
}

export async function getDecryptedGitHubTokenForUser(userId: string): Promise<string | null> {
  const { tokenEncryptionKey } = getServerConfig();

  let encrypted: string | null = null;
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_users")
      .select("encrypted_github_token")
      .eq("id", userId)
      .single();

    if (error || !data) return null;
    encrypted = data.encrypted_github_token as string;
  } else {
    const store = readLocalStore();
    const user = store.users.find((u) => u.id === userId);
    encrypted = user?.encryptedGithubToken || null;
  }

  if (!encrypted) return null;
  return decryptSecret(encrypted, tokenEncryptionKey);
}

export async function createScanRecord(params: {
  userId: string;
  repoFullName: string;
  repoUrl: string;
  defaultBranch: string;
  sandboxMode: string;
  isDemo?: boolean;
}): Promise<ScanRecord> {
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_scans")
      .insert({
        user_id: params.userId,
        repo_full_name: params.repoFullName,
        repo_url: params.repoUrl,
        default_branch: params.defaultBranch,
        status: "queued",
        sandbox_mode: params.sandboxMode,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to create scan: ${error?.message || "unknown error"}`);
    }
    return mapScanRow(data);
  }

  const store = readLocalStore();
  const scan: ScanRecord = {
    id: crypto.randomUUID(),
    userId: params.userId,
    repoFullName: params.repoFullName,
    repoUrl: params.repoUrl,
    defaultBranch: params.defaultBranch,
    commitSha: null,
    status: "queued",
    isDemo: params.isDemo ?? false,
    detectedLanguages: [],
    detectedFrameworks: [],
    toolReports: [],
    summary: null,
    errorMessage: null,
    sandboxMode: params.sandboxMode,
    durationMs: null,
    createdAt: now,
    updatedAt: now,
  };
  store.scans.push(scan);
  writeLocalStore(store);
  return scan;
}

export async function saveDemoScanBundle(
  scan: ScanRecord,
  issues: Issue[]
): Promise<ScanRecord> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data: insertedScan, error: scanErr } = await sb
      .from("rd_scans")
      .insert({
        user_id: scan.userId,
        repo_full_name: scan.repoFullName,
        repo_url: scan.repoUrl,
        default_branch: scan.defaultBranch,
        commit_sha: scan.commitSha,
        status: scan.status,
        detected_languages: scan.detectedLanguages,
        detected_frameworks: scan.detectedFrameworks,
        tool_reports: scan.toolReports,
        summary: scan.summary,
        sandbox_mode: "demo",
        duration_ms: scan.durationMs,
        created_at: scan.createdAt,
        updated_at: scan.updatedAt,
      })
      .select("*")
      .single();

    if (scanErr || !insertedScan) {
      throw new Error(`Failed to save demo scan: ${scanErr?.message || "unknown"}`);
    }

    const realScanId = String(insertedScan.id);
    const savedIssues = await insertScanIssues(
      realScanId,
      issues.map((i) => ({
        filePath: i.filePath,
        lineNumber: i.lineNumber,
        severity: i.severity,
        category: i.category,
        source: i.source,
        title: i.title,
        explanation: i.explanation,
        suggestedDiff: i.suggestedDiff,
        ruleId: i.ruleId,
        status: i.status,
      }))
    );

    if (scan.dependencyGraph) {
      await saveDependencyGraph(realScanId, scan.dependencyGraph);
    }

    return {
      ...mapScanRow(insertedScan),
      isDemo: true,
      issues: savedIssues,
      dependencyGraph: scan.dependencyGraph ?? null,
    };
  }

  const store = readLocalStore();
  store.scans.push(scan);
  store.issues.push(...issues);
  if (scan.dependencyGraph) {
    store.dependencyGraphs[scan.id] = scan.dependencyGraph;
  }
  writeLocalStore(store);
  return { ...scan, issues };
}

export async function updateScanRecord(
  scanId: string,
  patch: Partial<{
    status: ScanStatus;
    commitSha: string | null;
    detectedLanguages: string[];
    detectedFrameworks: string[];
    toolReports: StaticToolReport[];
    summary: string | null;
    errorMessage: string | null;
    durationMs: number | null;
  }>
): Promise<void> {
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const rowPatch: Record<string, unknown> = { updated_at: now };
    if (patch.status !== undefined) rowPatch.status = patch.status;
    if (patch.commitSha !== undefined) rowPatch.commit_sha = patch.commitSha;
    if (patch.detectedLanguages !== undefined) rowPatch.detected_languages = patch.detectedLanguages;
    if (patch.detectedFrameworks !== undefined) rowPatch.detected_frameworks = patch.detectedFrameworks;
    if (patch.toolReports !== undefined) rowPatch.tool_reports = patch.toolReports;
    if (patch.summary !== undefined) rowPatch.summary = patch.summary;
    if (patch.errorMessage !== undefined) rowPatch.error_message = patch.errorMessage;
    if (patch.durationMs !== undefined) rowPatch.duration_ms = patch.durationMs;

    const { error } = await sb.from("rd_scans").update(rowPatch).eq("id", scanId);
    if (error) {
      throw new Error(`Failed to update scan: ${error.message}`);
    }
    return;
  }

  const store = readLocalStore();
  const idx = store.scans.findIndex((s) => s.id === scanId);
  if (idx >= 0) {
    store.scans[idx] = {
      ...store.scans[idx],
      ...patch,
      updatedAt: now,
    };
    writeLocalStore(store);
  }
}

export async function insertScanIssues(
  scanId: string,
  issues: Omit<Issue, "id" | "scanId" | "createdAt">[]
): Promise<Issue[]> {
  if (issues.length === 0) return [];
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const rows = issues.map((issue) => ({
      scan_id: scanId,
      file_path: issue.filePath,
      line_number: issue.lineNumber,
      severity: issue.severity,
      category: issue.category,
      source: issue.source,
      title: issue.title,
      explanation: issue.explanation,
      suggested_diff: issue.suggestedDiff,
      rule_id: issue.ruleId ?? null,
      status: issue.status,
      created_at: now,
    }));

    const { data, error } = await sb.from("rd_issues").insert(rows).select("*");
    if (error || !data) {
      throw new Error(`Failed to save scan issues: ${error?.message || "unknown error"}`);
    }
    return data.map(mapIssueRow);
  }

  const store = readLocalStore();
  const created: Issue[] = issues.map((issue) => ({
    ...issue,
    id: crypto.randomUUID(),
    scanId,
    createdAt: now,
  }));
  store.issues.push(...created);
  writeLocalStore(store);
  return created;
}

export async function saveDependencyGraph(
  scanId: string,
  graph: DependencyGraph
): Promise<void> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { error } = await sb.from("rd_dependency_graphs").upsert(
      {
        scan_id: scanId,
        nodes: graph.nodes,
        links: {
          items: graph.links,
          groupedByFolder: graph.groupedByFolder,
          totalFilesScanned: graph.totalFilesScanned,
        },
      },
      { onConflict: "scan_id" }
    );
    if (error) {
      throw new Error(`Failed to save dependency graph: ${error.message}`);
    }
    return;
  }

  const store = readLocalStore();
  store.dependencyGraphs[scanId] = graph;
  writeLocalStore(store);
}

export async function saveTestRunRecord(run: TestRunRecord): Promise<TestRunRecord> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_test_runs")
      .insert({
        id: run.id,
        scan_id: run.scanId,
        status: run.status,
        generated_tests: run.generatedTests,
        logs: run.logs,
        results: { command: run.command, items: run.results },
        created_at: run.createdAt,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to save test run: ${error?.message || "unknown"}`);
    }
    return mapTestRunRow(data);
  }

  const store = readLocalStore();
  store.testRuns.push(run);
  writeLocalStore(store);
  return run;
}

export async function savePullRequestRecord(
  pr: PullRequestRecord
): Promise<PullRequestRecord> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_pull_requests")
      .insert({
        id: pr.id,
        scan_id: pr.scanId,
        branch_name: pr.branchName,
        pr_number: pr.prNumber,
        pr_url: pr.prUrl,
        commit_sha: pr.commitSha,
        created_at: pr.createdAt,
      })
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to save pull request: ${error?.message || "unknown"}`);
    }
    return {
      ...mapPullRequestRow(data),
      summary: pr.summary,
    };
  }

  const store = readLocalStore();
  store.pullRequests.push(pr);
  writeLocalStore(store);
  return pr;
}

export async function getScanWithIssuesForUser(
  scanId: string,
  userId: string
): Promise<ScanRecord | null> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data: scanData, error: scanErr } = await sb
      .from("rd_scans")
      .select("*")
      .eq("id", scanId)
      .eq("user_id", userId)
      .single();

    if (scanErr || !scanData) return null;

    const [{ data: issueRows }, { data: graphRow }, { data: testRows }, { data: prRows }] =
      await Promise.all([
        sb
          .from("rd_issues")
          .select("*")
          .eq("scan_id", scanId)
          .order("created_at", { ascending: true }),
        sb.from("rd_dependency_graphs").select("*").eq("scan_id", scanId).maybeSingle(),
        sb
          .from("rd_test_runs")
          .select("*")
          .eq("scan_id", scanId)
          .order("created_at", { ascending: false })
          .limit(1),
        sb
          .from("rd_pull_requests")
          .select("*")
          .eq("scan_id", scanId)
          .order("created_at", { ascending: false })
          .limit(1),
      ]);

    const scan = mapScanRow(scanData);
    scan.issues = (issueRows || []).map(mapIssueRow);
    scan.dependencyGraph = graphRow ? mapGraphRow(graphRow) : null;
    scan.latestTestRun = testRows && testRows[0] ? mapTestRunRow(testRows[0]) : null;
    scan.pullRequest = prRows && prRows[0] ? mapPullRequestRow(prRows[0]) : null;
    return scan;
  }

  const store = readLocalStore();
  const scan = store.scans.find((s) => s.id === scanId && s.userId === userId);
  if (!scan) return null;

  const issues = store.issues.filter((i) => i.scanId === scanId);
  const dependencyGraph = store.dependencyGraphs[scanId] ?? null;
  const latestTestRun =
    store.testRuns
      .filter((t) => t.scanId === scanId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  const pullRequest =
    store.pullRequests
      .filter((p) => p.scanId === scanId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;

  return {
    ...scan,
    issues,
    dependencyGraph,
    latestTestRun,
    pullRequest,
  };
}

export async function listScansForUser(userId: string, limit = 20): Promise<ScanRecord[]> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("rd_scans")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Failed to list scans: ${error.message}`);
    }
    return (data || []).map(mapScanRow);
  }

  const store = readLocalStore();
  return store.scans
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

export async function updateIssueStatusForUser(params: {
  scanId: string;
  issueId: string;
  userId: string;
  status: IssueStatus;
}): Promise<Issue | null> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { data: scanData } = await sb
      .from("rd_scans")
      .select("id")
      .eq("id", params.scanId)
      .eq("user_id", params.userId)
      .single();

    if (!scanData) return null;

    const { data, error } = await sb
      .from("rd_issues")
      .update({ status: params.status })
      .eq("id", params.issueId)
      .eq("scan_id", params.scanId)
      .select("*")
      .single();

    if (error || !data) return null;
    return mapIssueRow(data);
  }

  const store = readLocalStore();
  const scan = store.scans.find((s) => s.id === params.scanId && s.userId === params.userId);
  if (!scan) return null;

  const idx = store.issues.findIndex(
    (i) => i.id === params.issueId && i.scanId === params.scanId
  );
  if (idx < 0) return null;

  store.issues[idx] = { ...store.issues[idx], status: params.status };
  writeLocalStore(store);
  return store.issues[idx];
}

export async function countRecentScansByUser(userId: string, sinceIso: string): Promise<number> {
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { count, error } = await sb
      .from("rd_rate_limits")
      .select("*", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("action", "scan")
      .gte("created_at", sinceIso);

    if (error) {
      throw new Error(`Rate limit check failed: ${error.message}`);
    }
    return count ?? 0;
  }

  const store = readLocalStore();
  return store.rateLimits.filter(
    (r) => r.userId === userId && r.action === "scan" && r.createdAt >= sinceIso
  ).length;
}

export async function recordScanRateLimitEvent(userId: string): Promise<void> {
  const now = new Date().toISOString();
  if (isSupabaseConfigured()) {
    const sb = getSupabase();
    const { error } = await sb.from("rd_rate_limits").insert({
      user_id: userId,
      action: "scan",
      created_at: now,
    });
    if (error) {
      throw new Error(`Failed to record rate limit event: ${error.message}`);
    }
    return;
  }

  const store = readLocalStore();
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  store.rateLimits = store.rateLimits.filter((r) => r.createdAt >= cutoff);
  store.rateLimits.push({
    id: crypto.randomUUID(),
    userId,
    action: "scan",
    createdAt: now,
  });
  writeLocalStore(store);
}

function mapUserRow(row: Record<string, unknown>): StoredUser {
  return {
    id: String(row.id),
    githubId: Number(row.github_id),
    login: String(row.login),
    name: row.name ? String(row.name) : null,
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    encryptedGithubToken: String(row.encrypted_github_token),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapScanRow(row: Record<string, unknown>): ScanRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    repoFullName: String(row.repo_full_name),
    repoUrl: String(row.repo_url),
    defaultBranch: String(row.default_branch),
    commitSha: row.commit_sha ? String(row.commit_sha) : null,
    status: row.status as ScanStatus,
    isDemo: String(row.sandbox_mode || "") === "demo",
    detectedLanguages: Array.isArray(row.detected_languages)
      ? (row.detected_languages as string[])
      : [],
    detectedFrameworks: Array.isArray(row.detected_frameworks)
      ? (row.detected_frameworks as string[])
      : [],
    toolReports: Array.isArray(row.tool_reports)
      ? (row.tool_reports as StaticToolReport[])
      : [],
    summary: row.summary ? String(row.summary) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    sandboxMode: String(row.sandbox_mode || "docker"),
    durationMs: typeof row.duration_ms === "number" ? row.duration_ms : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapIssueRow(row: Record<string, unknown>): Issue {
  return {
    id: String(row.id),
    scanId: String(row.scan_id),
    filePath: String(row.file_path),
    lineNumber: Number(row.line_number || 1),
    severity: row.severity as Issue["severity"],
    category: (row.category || "bug") as Issue["category"],
    source: row.source as Issue["source"],
    title: String(row.title),
    explanation: String(row.explanation),
    suggestedDiff: String(row.suggested_diff || ""),
    ruleId: row.rule_id ? String(row.rule_id) : null,
    status: (row.status || "pending") as IssueStatus,
    createdAt: String(row.created_at),
  };
}

function mapGraphRow(row: Record<string, unknown>): DependencyGraph {
  const rawLinks = row.links as
    | DependencyGraph["links"]
    | { items?: DependencyGraph["links"]; groupedByFolder?: boolean; totalFilesScanned?: number };

  if (Array.isArray(rawLinks)) {
    return {
      nodes: (row.nodes as DependencyGraph["nodes"]) || [],
      links: rawLinks,
      groupedByFolder: false,
      totalFilesScanned: Array.isArray(row.nodes) ? row.nodes.length : 0,
    };
  }
  return {
    nodes: (row.nodes as DependencyGraph["nodes"]) || [],
    links: rawLinks?.items || [],
    groupedByFolder: Boolean(rawLinks?.groupedByFolder),
    totalFilesScanned: Number(rawLinks?.totalFilesScanned || 0),
  };
}

function mapTestRunRow(row: Record<string, unknown>): TestRunRecord {
  const rawResults = row.results as
    | TestRunRecord["results"]
    | { command?: string; items?: TestRunRecord["results"] };
  return {
    id: String(row.id),
    scanId: String(row.scan_id),
    status: row.status as TestRunRecord["status"],
    generatedTests: Boolean(row.generated_tests),
    command: !Array.isArray(rawResults) && rawResults?.command ? rawResults.command : "test",
    logs: String(row.logs || ""),
    results: Array.isArray(rawResults) ? rawResults : rawResults?.items || [],
    createdAt: String(row.created_at),
  };
}

function mapPullRequestRow(row: Record<string, unknown>): PullRequestRecord {
  return {
    id: String(row.id),
    scanId: String(row.scan_id),
    branchName: String(row.branch_name),
    prNumber: typeof row.pr_number === "number" ? row.pr_number : null,
    prUrl: String(row.pr_url),
    commitSha: row.commit_sha ? String(row.commit_sha) : null,
    summary: `Pull request #${row.pr_number ?? ""} on branch ${row.branch_name}`,
    createdAt: String(row.created_at),
  };
}

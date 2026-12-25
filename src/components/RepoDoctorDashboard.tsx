"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Code2,
  ExternalLink,
  FileCode2,
  GitBranch,
  Github,
  History,
  Info,
  Loader2,
  LogOut,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { DiffViewer } from "@/components/DiffViewer";
import { FlowGraphPanel } from "@/components/FlowGraphPanel";
import { PipelineStepper } from "@/components/PipelineStepper";
import { TestSandboxPanel } from "@/components/TestSandboxPanel";
import type {
  Issue,
  IssueStatus,
  PullRequestRecord,
  RepoItem,
  ScanRecord,
  Severity,
  TestRunRecord,
} from "@/types/repodoctor";
import { SEVERITIES } from "@/types/repodoctor";

interface SessionUser {
  id: string;
  githubId: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  isDemo?: boolean;
}

interface Capabilities {
  githubOAuthConfigured: boolean;
  supabaseConfigured: boolean;
  claudeConfigured: boolean;
  workerConfigured?: boolean;
  sandboxMode: string;
  maxRepoSizeMb: number;
  scanRateLimitPerHour: number;
}

const SEVERITY_STYLES: Record<Severity, string> = {
  critical: "border-rose-500/60 bg-rose-950/60 text-rose-200",
  high: "border-orange-500/60 bg-orange-950/60 text-orange-200",
  medium: "border-amber-500/50 bg-amber-950/50 text-amber-200",
  low: "border-sky-500/50 bg-sky-950/50 text-sky-200",
  info: "border-slate-600 bg-slate-800/80 text-slate-300",
};

const SOURCE_LABELS: Record<Issue["source"], string> = {
  claude: "Claude AI",
  eslint: "ESLint",
  bandit: "Bandit",
  semgrep: "Semgrep",
  "npm-audit": "npm audit",
  "pip-audit": "pip-audit",
};

export function RepoDoctorDashboard({ initialAuthError }: { initialAuthError?: string | null }) {
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);

  const [repos, setRepos] = useState<RepoItem[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [repoFilter, setRepoFilter] = useState("");
  const [sourceTab, setSourceTab] = useState<"github" | "url">("github");
  const [selectedRepoUrl, setSelectedRepoUrl] = useState("");
  const [publicUrlInput, setPublicUrlInput] = useState("");
  const [branchOverride, setBranchOverride] = useState("");

  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [activeScan, setActiveScan] = useState<ScanRecord | null>(null);
  const [startingScan, setStartingScan] = useState(false);
  const [startingDemo, setStartingDemo] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [updatingIssueId, setUpdatingIssueId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(initialAuthError ?? null);

  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [statusFilter, setStatusFilter] = useState<IssueStatus | "all">("all");
  const [issueSearch, setIssueSearch] = useState("");

  const loadSessionAndHistory = useCallback(async (selectFirstIfNone = true) => {
    try {
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      const meData = (await meRes.json()) as {
        user: SessionUser | null;
        capabilities: Capabilities;
      };
      setUser(meData.user);
      setCapabilities(meData.capabilities);

      if (meData.user) {
        const [reposRes, scansRes] = await Promise.all([
          fetch("/api/github/repos", { cache: "no-store" }),
          fetch("/api/scans", { cache: "no-store" }),
        ]);

        if (reposRes.ok) {
          const rJson = (await reposRes.json()) as { repos: RepoItem[] };
          setRepos(rJson.repos || []);
        }
        if (scansRes.ok) {
          const sJson = (await scansRes.json()) as { scans: ScanRecord[] };
          const list = sJson.scans || [];
          setScans(list);
          if (list.length > 0 && selectFirstIfNone) {
            const detailRes = await fetch(`/api/scans/${list[0].id}`, { cache: "no-store" });
            if (detailRes.ok) {
              const dJson = (await detailRes.json()) as { scan: ScanRecord };
              setActiveScan(dJson.scan);
            }
          }
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to initialize dashboard.");
    } finally {
      setLoadingRepos(false);
      setLoadingAuth(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => res.json())
      .then(async (meData: { user: SessionUser | null; capabilities: Capabilities }) => {
        if (!active) return;
        setUser(meData.user);
        setCapabilities(meData.capabilities);

        if (meData.user) {
          setLoadingRepos(true);
          const [reposRes, scansRes] = await Promise.all([
            fetch("/api/github/repos", { cache: "no-store" }),
            fetch("/api/scans", { cache: "no-store" }),
          ]);
          if (!active) return;

          if (reposRes.ok) {
            const rJson = (await reposRes.json()) as { repos: RepoItem[] };
            setRepos(rJson.repos || []);
          }
          if (scansRes.ok) {
            const sJson = (await scansRes.json()) as { scans: ScanRecord[] };
            const list = sJson.scans || [];
            setScans(list);
            if (list.length > 0) {
              const detailRes = await fetch(`/api/scans/${list[0].id}`, { cache: "no-store" });
              if (detailRes.ok && active) {
                const dJson = (await detailRes.json()) as { scan: ScanRecord };
                setActiveScan(dJson.scan);
              }
            }
          }
        }
      })
      .catch((err) => {
        if (active) {
          setErrorBanner(err instanceof Error ? err.message : "Failed to initialize dashboard.");
        }
      })
      .finally(() => {
        if (active) {
          setLoadingRepos(false);
          setLoadingAuth(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  // Poll active scan while running
  useEffect(() => {
    if (!activeScan) return;
    const isRunning =
      activeScan.status !== "completed" && activeScan.status !== "failed";
    if (!isRunning) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/scans/${activeScan.id}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { scan: ScanRecord };
        setActiveScan(data.scan);
        setScans((prev) =>
          prev.map((s) => (s.id === data.scan.id ? { ...s, ...data.scan } : s))
        );
      } catch {
        // Ignore transient poll errors
      }
    }, 1500);

    return () => clearInterval(timer);
  }, [activeScan]);

  const handleSelectScan = async (scanId: string) => {
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/scans/${scanId}`, { cache: "no-store" });
      const data = (await res.json()) as { scan?: ScanRecord; error?: string };
      if (!res.ok || !data.scan) {
        throw new Error(data.error || "Failed to load scan details.");
      }
      setActiveScan(data.scan);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load scan.");
    }
  };

  const handleStartScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);

    const targetUrl =
      sourceTab === "github" ? selectedRepoUrl.trim() : publicUrlInput.trim();

    if (!targetUrl) {
      setErrorBanner(
        sourceTab === "github"
          ? "Select a repository from your list first."
          : "Paste a public GitHub repository URL."
      );
      return;
    }

    setStartingScan(true);
    try {
      const res = await fetch("/api/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoUrl: targetUrl,
          branch: branchOverride.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { scan?: ScanRecord; error?: string };
      if (!res.ok || !data.scan) {
        throw new Error(data.error || "Unable to start scan.");
      }
      const created = { ...data.scan, issues: [] };
      setActiveScan(created);
      setScans((prev) => [data.scan!, ...prev]);
      setSeverityFilter("all");
      setStatusFilter("all");
      setIssueSearch("");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to launch scan.");
    } finally {
      setStartingScan(false);
    }
  };

  const handleIssueDecision = async (issueId: string, nextStatus: IssueStatus) => {
    if (!activeScan) return;
    setUpdatingIssueId(issueId);
    setErrorBanner(null);

    const prevIssues = activeScan.issues || [];
    setActiveScan({
      ...activeScan,
      issues: prevIssues.map((i) => (i.id === issueId ? { ...i, status: nextStatus } : i)),
    });

    try {
      const res = await fetch(`/api/scans/${activeScan.id}/issues/${issueId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        const errJson = (await res.json()) as { error?: string };
        throw new Error(errJson.error || "Failed to save decision.");
      }
    } catch (err) {
      // Rollback optimistic update
      setActiveScan({ ...activeScan, issues: prevIssues });
      setErrorBanner(err instanceof Error ? err.message : "Failed to update issue status.");
    } finally {
      setUpdatingIssueId(null);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    setUser(null);
    setRepos([]);
    setScans([]);
    setActiveScan(null);
  };

  const handleStartDemo = async () => {
    setStartingDemo(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/demo", { method: "POST" });
      const data = (await res.json()) as { scan?: ScanRecord; error?: string };
      if (!res.ok || !data.scan) {
        throw new Error(data.error || "Unable to start demo.");
      }
      if (!user) {
        const meRes = await fetch("/api/auth/me", { cache: "no-store" });
        const meData = (await meRes.json()) as { user: SessionUser | null };
        setUser(meData.user);
      }
      setActiveScan(data.scan);
      setScans((prev) => [data.scan!, ...prev]);
      setSeverityFilter("all");
      setStatusFilter("all");
      setIssueSearch("");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load demo scan.");
    } finally {
      setStartingDemo(false);
    }
  };

  const filteredRepos = useMemo(() => {
    const q = repoFilter.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        (r.language && r.language.toLowerCase().includes(q))
    );
  }, [repos, repoFilter]);

  const issues = useMemo(() => activeScan?.issues ?? [], [activeScan?.issues]);

  const severityCounts = useMemo(() => {
    const counts: Record<Severity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
    };
    for (const issue of issues) {
      counts[issue.severity]++;
    }
    return counts;
  }, [issues]);

  const acceptedIssues = useMemo(
    () => issues.filter((i) => i.status === "accepted"),
    [issues]
  );
  const acceptedCount = acceptedIssues.length;

  const filteredIssues = useMemo(() => {
    const q = issueSearch.trim().toLowerCase();
    return issues.filter((issue) => {
      if (severityFilter !== "all" && issue.severity !== severityFilter) return false;
      if (statusFilter !== "all" && issue.status !== statusFilter) return false;
      if (
        q &&
        !issue.filePath.toLowerCase().includes(q) &&
        !issue.title.toLowerCase().includes(q) &&
        !issue.explanation.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [issues, severityFilter, statusFilter, issueSearch]);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#070b14]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 shadow-[0_0_20px_-4px_rgba(34,211,238,0.5)]">
              <ShieldCheck className="h-5 w-5 text-cyan-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">RepoDoctor</h1>
                <span className="rounded-full border border-cyan-500/30 bg-cyan-950/60 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                  Full Pipeline
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Sandboxed Static Analysis &amp; Claude AI Code Remediation
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {capabilities && (
              <div className="hidden items-center gap-2 md:flex">
                <span className="rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1 text-[11px] text-slate-300">
                  Sandbox:{" "}
                  <strong className="text-cyan-300">{capabilities.sandboxMode}</strong>
                </span>
                <span
                  className={`rounded-md border px-2 py-1 text-[11px] ${
                    capabilities.claudeConfigured
                      ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-300"
                      : "border-amber-500/30 bg-amber-950/40 text-amber-300"
                  }`}
                >
                  Claude API: {capabilities.claudeConfigured ? "Ready" : "Key Missing"}
                </span>
              </div>
            )}

            {user ? (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={startingDemo}
                  onClick={() => void handleStartDemo()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-950/70 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">
                    {startingDemo ? "Loading Demo..." : "Try demo"}
                  </span>
                </button>
                <div className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 py-1 pl-1.5 pr-3">
                  {user.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={user.avatarUrl}
                      alt={user.login}
                      className="h-6 w-6 rounded-full"
                    />
                  ) : (
                    <Github className="h-4 w-4 text-slate-300" />
                  )}
                  <span className="text-xs font-medium text-slate-200">@{user.login}</span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-slate-700 hover:text-white"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={startingDemo}
                  onClick={() => void handleStartDemo()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {startingDemo ? "Loading..." : "Try demo"}
                </button>
                <a
                  href="/api/auth/github"
                  className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
                >
                  <Github className="h-4 w-4" />
                  Sign in with GitHub
                </a>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
        {/* Environment / Auth Warnings */}
        {errorBanner && (
          <div className="mb-5 flex items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 text-sm text-rose-200">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="text-rose-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {capabilities && !capabilities.supabaseConfigured && (
          <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-2.5 text-xs text-slate-300">
            <Info className="h-4 w-4 shrink-0 text-cyan-400" />
            <span>
              Running with local encrypted dev store (<code className="font-mono">.repodoctor-data/</code>).
              Configure <code className="font-mono">SUPABASE_URL</code> and{" "}
              <code className="font-mono">SUPABASE_SERVICE_ROLE_KEY</code> in{" "}
              <code className="font-mono">.env.local</code> for PostgreSQL persistence.
            </span>
          </div>
        )}

        {loadingAuth ? (
          <div className="flex h-72 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
          </div>
        ) : !user ? (
          /* Unauthenticated Landing State */
          <div className="mx-auto mt-8 max-w-2xl rounded-2xl border border-slate-800/90 bg-slate-900/50 p-8 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-500/40 bg-cyan-500/10">
              <ShieldAlert className="h-7 w-7 text-cyan-400" />
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-white">
              Autonomous Security &amp; Bug Triage in an Isolated Sandbox
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
              Connect your GitHub account to scan private or public repositories. RepoDoctor clones
              your code into an offline sandbox, runs ESLint, Bandit, Semgrep, and dependency
              audits, then uses Claude AI to pinpoint bugs and propose reviewable unified diffs.
            </p>

            {capabilities && !capabilities.githubOAuthConfigured && (
              <div className="mt-5 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3.5 text-left text-xs text-amber-200">
                <strong>GitHub OAuth optional for preview:</strong> Click <strong>Try demo</strong>{" "}
                below to explore the full dashboard, 3D dependency graph, test sandbox, and PR workflow
                without API keys — or add <code className="font-mono">GITHUB_CLIENT_ID</code> and{" "}
                <code className="font-mono">GITHUB_CLIENT_SECRET</code> in{" "}
                <code className="font-mono">.env.local</code>.
              </div>
            )}

            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                disabled={startingDemo}
                onClick={() => void handleStartDemo()}
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-400/60 bg-emerald-500/20 px-5 py-2.5 text-sm font-semibold text-emerald-200 shadow-[0_0_25px_-6px_rgba(16,185,129,0.55)] transition hover:bg-emerald-500/30 disabled:opacity-50"
              >
                {startingDemo ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                Try demo (no keys required)
              </button>

              <a
                href="/api/auth/github"
                className="inline-flex items-center gap-2.5 rounded-xl bg-cyan-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-[0_0_25px_-4px_rgba(34,211,238,0.65)] transition hover:bg-cyan-400"
              >
                <Github className="h-4 w-4" />
                Continue with GitHub OAuth
              </a>
            </div>

            <p className="mt-4 text-[11px] text-slate-500">
              Minimal GitHub scopes requested: <code className="font-mono text-slate-400">read:user</code>{" "}
              (identity) and <code className="font-mono text-slate-400">repo</code> (clone selected repos &amp; open fix PRs; set{" "}
              <code className="font-mono text-slate-400">GITHUB_PUBLIC_ONLY=true</code> for{" "}
              <code className="font-mono text-slate-400">public_repo</code> only).
            </p>
          </div>
        ) : (
          /* Authenticated Workspace */
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left Sidebar: Repo Selector + Scan History */}
            <aside className="space-y-6 lg:col-span-4">
              <form
                onSubmit={handleStartScan}
                className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-4"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">Target Repository</h2>
                  {capabilities && (
                    <span className="text-[11px] text-slate-400">
                      Max {capabilities.maxRepoSizeMb} MB
                    </span>
                  )}
                </div>

                {/* Source Tabs */}
                <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-1">
                  <button
                    type="button"
                    onClick={() => setSourceTab("github")}
                    className={`rounded-md py-1.5 text-xs font-medium transition ${
                      sourceTab === "github"
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    My GitHub Repos
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceTab("url")}
                    className={`rounded-md py-1.5 text-xs font-medium transition ${
                      sourceTab === "url"
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Public Repo URL
                  </button>
                </div>

                {sourceTab === "github" ? (
                  <div className="mt-3 space-y-2.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                      <input
                        type="text"
                        value={repoFilter}
                        onChange={(e) => setRepoFilter(e.target.value)}
                        placeholder="Filter your repositories..."
                        className="w-full rounded-lg border border-slate-800 bg-slate-950/80 py-2 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
                      />
                    </div>

                    <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                      {loadingRepos ? (
                        <div className="flex items-center justify-center py-8 text-xs text-slate-400">
                          <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
                          Loading repositories...
                        </div>
                      ) : filteredRepos.length === 0 ? (
                        <p className="py-6 text-center text-xs text-slate-500">
                          No matching repositories found.
                        </p>
                      ) : (
                        filteredRepos.map((repo) => {
                          const isSelected = selectedRepoUrl === repo.htmlUrl;
                          return (
                            <button
                              key={repo.id}
                              type="button"
                              onClick={() => {
                                setSelectedRepoUrl(repo.htmlUrl);
                                setBranchOverride(repo.defaultBranch);
                              }}
                              className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                                isSelected
                                  ? "border-cyan-500/60 bg-cyan-950/35"
                                  : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-medium text-slate-100">
                                  {repo.fullName}
                                </span>
                                <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                  {repo.private ? "Private" : "Public"}
                                </span>
                              </div>
                              <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-400">
                                <span>{repo.language || "Mixed"}</span>
                                <span>{(repo.sizeKb / 1024).toFixed(1)} MB</span>
                                <span className="truncate">{repo.defaultBranch}</span>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    <label className="block text-[11px] text-slate-400">
                      HTTPS GitHub Repository URL
                    </label>
                    <input
                      type="url"
                      value={publicUrlInput}
                      onChange={(e) => setPublicUrlInput(e.target.value)}
                      placeholder="https://github.com/vercel/next.js"
                      className="w-full rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
                    />
                  </div>
                )}

                <div className="mt-3">
                  <label className="block text-[11px] text-slate-400">
                    Branch (optional)
                  </label>
                  <div className="relative mt-1">
                    <GitBranch className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      value={branchOverride}
                      onChange={(e) => setBranchOverride(e.target.value)}
                      placeholder="Default branch"
                      className="w-full rounded-lg border border-slate-800 bg-slate-950/80 py-2 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={startingScan}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 shadow-[0_0_20px_-5px_rgba(34,211,238,0.6)] transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {startingScan ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Launching Sandbox...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Run Security &amp; Bug Scan
                    </>
                  )}
                </button>
              </form>

              {/* Scan History */}
              <div className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <History className="h-4 w-4 text-slate-400" />
                    <h2 className="text-sm font-semibold text-white">Scan History</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadSessionAndHistory()}
                    className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title="Refresh history"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-3 max-h-72 space-y-2 overflow-y-auto pr-1">
                  {scans.length === 0 ? (
                    <p className="py-5 text-center text-xs text-slate-500">
                      No scans yet. Select a repository to begin.
                    </p>
                  ) : (
                    scans.map((s) => {
                      const isActive = activeScan?.id === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => void handleSelectScan(s.id)}
                          className={`w-full rounded-xl border px-3 py-2.5 text-left transition ${
                            isActive
                              ? "border-cyan-500/60 bg-cyan-950/30"
                              : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {s.repoFullName}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                s.status === "completed"
                                  ? "bg-emerald-950 text-emerald-300"
                                  : s.status === "failed"
                                  ? "bg-rose-950 text-rose-300"
                                  : "bg-cyan-950 text-cyan-300"
                              }`}
                            >
                              {s.status}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                            <Clock className="h-3 w-3" />
                            <span>{new Date(s.createdAt).toLocaleString()}</span>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </aside>

            {/* Right Main Panel: Active Scan & Issues */}
            <section className="space-y-6 lg:col-span-8">
              {!activeScan ? (
                <div className="flex min-h-[420px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/25 p-8 text-center">
                  <Terminal className="h-10 w-10 text-slate-600" />
                  <h3 className="mt-3 text-base font-semibold text-slate-200">
                    Select or paste a repository to inspect
                  </h3>
                  <p className="mt-1.5 max-w-md text-xs text-slate-400">
                    RepoDoctor clones into a temporary sandbox, detects languages/frameworks, runs
                    static security scanners, and generates unified diff patches with Claude AI.
                  </p>
                </div>
              ) : (
                <>
                  {/* Scan Overview Card */}
                  <div className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h2 className="text-lg font-bold text-white">
                            {activeScan.repoFullName}
                          </h2>
                          <a
                            href={activeScan.repoUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-400 hover:text-cyan-300"
                          >
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400">
                          <span className="inline-flex items-center gap-1">
                            <GitBranch className="h-3.5 w-3.5" />
                            {activeScan.defaultBranch}
                          </span>
                          {activeScan.commitSha && (
                            <code className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                              {activeScan.commitSha.slice(0, 7)}
                            </code>
                          )}
                          {activeScan.durationMs != null && (
                            <span>{(activeScan.durationMs / 1000).toFixed(1)}s</span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {activeScan.detectedLanguages.map((lang) => (
                          <span
                            key={lang}
                            className="inline-flex items-center gap-1 rounded-full border border-cyan-500/30 bg-cyan-950/40 px-2.5 py-0.5 text-[11px] text-cyan-200"
                          >
                            <Code2 className="h-3 w-3" />
                            {lang}
                          </span>
                        ))}
                        {activeScan.detectedFrameworks.map((fw) => (
                          <span
                            key={fw}
                            className="rounded-full border border-indigo-500/30 bg-indigo-950/40 px-2.5 py-0.5 text-[11px] text-indigo-200"
                          >
                            {fw}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4">
                      <PipelineStepper status={activeScan.status} />
                    </div>

                    {activeScan.errorMessage && (
                      <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-950/35 px-3.5 py-2.5 text-xs text-rose-200">
                        <strong>Scan Error:</strong> {activeScan.errorMessage}
                      </div>
                    )}

                    {/* Static Tool Reports */}
                    {activeScan.toolReports.length > 0 && (
                      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {activeScan.toolReports.map((rep) => (
                          <div
                            key={rep.tool}
                            className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3 py-2"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-mono font-semibold text-slate-200">
                                {rep.tool}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                  rep.status === "ran"
                                    ? "bg-emerald-950 text-emerald-300"
                                    : rep.status === "failed"
                                    ? "bg-rose-950 text-rose-300"
                                    : "bg-slate-800 text-slate-400"
                                }`}
                              >
                                {rep.status}
                                {rep.status === "ran" ? ` (${rep.findingsCount})` : ""}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                              {rep.message}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {activeScan.summary && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs leading-relaxed text-slate-300">
                        <div className="mb-1 flex items-center gap-1.5 font-semibold text-cyan-300">
                          <Sparkles className="h-3.5 w-3.5" />
                          AI Diagnostic Summary
                        </div>
                        {activeScan.summary}
                      </div>
                    )}
                  </div>

                  {/* Phase 2: 3D Flow Diagram & Node Inspector */}
                  <FlowGraphPanel
                    scan={activeScan}
                    isTesting={isTesting}
                    onIssueDecision={(issueId, status) =>
                      void handleIssueDecision(issueId, status)
                    }
                  />

                  {/* Phase 3 & Phase 4: Testing Sandbox & Pull Request */}
                  {activeScan.status === "completed" && (
                    <TestSandboxPanel
                      scan={activeScan}
                      acceptedIssues={acceptedIssues}
                      isTesting={isTesting}
                      setIsTesting={setIsTesting}
                      onTestRunComplete={(testRun: TestRunRecord) =>
                        setActiveScan((prev) =>
                          prev ? { ...prev, latestTestRun: testRun } : prev
                        )
                      }
                      onPullRequestCreated={(pr: PullRequestRecord) =>
                        setActiveScan((prev) =>
                          prev ? { ...prev, pullRequest: pr } : prev
                        )
                      }
                      onIssueDecision={handleIssueDecision}
                    />
                  )}

                  {/* Issue Review Dashboard */}
                  <div className="rounded-2xl border border-slate-800/90 bg-slate-900/45 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-base font-bold text-white">
                          Detected Issues ({issues.length})
                        </h3>
                        <p className="text-xs text-slate-400">
                          {acceptedCount} fix(es) accepted for sandbox testing &amp; PR creation
                        </p>
                      </div>

                      <div className="relative w-full sm:w-64">
                        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                        <input
                          type="text"
                          value={issueSearch}
                          onChange={(e) => setIssueSearch(e.target.value)}
                          placeholder="Search file or issue..."
                          className="w-full rounded-lg border border-slate-800 bg-slate-950/80 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500/60 focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Filters */}
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSeverityFilter("all")}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                            severityFilter === "all"
                              ? "border-cyan-500/60 bg-cyan-950/50 text-cyan-200"
                              : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          All ({issues.length})
                        </button>
                        {SEVERITIES.map((sev) => (
                          <button
                            key={sev}
                            type="button"
                            onClick={() => setSeverityFilter(sev)}
                            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium capitalize transition ${
                              severityFilter === sev
                                ? SEVERITY_STYLES[sev]
                                : "border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            {sev} ({severityCounts[sev]})
                          </button>
                        ))}
                      </div>

                      <div className="flex gap-1 rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
                        {(["all", "pending", "accepted", "rejected"] as const).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => setStatusFilter(st)}
                            className={`rounded-md px-2 py-1 text-[11px] capitalize transition ${
                              statusFilter === st
                                ? "bg-slate-800 text-white"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            {st}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Issue Cards */}
                    <div className="mt-5 space-y-4">
                      {activeScan.status !== "completed" &&
                      activeScan.status !== "failed" &&
                      issues.length === 0 ? (
                        <div className="flex items-center justify-center py-12 text-xs text-slate-400">
                          <Loader2 className="mr-2 h-4 w-4 animate-spin text-cyan-400" />
                          Scan is running ({activeScan.status.replace("_", " ")})...
                        </div>
                      ) : filteredIssues.length === 0 ? (
                        <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 py-10 text-center text-xs text-slate-400">
                          {issues.length === 0
                            ? "No issues found for this scan."
                            : "No issues match the current filters."}
                        </div>
                      ) : (
                        filteredIssues.map((issue) => (
                          <article
                            key={issue.id}
                            className="rounded-xl border border-slate-800/90 bg-slate-950/65 p-4 transition hover:border-slate-700"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                      SEVERITY_STYLES[issue.severity]
                                    }`}
                                  >
                                    {issue.severity}
                                  </span>
                                  <span className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300">
                                    {SOURCE_LABELS[issue.source]}
                                  </span>
                                  <span className="rounded border border-slate-800 bg-slate-900/60 px-2 py-0.5 text-[10px] text-slate-400">
                                    {issue.category}
                                  </span>
                                </div>

                                <h4 className="text-sm font-semibold text-white">
                                  {issue.title}
                                </h4>

                                <div className="flex items-center gap-1.5 text-xs font-mono text-cyan-300">
                                  <FileCode2 className="h-3.5 w-3.5" />
                                  <span>
                                    {issue.filePath}:{issue.lineNumber}
                                  </span>
                                </div>
                              </div>

                              {/* Accept / Reject Controls */}
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={updatingIssueId === issue.id}
                                  onClick={() =>
                                    void handleIssueDecision(
                                      issue.id,
                                      issue.status === "accepted" ? "pending" : "accepted"
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                                    issue.status === "accepted"
                                      ? "border-emerald-500 bg-emerald-500/20 text-emerald-200"
                                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/60 hover:text-emerald-200"
                                  }`}
                                >
                                  <Check className="h-3.5 w-3.5" />
                                  {issue.status === "accepted" ? "Accepted" : "Accept"}
                                </button>
                                <button
                                  type="button"
                                  disabled={updatingIssueId === issue.id}
                                  onClick={() =>
                                    void handleIssueDecision(
                                      issue.id,
                                      issue.status === "rejected" ? "pending" : "rejected"
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                                    issue.status === "rejected"
                                      ? "border-rose-500 bg-rose-500/20 text-rose-200"
                                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-rose-500/60 hover:text-rose-200"
                                  }`}
                                >
                                  <X className="h-3.5 w-3.5" />
                                  {issue.status === "rejected" ? "Rejected" : "Reject"}
                                </button>
                              </div>
                            </div>

                            <p className="mt-3 text-xs leading-relaxed text-slate-300">
                              {issue.explanation}
                            </p>

                            <div className="mt-3">
                              <DiffViewer
                                diff={issue.suggestedDiff}
                                filePath={issue.filePath}
                              />
                            </div>
                          </article>
                        ))
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

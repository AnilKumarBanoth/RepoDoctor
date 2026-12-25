import { z } from "zod";

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const ISSUE_SOURCES = [
  "claude",
  "eslint",
  "bandit",
  "semgrep",
  "npm-audit",
  "pip-audit",
] as const;
export type IssueSource = (typeof ISSUE_SOURCES)[number];

export const ISSUE_CATEGORIES = [
  "security",
  "bug",
  "error-handling",
  "bad-practice",
  "dependency",
] as const;
export type IssueCategory = (typeof ISSUE_CATEGORIES)[number];

export const ISSUE_STATUSES = ["pending", "accepted", "rejected"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const SCAN_STATUSES = [
  "queued",
  "cloning",
  "detecting",
  "static_analysis",
  "ai_analysis",
  "completed",
  "failed",
] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

export type NodeHealth = "healthy" | "warning" | "bug";

export interface DependencyNode {
  id: string;
  label: string;
  folder: string;
  language: string;
  fileCount: number;
  grouped: boolean;
  health: NodeHealth;
  issueCount: number;
  maxSeverity: Severity | null;
  x?: number;
  y?: number;
  z?: number;
}

export interface DependencyLink {
  source: string;
  target: string;
  weight: number;
}

export interface DependencyGraph {
  nodes: DependencyNode[];
  links: DependencyLink[];
  groupedByFolder: boolean;
  totalFilesScanned: number;
}

export interface TestCaseResult {
  name: string;
  status: "passed" | "failed" | "skipped";
  durationMs?: number;
  error?: string;
  relatedFile?: string;
}

export interface TestRunRecord {
  id: string;
  scanId: string;
  status: "running" | "passed" | "failed" | "error";
  generatedTests: boolean;
  command: string;
  logs: string;
  results: TestCaseResult[];
  createdAt: string;
}

export interface PullRequestRecord {
  id: string;
  scanId: string;
  branchName: string;
  prNumber: number | null;
  prUrl: string;
  commitSha: string | null;
  summary: string;
  createdAt: string;
}

export interface UserSession {
  userId: string;
  githubId: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  isDemo?: boolean;
  exp: number;
}

export interface StoredUser {
  id: string;
  githubId: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  encryptedGithubToken: string;
  createdAt: string;
  updatedAt: string;
}

export interface RepoItem {
  id: number;
  fullName: string;
  name: string;
  owner: string;
  htmlUrl: string;
  description: string | null;
  language: string | null;
  private: boolean;
  defaultBranch: string;
  sizeKb: number;
  stars: number;
  updatedAt: string;
}

export interface StaticToolReport {
  tool: "eslint" | "bandit" | "semgrep" | "npm-audit" | "pip-audit";
  status: "ran" | "skipped" | "failed";
  findingsCount: number;
  message: string;
  durationMs: number;
}

export interface Issue {
  id: string;
  scanId: string;
  filePath: string;
  lineNumber: number;
  severity: Severity;
  category: IssueCategory;
  source: IssueSource;
  title: string;
  explanation: string;
  suggestedDiff: string;
  ruleId?: string | null;
  status: IssueStatus;
  createdAt: string;
}

export interface ScanRecord {
  id: string;
  userId: string;
  repoFullName: string;
  repoUrl: string;
  defaultBranch: string;
  commitSha: string | null;
  status: ScanStatus;
  isDemo?: boolean;
  detectedLanguages: string[];
  detectedFrameworks: string[];
  toolReports: StaticToolReport[];
  summary: string | null;
  errorMessage: string | null;
  sandboxMode: string;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
  issues?: Issue[];
  dependencyGraph?: DependencyGraph | null;
  latestTestRun?: TestRunRecord | null;
  pullRequest?: PullRequestRecord | null;
}

export const ClaudeIssueSchema = z.object({
  file: z.string().min(1),
  line: z.coerce.number().int().min(1).catch(1),
  severity: z.enum(SEVERITIES).catch("medium"),
  category: z.enum(ISSUE_CATEGORIES).catch("bug"),
  title: z.string().min(1).max(200),
  explanation: z.string().min(1),
  suggestedDiff: z.string().catch(""),
});

export const ClaudeAnalysisResponseSchema = z.object({
  summary: z.string().catch(""),
  issues: z.array(ClaudeIssueSchema).catch([]),
});

export const ClaudeGeneratedTestsSchema = z.object({
  testFiles: z
    .array(
      z.object({
        path: z.string().min(1),
        content: z.string().min(1),
      })
    )
    .default([]),
  command: z.string().min(1).default("node --test"),
});

export type ClaudeIssuePayload = z.infer<typeof ClaudeIssueSchema>;

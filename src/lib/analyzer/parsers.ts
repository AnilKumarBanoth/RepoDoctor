import path from "node:path";
import type { Issue, IssueCategory, Severity } from "../../types/repodoctor.ts";

export type RawFinding = Omit<Issue, "id" | "scanId" | "createdAt" | "status">;

function normalizeRelPath(repoDir: string, filePath: string): string {
  const cleaned = filePath.replace(/^\/workspace\/?/, "").replace(/\\/g, "/");
  if (path.isAbsolute(filePath) && !filePath.startsWith("/workspace")) {
    return path.relative(repoDir, filePath).replace(/\\/g, "/");
  }
  return cleaned.replace(/^\/+/, "");
}

export function parseEslintJson(rawJson: string, repoDir: string): RawFinding[] {
  if (!rawJson.trim()) return [];
  let parsed: Array<{
    filePath: string;
    messages: Array<{
      ruleId: string | null;
      severity: number;
      message: string;
      line?: number;
    }>;
  }>;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const findings: RawFinding[] = [];
  for (const fileEntry of parsed) {
    const relPath = normalizeRelPath(repoDir, fileEntry.filePath);
    for (const msg of fileEntry.messages || []) {
      const ruleId = msg.ruleId || "eslint";
      const isSecurityRule = /security|eval|xss|injection|prototype/i.test(ruleId);
      const severity: Severity =
        msg.severity === 2 ? (isSecurityRule ? "high" : "medium") : "low";
      const category: IssueCategory = isSecurityRule ? "security" : "bad-practice";

      findings.push({
        filePath: relPath,
        lineNumber: Math.max(1, msg.line || 1),
        severity,
        category,
        source: "eslint",
        title: `ESLint (${ruleId})`,
        explanation: msg.message,
        suggestedDiff: "",
        ruleId,
      });
    }
  }
  return findings;
}

export function parseBanditJson(rawJson: string, repoDir: string): RawFinding[] {
  if (!rawJson.trim()) return [];
  let parsed: {
    results?: Array<{
      filename: string;
      line_number?: number;
      issue_severity?: string;
      issue_text?: string;
      test_id?: string;
      test_name?: string;
    }>;
  };
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const sevMap: Record<string, Severity> = {
    HIGH: "high",
    MEDIUM: "medium",
    LOW: "low",
  };

  return (parsed.results || []).map((r) => ({
    filePath: normalizeRelPath(repoDir, r.filename),
    lineNumber: Math.max(1, r.line_number || 1),
    severity: sevMap[(r.issue_severity || "MEDIUM").toUpperCase()] || "medium",
    category: "security" as const,
    source: "bandit" as const,
    title: `Bandit ${r.test_id || ""}: ${r.test_name || "Security issue"}`.trim(),
    explanation: r.issue_text || "Potential Python security issue flagged by Bandit.",
    suggestedDiff: "",
    ruleId: r.test_id || null,
  }));
}

export function parseSemgrepJson(rawJson: string, repoDir: string): RawFinding[] {
  if (!rawJson.trim()) return [];
  let parsed: {
    results?: Array<{
      check_id?: string;
      path: string;
      start?: { line?: number };
      extra?: {
        message?: string;
        severity?: string;
      };
    }>;
  };
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const sevMap: Record<string, Severity> = {
    ERROR: "high",
    WARNING: "medium",
    INFO: "low",
  };

  return (parsed.results || []).map((r) => ({
    filePath: normalizeRelPath(repoDir, r.path),
    lineNumber: Math.max(1, r.start?.line || 1),
    severity: sevMap[(r.extra?.severity || "WARNING").toUpperCase()] || "medium",
    category: "security" as const,
    source: "semgrep" as const,
    title: `Semgrep: ${r.check_id || "pattern match"}`,
    explanation: r.extra?.message || "Pattern matched by Semgrep.",
    suggestedDiff: "",
    ruleId: r.check_id || null,
  }));
}

export function parseNpmAuditJson(rawJson: string): RawFinding[] {
  if (!rawJson.trim()) return [];
  let parsed: {
    vulnerabilities?: Record<
      string,
      {
        name?: string;
        severity?: string;
        via?: Array<string | { title?: string; url?: string; severity?: string }>;
      }
    >;
  };
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const sevMap: Record<string, Severity> = {
    critical: "critical",
    high: "high",
    moderate: "medium",
    low: "low",
    info: "info",
  };

  const findings: RawFinding[] = [];
  for (const [pkgName, vuln] of Object.entries(parsed.vulnerabilities || {})) {
    const viaEntry = Array.isArray(vuln.via)
      ? vuln.via.find(
          (v): v is { title?: string; url?: string; severity?: string } =>
            typeof v === "object" && v !== null && "title" in v
        )
      : undefined;
    const sev = sevMap[(vuln.severity || "moderate").toLowerCase()] || "medium";
    findings.push({
      filePath: "package.json",
      lineNumber: 1,
      severity: sev,
      category: "dependency",
      source: "npm-audit",
      title: `Vulnerable npm dependency: ${vuln.name || pkgName}`,
      explanation:
        viaEntry?.title ||
        `npm audit reported a ${vuln.severity || "moderate"} vulnerability in "${pkgName}".`,
      suggestedDiff: "",
      ruleId: pkgName,
    });
  }
  return findings;
}

export function parsePipAuditJson(rawJson: string): RawFinding[] {
  if (!rawJson.trim()) return [];
  let parsed:
    | Array<{
        name: string;
        version: string;
        vulns?: Array<{ id?: string; description?: string; fix_versions?: string[] }>;
      }>
    | {
        dependencies?: Array<{
          name: string;
          version: string;
          vulns?: Array<{ id?: string; description?: string; fix_versions?: string[] }>;
        }>;
      };
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  const deps = Array.isArray(parsed) ? parsed : parsed.dependencies || [];
  const findings: RawFinding[] = [];
  for (const dep of deps) {
    for (const v of dep.vulns || []) {
      const fixHint = v.fix_versions?.length
        ? ` Fix versions: ${v.fix_versions.join(", ")}.`
        : "";
      findings.push({
        filePath: "requirements.txt",
        lineNumber: 1,
        severity: "high",
        category: "dependency",
        source: "pip-audit",
        title: `Vulnerable Python package: ${dep.name}==${dep.version} (${v.id || "CVE"})`,
        explanation: `${v.description || "Known vulnerability in Python dependency."}${fixHint}`,
        suggestedDiff: "",
        ruleId: v.id || dep.name,
      });
    }
  }
  return findings;
}

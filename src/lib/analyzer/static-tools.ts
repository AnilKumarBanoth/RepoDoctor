import type { RepoInspection } from "@/lib/analyzer/detect";
import {
  parseBanditJson,
  parseEslintJson,
  parseNpmAuditJson,
  parsePipAuditJson,
  parseSemgrepJson,
  type RawFinding,
} from "@/lib/analyzer/parsers";
import { checkDockerAvailability, runInDockerSandbox } from "@/lib/sandbox/docker-runner";
import type { IssueSource, StaticToolReport } from "@/types/repodoctor";

export {
  parseBanditJson,
  parseEslintJson,
  parseNpmAuditJson,
  parsePipAuditJson,
  parseSemgrepJson,
  type RawFinding,
};

function makeSkippedReport(
  tool: StaticToolReport["tool"],
  message: string
): StaticToolReport {
  return {
    tool,
    status: "skipped",
    findingsCount: 0,
    message,
    durationMs: 0,
  };
}

export async function runStaticAnalysisTools(params: {
  repoDir: string;
  inspection: RepoInspection;
  sandboxMode: "docker" | "local-static";
  sandboxImage: string;
  timeoutMs: number;
}): Promise<{ findings: RawFinding[]; reports: StaticToolReport[] }> {
  const hasJsTs =
    params.inspection.languages.includes("TypeScript") ||
    params.inspection.languages.includes("JavaScript");
  const hasPython = params.inspection.languages.includes("Python");

  if (params.sandboxMode !== "docker") {
    const note =
      "Running in local-static mode (Docker disabled). Static container tools skipped; using AI source review.";
    return {
      findings: [],
      reports: [
        makeSkippedReport("eslint", note),
        makeSkippedReport("bandit", note),
        makeSkippedReport("semgrep", note),
        makeSkippedReport("npm-audit", note),
        makeSkippedReport("pip-audit", note),
      ],
    };
  }

  const dockerStatus = await checkDockerAvailability(params.sandboxImage);
  if (!dockerStatus.daemonAvailable || !dockerStatus.imageAvailable) {
    const reason = dockerStatus.reason || "Docker sandbox unavailable.";
    return {
      findings: [],
      reports: [
        makeSkippedReport("eslint", reason),
        makeSkippedReport("bandit", reason),
        makeSkippedReport("semgrep", reason),
        makeSkippedReport("npm-audit", reason),
        makeSkippedReport("pip-audit", reason),
      ],
    };
  }

  const findings: RawFinding[] = [];
  const reports: StaticToolReport[] = [];

  async function execTool(
    tool: StaticToolReport["tool"],
    applicable: boolean,
    skipReason: string,
    shellCommand: string,
    parser: (stdout: string) => RawFinding[]
  ) {
    if (!applicable) {
      reports.push(makeSkippedReport(tool, skipReason));
      return;
    }
    const start = Date.now();
    try {
      const res = await runInDockerSandbox({
        image: params.sandboxImage,
        repoDir: params.repoDir,
        shellCommand,
        timeoutMs: params.timeoutMs,
        readOnlyWorkspace: true,
      });
      const parsed = parser(res.stdout);
      findings.push(...parsed);
      reports.push({
        tool,
        status: "ran",
        findingsCount: parsed.length,
        message:
          parsed.length > 0
            ? `Found ${parsed.length} issue(s) inside isolated container.`
            : "Completed with 0 issues.",
        durationMs: Date.now() - start,
      });
    } catch (err) {
      reports.push({
        tool,
        status: "failed",
        findingsCount: 0,
        message: err instanceof Error ? err.message : "Tool execution failed.",
        durationMs: Date.now() - start,
      });
    }
  }

  await execTool(
    "eslint",
    hasJsTs,
    "No JavaScript/TypeScript files detected.",
    "eslint . --format json --no-error-on-unmatched-pattern --ext .js,.jsx,.ts,.tsx,.mjs,.cjs || true",
    (stdout) => parseEslintJson(stdout, params.repoDir).slice(0, 60)
  );

  await execTool(
    "bandit",
    hasPython,
    "No Python files detected.",
    "bandit -r . -f json -q || true",
    (stdout) => parseBanditJson(stdout, params.repoDir).slice(0, 60)
  );

  await execTool(
    "semgrep",
    true,
    "Not applicable",
    "semgrep --config auto --json --quiet . || true",
    (stdout) => parseSemgrepJson(stdout, params.repoDir).slice(0, 60)
  );

  await execTool(
    "npm-audit",
    params.inspection.hasPackageLock,
    "No package-lock.json found (required for offline npm audit).",
    "npm audit --json --offline || true",
    (stdout) => parseNpmAuditJson(stdout).slice(0, 40)
  );

  await execTool(
    "pip-audit",
    params.inspection.hasRequirementsTxt,
    "No requirements.txt found.",
    "pip-audit -r requirements.txt -f json --local || true",
    (stdout) => parsePipAuditJson(stdout).slice(0, 40)
  );

  return { findings, reports };
}

export function tagSource(source: IssueSource, list: RawFinding[]): RawFinding[] {
  return list.map((item) => ({ ...item, source }));
}

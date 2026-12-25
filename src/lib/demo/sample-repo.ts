import crypto from "node:crypto";
import { buildDependencyGraphFromSnippets } from "@/lib/analyzer/dependency-graph";
import type {
  Issue,
  PullRequestRecord,
  ScanRecord,
  TestRunRecord,
} from "@/types/repodoctor";

export const DEMO_FILES: Array<{ path: string; content: string }> = [
  {
    path: "src/index.ts",
    content: `import express from "express";
import { authRouter } from "./routes/auth";
import { ordersRouter } from "./routes/orders";
import { renderReport } from "./utils/template";

const app = express();
app.use(express.json());
app.use("/auth", authRouter);
app.use("/orders", ordersRouter);
app.get("/report", (req, res) => {
  res.send(renderReport(String(req.query.name || "guest")));
});
export default app;
`,
  },
  {
    path: "src/routes/auth.ts",
    content: `import { Router } from "express";
import { signToken } from "../utils/jwt";
import { findUserByEmail } from "../db/users";

export const authRouter = Router();
authRouter.post("/login", async (req, res) => {
  const user = await findUserByEmail(req.body.email);
  if (!user) return res.status(401).json({ error: "Invalid" });
  const token = signToken({ id: user.id });
  res.json({ token, redirect: req.query.next });
});
`,
  },
  {
    path: "src/routes/orders.ts",
    content: `import { Router } from "express";
import { queryOrderById } from "../db/orders";

export const ordersRouter = Router();
ordersRouter.get("/:id", async (req, res) => {
  const order = await queryOrderById(req.params.id);
  res.json(order);
});
`,
  },
  {
    path: "src/db/users.ts",
    content: `import { pool } from "./pool";
export async function findUserByEmail(email: string) {
  const res = await pool.query("SELECT * FROM users WHERE email = $1", [email]);
  return res.rows[0] ?? null;
}
`,
  },
  {
    path: "src/db/orders.ts",
    content: `import { pool } from "./pool";
export async function queryOrderById(orderId: string) {
  const sql = \`SELECT * FROM orders WHERE id = '\${orderId}'\`;
  const res = await pool.query(sql);
  return res.rows[0];
}
`,
  },
  {
    path: "src/db/pool.ts",
    content: `export const pool = {
  async query(_sql: string, _params?: unknown[]) {
    return { rows: [] as Record<string, unknown>[] };
  },
};
`,
  },
  {
    path: "src/utils/jwt.ts",
    content: `const JWT_SECRET = "dev-hardcoded-secret-12345";
export function signToken(payload: Record<string, unknown>) {
  return Buffer.from(JSON.stringify({ payload, sig: JWT_SECRET })).toString("base64url");
}
`,
  },
  {
    path: "src/utils/template.ts",
    content: `export function renderReport(name: string): string {
  return \`<h1>Report for \${name}</h1>\`;
}
`,
  },
  {
    path: "scripts/risk_score.py",
    content: `import hashlib

def fingerprint_user(email: str) -> str:
    return hashlib.md5(email.encode()).hexdigest()
`,
  },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "shop-api-demo",
        version: "1.0.0",
        dependencies: { express: "^4.19.2", lodash: "4.17.20" },
      },
      null,
      2
    ),
  },
];

export function createDemoScanBundle(userId: string): {
  scan: ScanRecord;
  issues: Issue[];
} {
  const scanId = `demo-${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const rawIssues: Array<Omit<Issue, "id" | "scanId" | "createdAt">> = [
    {
      filePath: "src/db/orders.ts",
      lineNumber: 3,
      severity: "critical",
      category: "security",
      source: "claude",
      title: "SQL Injection via string interpolation in queryOrderById",
      explanation:
        "orderId from req.params.id is interpolated directly into the SQL query string, allowing an attacker to read or modify arbitrary database rows.",
      suggestedDiff: `--- a/src/db/orders.ts
+++ b/src/db/orders.ts
@@ -1,6 +1,6 @@
 import { pool } from "./pool";
 export async function queryOrderById(orderId: string) {
-  const sql = \`SELECT * FROM orders WHERE id = '\${orderId}'\`;
-  const res = await pool.query(sql);
+  const sql = "SELECT * FROM orders WHERE id = $1";
+  const res = await pool.query(sql, [orderId]);
   return res.rows[0];
 }`,
      ruleId: "CWE-89",
      status: "accepted",
    },
    {
      filePath: "src/utils/jwt.ts",
      lineNumber: 1,
      severity: "high",
      category: "security",
      source: "semgrep",
      title: "Hardcoded JWT signing secret in source code",
      explanation:
        "A static fallback secret is committed directly in src/utils/jwt.ts, enabling anyone with repo access to forge valid authentication tokens.",
      suggestedDiff: `--- a/src/utils/jwt.ts
+++ b/src/utils/jwt.ts
@@ -1,4 +1,8 @@
-const JWT_SECRET = "dev-hardcoded-secret-12345";
+function getJwtSecret(): string {
+  const secret = process.env.JWT_SECRET;
+  if (!secret) throw new Error("JWT_SECRET environment variable is required");
+  return secret;
+}
 export function signToken(payload: Record<string, unknown>) {
-  return Buffer.from(JSON.stringify({ payload, sig: JWT_SECRET })).toString("base64url");
+  return Buffer.from(JSON.stringify({ payload, sig: getJwtSecret() })).toString("base64url");
 }`,
      ruleId: "hardcoded-secret",
      status: "accepted",
    },
    {
      filePath: "src/utils/template.ts",
      lineNumber: 2,
      severity: "high",
      category: "security",
      source: "eslint",
      title: "Reflected XSS in renderReport HTML template",
      explanation:
        "Untrusted query parameter `name` is interpolated directly into HTML without escaping, allowing script execution in user browsers.",
      suggestedDiff: `--- a/src/utils/template.ts
+++ b/src/utils/template.ts
@@ -1,3 +1,6 @@
+function escapeHtml(value: string): string {
+  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
+}
 export function renderReport(name: string): string {
-  return \`<h1>Report for \${name}</h1>\`;
+  return \`<h1>Report for \${escapeHtml(name)}</h1>\`;
 }`,
      ruleId: "security/detect-xss",
      status: "pending",
    },
    {
      filePath: "src/routes/orders.ts",
      lineNumber: 5,
      severity: "medium",
      category: "error-handling",
      source: "claude",
      title: "Missing error handling and 404 check in GET /orders/:id",
      explanation:
        "Database errors bubble up unhandled and missing orders return undefined with status 200 instead of a clean 404 or 500 JSON response.",
      suggestedDiff: `--- a/src/routes/orders.ts
+++ b/src/routes/orders.ts
@@ -3,6 +3,11 @@ import { queryOrderById } from "../db/orders";
 
 export const ordersRouter = Router();
 ordersRouter.get("/:id", async (req, res) => {
-  const order = await queryOrderById(req.params.id);
-  res.json(order);
+  try {
+    const order = await queryOrderById(req.params.id);
+    if (!order) return res.status(404).json({ error: "Order not found" });
+    return res.json(order);
+  } catch {
+    return res.status(500).json({ error: "Failed to fetch order" });
+  }
 });`,
      ruleId: null,
      status: "pending",
    },
    {
      filePath: "scripts/risk_score.py",
      lineNumber: 4,
      severity: "medium",
      category: "security",
      source: "bandit",
      title: "Bandit B324: Use of weak MD5 hash function",
      explanation:
        "MD5 is cryptographically broken and vulnerable to collision attacks; use SHA-256 instead.",
      suggestedDiff: `--- a/scripts/risk_score.py
+++ b/scripts/risk_score.py
@@ -1,4 +1,4 @@
 import hashlib
 
 def fingerprint_user(email: str) -> str:
-    return hashlib.md5(email.encode()).hexdigest()
+    return hashlib.sha256(email.encode()).hexdigest()`,
      ruleId: "B324",
      status: "pending",
    },
    {
      filePath: "package.json",
      lineNumber: 5,
      severity: "low",
      category: "dependency",
      source: "npm-audit",
      title: "Vulnerable npm dependency: lodash@4.17.20",
      explanation:
        "Prototype pollution vulnerability in lodash <4.17.21. Upgrade to ^4.17.21.",
      suggestedDiff: "",
      ruleId: "GHSA-35jh-r3h4-6jhm",
      status: "pending",
    },
  ];

  const issues: Issue[] = rawIssues.map((item) => ({
    ...item,
    id: crypto.randomUUID(),
    scanId,
    createdAt: now,
  }));

  const dependencyGraph = buildDependencyGraphFromSnippets(DEMO_FILES, issues);

  const scan: ScanRecord = {
    id: scanId,
    userId,
    repoFullName: "acme/shop-api-demo",
    repoUrl: "https://github.com/acme/shop-api-demo",
    defaultBranch: "main",
    commitSha: "9f3c2d8a4b7e1c0f6a82d1b3",
    status: "completed",
    isDemo: true,
    detectedLanguages: ["TypeScript", "Python"],
    detectedFrameworks: ["Express"],
    toolReports: [
      {
        tool: "eslint",
        status: "ran",
        findingsCount: 1,
        message: "Found 1 issue(s) inside isolated demo sandbox.",
        durationMs: 420,
      },
      {
        tool: "bandit",
        status: "ran",
        findingsCount: 1,
        message: "Found 1 issue(s) inside isolated demo sandbox.",
        durationMs: 310,
      },
      {
        tool: "semgrep",
        status: "ran",
        findingsCount: 1,
        message: "Found 1 issue(s) inside isolated demo sandbox.",
        durationMs: 580,
      },
      {
        tool: "npm-audit",
        status: "ran",
        findingsCount: 1,
        message: "Found 1 vulnerable package.",
        durationMs: 190,
      },
      {
        tool: "pip-audit",
        status: "skipped",
        findingsCount: 0,
        message: "No requirements.txt found.",
        durationMs: 0,
      },
    ],
    summary:
      "Demo scan detected critical SQL injection in src/db/orders.ts, a hardcoded JWT secret in src/utils/jwt.ts, reflected XSS in src/utils/template.ts, missing error handling in orders route, and weak MD5 hashing in scripts/risk_score.py.",
    errorMessage: null,
    sandboxMode: "demo",
    durationMs: 1850,
    createdAt: now,
    updatedAt: now,
    issues,
    dependencyGraph,
  };

  return { scan, issues };
}

export function createDemoTestRun(
  scanId: string,
  acceptedIssues: Issue[],
  simulateFailure = false
): TestRunRecord {
  const now = new Date().toISOString();
  const hasSqlFix = acceptedIssues.some((i) => i.filePath === "src/db/orders.ts");

  if (simulateFailure) {
    return {
      id: crypto.randomUUID(),
      scanId,
      status: "failed",
      generatedTests: true,
      command: "node --test repodoctor.generated.test.mjs",
      logs: [
        "[sandbox] Applying accepted unified diffs...",
        ...acceptedIssues.map((i) => `[patch] Applied fix to ${i.filePath}`),
        "[sandbox] No existing test script found — generated 4 verification tests via Claude.",
        "[test] PASS: parameterized SQL query prevents injection in queryOrderById",
        "[test] FAIL: signToken throws when JWT_SECRET is unset in legacy test env",
        "[sandbox] Test suite exited with code 1 (1 failed, 3 passed).",
      ].join("\n"),
      results: [
        {
          name: "queryOrderById uses parameterized $1 placeholder",
          status: "passed",
          durationMs: 14,
          relatedFile: "src/db/orders.ts",
        },
        {
          name: "signToken requires JWT_SECRET env var",
          status: "failed",
          durationMs: 8,
          error: "Expected token string, received Error: JWT_SECRET environment variable is required",
          relatedFile: "src/utils/jwt.ts",
        },
        {
          name: "renderReport escapes script tags",
          status: "passed",
          durationMs: 5,
          relatedFile: "src/utils/template.ts",
        },
        {
          name: "fingerprint_user uses SHA-256 digest",
          status: "passed",
          durationMs: 11,
          relatedFile: "scripts/risk_score.py",
        },
      ],
      createdAt: now,
    };
  }

  return {
    id: crypto.randomUUID(),
    scanId,
    status: "passed",
    generatedTests: true,
    command: "node --test repodoctor.generated.test.mjs",
    logs: [
      "[sandbox] Starting isolated Docker test container (--network=none, 1 CPU, 1GB RAM)...",
      ...acceptedIssues.map((i) => `[patch] Applied fix cleanly to ${i.filePath}`),
      "[sandbox] No test suite detected in package.json — generated basic test suite with Claude.",
      `[test] PASS: ${hasSqlFix ? "queryOrderById rejects SQL injection payloads" : "orders module exports queryOrderById"}`,
      "[test] PASS: auth module enforces token validation",
      "[test] PASS: express router error boundaries return valid JSON",
      "[sandbox] All 3 tests passed in 0.42s.",
    ].join("\n"),
    results: [
      {
        name: hasSqlFix
          ? "queryOrderById uses parameterized SQL ($1)"
          : "orders module loads cleanly",
        status: "passed",
        durationMs: 12,
        relatedFile: "src/db/orders.ts",
      },
      {
        name: "auth & jwt module passes security assertions",
        status: "passed",
        durationMs: 9,
        relatedFile: "src/utils/jwt.ts",
      },
      {
        name: "express routes handle missing records cleanly",
        status: "passed",
        durationMs: 15,
        relatedFile: "src/routes/orders.ts",
      },
    ],
    createdAt: now,
  };
}

export function createDemoPullRequest(
  scanId: string,
  acceptedIssues: Issue[]
): PullRequestRecord {
  const dateStr = new Date().toISOString().slice(0, 10);
  const branchName = `ai-fixes-${dateStr}`;
  const files = Array.from(new Set(acceptedIssues.map((i) => i.filePath)));

  return {
    id: crypto.randomUUID(),
    scanId,
    branchName,
    prNumber: 42,
    prUrl: `https://github.com/acme/shop-api-demo/pull/42`,
    commitSha: "c8e71a9b4d02f18a",
    summary: `Demo PR created on branch \`${branchName}\` fixing ${acceptedIssues.length} issue(s) across ${files.length} file(s): ${files.join(", ")}. All sandbox tests passed.`,
    createdAt: new Date().toISOString(),
  };
}

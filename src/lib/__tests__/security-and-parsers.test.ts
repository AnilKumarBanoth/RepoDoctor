import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  parseBanditJson,
  parseEslintJson,
  parseNpmAuditJson,
  parsePipAuditJson,
  parseSemgrepJson,
} from "../analyzer/parsers.ts";
import {
  decryptSecret,
  encryptSecret,
  signPayload,
  verifySignedPayload,
} from "../security/crypto.ts";
import {
  sanitizeBranchName,
  validateGitHubRepoUrl,
  validateRepoSizeKb,
} from "../security/validation.ts";

test("AES-256-GCM encryption roundtrip and tamper rejection", () => {
  const key = crypto.randomBytes(32).toString("hex");
  const secret = "gho_superSecretGitHubToken123";
  const encrypted = encryptSecret(secret, key);

  assert.notEqual(encrypted, secret);
  assert.ok(encrypted.startsWith("v1:"));
  assert.equal(decryptSecret(encrypted, key), secret);

  // Tamper with auth tag/ciphertext
  const parts = encrypted.split(":");
  parts[3] = parts[3].slice(0, -2) + "AA";
  assert.throws(() => decryptSecret(parts.join(":"), key));
});

test("HMAC signed payload verification and tamper rejection", () => {
  const secret = "test-session-secret";
  const token = signPayload({ userId: "u1", login: "octocat" }, secret);
  const decoded = verifySignedPayload<{ userId: string; login: string }>(token, secret);
  assert.deepEqual(decoded, { userId: "u1", login: "octocat" });

  assert.equal(verifySignedPayload(token + "x", secret), null);
  assert.equal(verifySignedPayload(token, "wrong-secret"), null);
});

test("validateGitHubRepoUrl accepts canonical GitHub HTTPS URLs and blocks unsafe inputs", () => {
  const ok = validateGitHubRepoUrl("https://github.com/vercel/next.js.git");
  assert.equal(ok.owner, "vercel");
  assert.equal(ok.repo, "next.js");
  assert.equal(ok.fullName, "vercel/next.js");
  assert.equal(ok.canonicalUrl, "https://github.com/vercel/next.js");

  const unsafeInputs = [
    "",
    "http://github.com/vercel/next.js",
    "ssh://git@github.com/vercel/next.js.git",
    "file:///etc/passwd",
    "https://evil.com/vercel/next.js",
    "https://user:pass@github.com/vercel/next.js",
    "https://github.com/vercel/next.js?foo=bar",
    "https://github.com/vercel/next.js#hash",
    "https://github.com/vercel/../evil",
    "https://github.com/vercel",
    "https://github.com/vercel/next.js/tree/main",
  ];

  for (const input of unsafeInputs) {
    assert.throws(() => validateGitHubRepoUrl(input), `Expected rejection for: ${input}`);
  }
});

test("validateRepoSizeKb and sanitizeBranchName enforce limits", () => {
  assert.doesNotThrow(() => validateRepoSizeKb(50 * 1024, 50));
  assert.throws(() => validateRepoSizeKb(51 * 1024, 50));

  assert.equal(sanitizeBranchName("feature/auth-fix"), "feature/auth-fix");
  assert.throws(() => sanitizeBranchName("-rf"));
  assert.throws(() => sanitizeBranchName("main..evil"));
  assert.throws(() => sanitizeBranchName("main; rm -rf /"));
});

test("Static tool parsers convert ESLint, Bandit, Semgrep, npm-audit, and pip-audit JSON", () => {
  const eslintJson = JSON.stringify([
    {
      filePath: "/workspace/src/app.ts",
      messages: [
        {
          ruleId: "no-eval",
          severity: 2,
          message: "eval can be harmful.",
          line: 14,
        },
      ],
    },
  ]);
  const eslintRes = parseEslintJson(eslintJson, "/tmp/repo");
  assert.equal(eslintRes.length, 1);
  assert.equal(eslintRes[0].filePath, "src/app.ts");
  assert.equal(eslintRes[0].severity, "high");
  assert.equal(eslintRes[0].category, "security");

  const banditJson = JSON.stringify({
    results: [
      {
        filename: "/workspace/api/auth.py",
        line_number: 42,
        issue_severity: "HIGH",
        issue_text: "Use of weak MD5 hash.",
        test_id: "B324",
        test_name: "hashlib",
      },
    ],
  });
  const banditRes = parseBanditJson(banditJson, "/tmp/repo");
  assert.equal(banditRes.length, 1);
  assert.equal(banditRes[0].filePath, "api/auth.py");
  assert.equal(banditRes[0].lineNumber, 42);
  assert.equal(banditRes[0].severity, "high");

  const semgrepJson = JSON.stringify({
    results: [
      {
        check_id: "javascript.express.security.audit.xss",
        path: "src/server.js",
        start: { line: 9 },
        extra: { severity: "ERROR", message: "Reflected XSS risk" },
      },
    ],
  });
  const semgrepRes = parseSemgrepJson(semgrepJson, "/tmp/repo");
  assert.equal(semgrepRes.length, 1);
  assert.equal(semgrepRes[0].source, "semgrep");

  const npmAuditJson = JSON.stringify({
    vulnerabilities: {
      lodash: {
        name: "lodash",
        severity: "critical",
        via: [{ title: "Prototype Pollution in lodash" }],
      },
    },
  });
  const npmRes = parseNpmAuditJson(npmAuditJson);
  assert.equal(npmRes.length, 1);
  assert.equal(npmRes[0].severity, "critical");

  const pipAuditJson = JSON.stringify({
    dependencies: [
      {
        name: "requests",
        version: "2.25.0",
        vulns: [{ id: "CVE-2023-32681", description: "Leak of Proxy-Authorization header" }],
      },
    ],
  });
  const pipRes = parsePipAuditJson(pipAuditJson);
  assert.equal(pipRes.length, 1);
  assert.equal(pipRes[0].source, "pip-audit");
});

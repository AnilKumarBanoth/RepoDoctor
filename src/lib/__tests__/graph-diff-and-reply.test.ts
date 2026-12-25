import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseAndValidateClaudeReply } from "../ai/reply-parser.ts";
import { buildDependencyGraphFromSnippets } from "../analyzer/dependency-graph.ts";
import { applyUnifiedDiffToRepo, resolveSafeRepoPath } from "../sandbox/apply-diffs.ts";

test("parseAndValidateClaudeReply handles fenced JSON and malformed replies safely", () => {
  const validReply = `\`\`\`json
  {
    "summary": "Found one SQL injection issue.",
    "issues": [
      {
        "file": "src/db.ts",
        "line": "10",
        "severity": "critical",
        "category": "security",
        "title": "SQL injection",
        "explanation": "Unsanitized input in query.",
        "suggestedDiff": "--- a/src/db.ts\\n+++ b/src/db.ts\\n@@ -1 +1 @@\\n-bad\\n+good"
      }
    ]
  }
  \`\`\``;

  const parsed = parseAndValidateClaudeReply(validReply);
  assert.equal(parsed.issues.length, 1);
  assert.equal(parsed.issues[0].line, 10);
  assert.equal(parsed.malformedWarning, undefined);

  const malformed = parseAndValidateClaudeReply("Not valid JSON at all!");
  assert.equal(malformed.issues.length, 0);
  assert.ok(malformed.malformedWarning);
});

test("buildDependencyGraphFromSnippets links imports, assigns health colors, and groups >300 files", () => {
  const graph = buildDependencyGraphFromSnippets(
    [
      { path: "src/index.ts", content: `import { helper } from "./utils/helper";` },
      { path: "src/utils/helper.ts", content: `export const helper = () => 1;` },
      { path: "src/clean.ts", content: `export const ok = true;` },
    ],
    [
      { filePath: "src/index.ts", severity: "critical" },
      { filePath: "src/utils/helper.ts", severity: "medium" },
    ]
  );

  assert.equal(graph.groupedByFolder, false);
  assert.equal(graph.links.length, 1);
  assert.deepEqual(graph.links[0], {
    source: "src/index.ts",
    target: "src/utils/helper.ts",
    weight: 1,
  });

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("src/index.ts")?.health, "bug");
  assert.equal(byId.get("src/utils/helper.ts")?.health, "warning");
  assert.equal(byId.get("src/clean.ts")?.health, "healthy");

  // >300 files triggers folder grouping
  const manyFiles = Array.from({ length: 320 }, (_, idx) => ({
    path: `src/mod${idx % 5}/file${idx}.ts`,
    content: `export const v = ${idx};`,
  }));
  const grouped = buildDependencyGraphFromSnippets(manyFiles, []);
  assert.equal(grouped.groupedByFolder, true);
  assert.equal(grouped.nodes.length, 5);
});

test("applyUnifiedDiffToRepo applies valid patches and blocks path traversal", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rd-diff-test-"));
  try {
    const filePath = path.join(tmpDir, "app.ts");
    await fs.writeFile(filePath, 'const secret = "hardcoded";\nexport default secret;\n', "utf8");

    assert.throws(() => resolveSafeRepoPath(tmpDir, "../../etc/passwd"));

    const diff = `--- a/app.ts
+++ b/app.ts
@@ -1,2 +1,2 @@
-const secret = "hardcoded";
+const secret = process.env.SECRET || "";
 export default secret;`;

    const res = await applyUnifiedDiffToRepo(tmpDir, "issue-1", "app.ts", diff);
    assert.equal(res.applied, true);

    const updated = await fs.readFile(filePath, "utf8");
    assert.ok(updated.includes("process.env.SECRET"));

    const traversalDiff = `--- a/../../evil.txt
+++ b/../../evil.txt
@@ -1 +1 @@
-a
+b`;
    const blocked = await applyUnifiedDiffToRepo(tmpDir, "issue-2", "../../evil.txt", traversalDiff);
    assert.equal(blocked.applied, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

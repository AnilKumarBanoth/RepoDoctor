import fs from "node:fs/promises";
import path from "node:path";
import type {
  DependencyGraph,
  DependencyLink,
  DependencyNode,
  Issue,
  NodeHealth,
  Severity,
} from "@/types/repodoctor";

const CODE_EXTS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".py"];
const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if ([".ts", ".tsx", ".mts"].includes(ext)) return "TypeScript";
  if ([".js", ".jsx", ".mjs", ".cjs"].includes(ext)) return "JavaScript";
  if (ext === ".py") return "Python";
  if (ext === ".json") return "JSON";
  return "Other";
}

function getFolderKey(filePath: string): string {
  const parts = filePath.split("/");
  if (parts.length <= 1) return "(root)";
  if (parts.length === 2) return parts[0];
  return `${parts[0]}/${parts[1]}`;
}

function extractRawImports(content: string, ext: string): string[] {
  const imports = new Set<string>();

  if (ext === ".py") {
    const pyFrom = /^\s*from\s+([.\w]+)\s+import\s+/gm;
    const pyImport = /^\s*import\s+([\w.]+)/gm;
    let m: RegExpExecArray | null;
    while ((m = pyFrom.exec(content)) !== null) imports.add(m[1]);
    while ((m = pyImport.exec(content)) !== null) imports.add(m[1]);
    return Array.from(imports);
  }

  const esmRegex = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const reqRegex = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  const dynRegex = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

  let m: RegExpExecArray | null;
  while ((m = esmRegex.exec(content)) !== null) imports.add(m[1]);
  while ((m = reqRegex.exec(content)) !== null) imports.add(m[1]);
  while ((m = dynRegex.exec(content)) !== null) imports.add(m[1]);

  return Array.from(imports);
}

function resolveInternalImport(
  fromFile: string,
  specifier: string,
  fileSet: Set<string>
): string | null {
  const normalized = specifier.trim();
  let candidateBase: string | null = null;

  if (normalized.startsWith("@/")) {
    candidateBase = `src/${normalized.slice(2)}`;
  } else if (normalized.startsWith("./") || normalized.startsWith("../")) {
    const dir = path.posix.dirname(fromFile);
    candidateBase = path.posix.normalize(path.posix.join(dir, normalized));
  } else if (fromFile.endsWith(".py") && normalized.startsWith(".")) {
    const dir = path.posix.dirname(fromFile);
    const cleaned = normalized.replace(/^\.+/, "").replace(/\./g, "/");
    candidateBase = cleaned ? path.posix.join(dir, cleaned) : null;
  } else if (fromFile.endsWith(".py") && normalized.includes(".")) {
    candidateBase = normalized.replace(/\./g, "/");
  }

  if (!candidateBase) return null;

  const candidates = [
    candidateBase,
    ...CODE_EXTS.map((ext) => `${candidateBase}${ext}`),
    ...CODE_EXTS.map((ext) => `${candidateBase}/index${ext}`),
    `${candidateBase}/__init__.py`,
  ];

  for (const c of candidates) {
    const clean = c.replace(/^\/+/, "");
    if (fileSet.has(clean) && clean !== fromFile) {
      return clean;
    }
  }
  return null;
}

function healthFromSeverity(maxSeverity: Severity | null): NodeHealth {
  if (!maxSeverity) return "healthy";
  if (maxSeverity === "critical" || maxSeverity === "high") return "bug";
  if (maxSeverity === "medium" || maxSeverity === "low") return "warning";
  return "healthy";
}

export function buildDependencyGraphFromSnippets(
  files: Array<{ path: string; content: string }>,
  issues: Array<Pick<Issue, "filePath" | "severity">>
): DependencyGraph {
  const codeFiles = files.filter((f) =>
    CODE_EXTS.includes(path.extname(f.path).toLowerCase())
  );
  const allFileSet = new Set(files.map((f) => f.path));

  // Map issues to files
  const issuesByFile = new Map<string, { count: number; maxSev: Severity | null }>();
  for (const issue of issues) {
    const prev = issuesByFile.get(issue.filePath) ?? { count: 0, maxSev: null };
    const nextMax =
      !prev.maxSev || SEVERITY_RANK[issue.severity] > SEVERITY_RANK[prev.maxSev]
        ? issue.severity
        : prev.maxSev;
    issuesByFile.set(issue.filePath, { count: prev.count + 1, maxSev: nextMax });
  }

  const rawLinks: DependencyLink[] = [];
  const seenEdges = new Set<string>();

  for (const file of codeFiles) {
    const ext = path.extname(file.path).toLowerCase();
    const specs = extractRawImports(file.content, ext);
    for (const spec of specs) {
      const target = resolveInternalImport(file.path, spec, allFileSet);
      if (target) {
        const key = `${file.path}->${target}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          rawLinks.push({ source: file.path, target, weight: 1 });
        }
      }
    }
  }

  // Group by folder when repository exceeds 300 files for 3D rendering performance
  const shouldGroup = files.length > 300 || codeFiles.length > 300;
  if (!shouldGroup) {
    const nodes: DependencyNode[] = codeFiles.slice(0, 300).map((f) => {
      const meta = issuesByFile.get(f.path);
      const maxSeverity = meta?.maxSev ?? null;
      return {
        id: f.path,
        label: path.posix.basename(f.path),
        folder: getFolderKey(f.path),
        language: detectLanguage(f.path),
        fileCount: 1,
        grouped: false,
        health: healthFromSeverity(maxSeverity),
        issueCount: meta?.count ?? 0,
        maxSeverity,
      };
    });

    const nodeIds = new Set(nodes.map((n) => n.id));
    return {
      nodes,
      links: rawLinks.filter((l) => nodeIds.has(l.source) && nodeIds.has(l.target)),
      groupedByFolder: false,
      totalFilesScanned: files.length,
    };
  }

  // Folder aggregation
  const folderMap = new Map<
    string,
    {
      files: number;
      languages: Map<string, number>;
      issueCount: number;
      maxSeverity: Severity | null;
    }
  >();

  for (const f of codeFiles) {
    const folder = getFolderKey(f.path);
    const entry = folderMap.get(folder) ?? {
      files: 0,
      languages: new Map<string, number>(),
      issueCount: 0,
      maxSeverity: null,
    };
    entry.files += 1;
    const lang = detectLanguage(f.path);
    entry.languages.set(lang, (entry.languages.get(lang) ?? 0) + 1);

    const meta = issuesByFile.get(f.path);
    if (meta) {
      entry.issueCount += meta.count;
      if (
        meta.maxSev &&
        (!entry.maxSeverity || SEVERITY_RANK[meta.maxSev] > SEVERITY_RANK[entry.maxSeverity])
      ) {
        entry.maxSeverity = meta.maxSev;
      }
    }
    folderMap.set(folder, entry);
  }

  const nodes: DependencyNode[] = Array.from(folderMap.entries()).map(([folder, info]) => {
    const topLang =
      Array.from(info.languages.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "Mixed";
    return {
      id: folder,
      label: `${folder} (${info.files})`,
      folder,
      language: topLang,
      fileCount: info.files,
      grouped: true,
      health: healthFromSeverity(info.maxSeverity),
      issueCount: info.issueCount,
      maxSeverity: info.maxSeverity,
    };
  });

  const linkWeights = new Map<string, number>();
  for (const l of rawLinks) {
    const srcFolder = getFolderKey(l.source);
    const dstFolder = getFolderKey(l.target);
    if (srcFolder === dstFolder) continue;
    const key = `${srcFolder}->${dstFolder}`;
    linkWeights.set(key, (linkWeights.get(key) ?? 0) + 1);
  }

  const links: DependencyLink[] = Array.from(linkWeights.entries()).map(([key, weight]) => {
    const [source, target] = key.split("->");
    return { source, target, weight };
  });

  return {
    nodes,
    links,
    groupedByFolder: true,
    totalFilesScanned: files.length,
  };
}

export async function buildDependencyGraphFromRepo(
  repoDir: string,
  filePaths: string[],
  issues: Array<Pick<Issue, "filePath" | "severity">>
): Promise<DependencyGraph> {
  const codeFiles = filePaths
    .filter((f) => CODE_EXTS.includes(path.extname(f).toLowerCase()))
    .slice(0, 600);

  const loaded: Array<{ path: string; content: string }> = [];
  for (const relPath of codeFiles) {
    try {
      const abs = path.join(repoDir, relPath);
      const stat = await fs.stat(abs);
      if (stat.size > 200_000) continue;
      const content = await fs.readFile(abs, "utf8");
      loaded.push({ path: relPath, content });
    } catch {
      // Ignore unreadable files
    }
  }

  // Include non-code files in totalFilesScanned accurately
  const allEntries = [
    ...loaded,
    ...filePaths
      .filter((f) => !CODE_EXTS.includes(path.extname(f).toLowerCase()))
      .map((p) => ({ path: p, content: "" })),
  ];

  return buildDependencyGraphFromSnippets(allEntries, issues);
}

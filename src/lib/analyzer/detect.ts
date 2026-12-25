import fs from "node:fs/promises";
import path from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "out",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "target",
  "vendor",
]);

export interface RepoInspection {
  languages: string[];
  frameworks: string[];
  files: string[];
  hasPackageJson: boolean;
  hasPackageLock: boolean;
  hasRequirementsTxt: boolean;
  hasPyprojectToml: boolean;
}

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".mts": "TypeScript",
  ".cts": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".cjs": "JavaScript",
  ".py": "Python",
  ".go": "Go",
  ".rs": "Rust",
  ".java": "Java",
  ".rb": "Ruby",
  ".php": "PHP",
  ".cs": "C#",
  ".sql": "SQL",
};

export async function inspectRepository(repoDir: string, maxFiles = 2000): Promise<RepoInspection> {
  const files: string[] = [];
  const langCounts = new Map<string, number>();

  async function walk(currentDir: string, relBase: string) {
    if (files.length >= maxFiles) return;
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;

      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          await walk(path.join(currentDir, entry.name), relPath);
        }
      } else if (entry.isFile()) {
        files.push(relPath);
        const ext = path.extname(entry.name).toLowerCase();
        const lang = EXT_TO_LANG[ext];
        if (lang) {
          langCounts.set(lang, (langCounts.get(lang) ?? 0) + 1);
        }
      }
    }
  }

  await walk(repoDir, "");

  const fileSet = new Set(files);
  const frameworks = new Set<string>();
  const hasPackageJson = fileSet.has("package.json");
  const hasPackageLock = fileSet.has("package-lock.json");
  const hasRequirementsTxt = fileSet.has("requirements.txt");
  const hasPyprojectToml = fileSet.has("pyproject.toml");

  if (hasPackageJson) {
    try {
      const rawPkg = await fs.readFile(path.join(repoDir, "package.json"), "utf8");
      const pkg = JSON.parse(rawPkg) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (allDeps.next) frameworks.add("Next.js");
      if (allDeps.react) frameworks.add("React");
      if (allDeps.express) frameworks.add("Express");
      if (allDeps.fastify) frameworks.add("Fastify");
      if (allDeps["@nestjs/core"]) frameworks.add("NestJS");
      if (allDeps.vue) frameworks.add("Vue");
      if (allDeps.svelte) frameworks.add("Svelte");
      if (allDeps.tailwindcss) frameworks.add("Tailwind CSS");
      if (allDeps.prisma || allDeps["@prisma/client"]) frameworks.add("Prisma");
    } catch {
      // Ignore malformed package.json
    }
  }

  if (hasRequirementsTxt || hasPyprojectToml) {
    const pyFiles = [
      hasRequirementsTxt ? "requirements.txt" : null,
      hasPyprojectToml ? "pyproject.toml" : null,
    ].filter(Boolean) as string[];
    for (const pyMeta of pyFiles) {
      try {
        const content = (await fs.readFile(path.join(repoDir, pyMeta), "utf8")).toLowerCase();
        if (content.includes("fastapi")) frameworks.add("FastAPI");
        if (content.includes("django")) frameworks.add("Django");
        if (content.includes("flask")) frameworks.add("Flask");
        if (content.includes("pytest")) frameworks.add("pytest");
      } catch {
        // Ignore read error
      }
    }
  }

  const languages = Array.from(langCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([lang]) => lang);

  return {
    languages,
    frameworks: Array.from(frameworks),
    files,
    hasPackageJson,
    hasPackageLock,
    hasRequirementsTxt,
    hasPyprojectToml,
  };
}

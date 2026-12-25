import {
  ClaudeAnalysisResponseSchema,
  ClaudeIssueSchema,
} from "../../types/repodoctor.ts";

export function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error("Claude response did not contain a valid JSON object.");
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
}

export function parseAndValidateClaudeReply(rawText: string): {
  summary: string;
  issues: ReturnType<typeof ClaudeIssueSchema.parse>[];
  malformedWarning?: string;
} {
  try {
    const rawParsed = extractJsonObject(rawText);
    const top = ClaudeAnalysisResponseSchema.safeParse(rawParsed);
    if (top.success) {
      return {
        summary: top.data.summary,
        issues: top.data.issues,
      };
    }

    if (rawParsed && typeof rawParsed === "object" && "issues" in rawParsed) {
      const rawObj = rawParsed as { summary?: unknown; issues?: unknown[] };
      const salvaged: ReturnType<typeof ClaudeIssueSchema.parse>[] = [];
      if (Array.isArray(rawObj.issues)) {
        for (const item of rawObj.issues) {
          const parsedItem = ClaudeIssueSchema.safeParse(item);
          if (parsedItem.success) salvaged.push(parsedItem.data);
        }
      }
      return {
        summary: typeof rawObj.summary === "string" ? rawObj.summary : "",
        issues: salvaged,
        malformedWarning: "Some AI findings did not match the strict schema and were skipped.",
      };
    }

    return {
      summary: "Claude AI returned an unexpected structure; showing static findings only.",
      issues: [],
      malformedWarning: "Malformed Claude JSON structure.",
    };
  } catch (err) {
    return {
      summary: "Claude AI response could not be parsed as JSON; showing static findings only.",
      issues: [],
      malformedWarning: err instanceof Error ? err.message : "Invalid JSON from Claude",
    };
  }
}

import { NextRequest } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import {
  getDecryptedGitHubTokenForUser,
  getScanWithIssuesForUser,
} from "@/lib/db/store";
import { executeSandboxTests } from "@/lib/sandbox/test-runner";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getCurrentSession();
  if (!session) {
    return new Response(JSON.stringify({ error: "Authentication required." }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { id } = await context.params;
  const scan = await getScanWithIssuesForUser(id, session.userId);
  if (!scan) {
    return new Response(JSON.stringify({ error: "Scan not found." }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  let simulateDemoFailure = false;
  try {
    const body = (await request.json()) as { simulateFailure?: boolean };
    simulateDemoFailure = Boolean(body?.simulateFailure);
  } catch {
    // Optional JSON body
  }

  const acceptedIssues = (scan.issues || []).filter((i) => i.status === "accepted");
  const githubToken = scan.isDemo
    ? null
    : await getDecryptedGitHubTokenForUser(session.userId);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      };

      try {
        const testRun = await executeSandboxTests({
          scan,
          acceptedIssues,
          githubToken,
          simulateDemoFailure,
          onLog: (line) => sendEvent("log", { line }),
        });
        sendEvent("done", { testRun });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Test execution failed.";
        sendEvent("error", { error: message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

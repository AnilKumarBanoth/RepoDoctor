import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentSession } from "@/lib/auth/session";
import { updateIssueStatusForUser } from "@/lib/db/store";
import { ISSUE_STATUSES } from "@/types/repodoctor";

const PatchIssueSchema = z.object({
  status: z.enum(ISSUE_STATUSES),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string; issueId: string }> }
) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id, issueId } = await context.params;
  let body: z.infer<typeof PatchIssueSchema>;
  try {
    body = PatchIssueSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid status value." }, { status: 400 });
  }

  try {
    const updated = await updateIssueStatusForUser({
      scanId: id,
      issueId,
      userId: session.userId,
      status: body.status,
    });
    if (!updated) {
      return NextResponse.json({ error: "Issue not found." }, { status: 404 });
    }
    return NextResponse.json({ issue: updated });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update issue.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

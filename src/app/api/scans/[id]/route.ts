import { NextRequest, NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/auth/session";
import { getScanWithIssuesForUser } from "@/lib/db/store";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { id } = await context.params;
  if (!id || id.length > 100) {
    return NextResponse.json({ error: "Invalid scan ID." }, { status: 400 });
  }

  try {
    const scan = await getScanWithIssuesForUser(id, session.userId);
    if (!scan) {
      return NextResponse.json({ error: "Scan not found." }, { status: 404 });
    }
    return NextResponse.json({ scan });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch scan.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

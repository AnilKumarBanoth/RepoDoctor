import { NextResponse } from "next/server";
import { createUserSessionCookie, getCurrentSession } from "@/lib/auth/session";
import { saveDemoScanBundle, upsertUserWithEncryptedToken } from "@/lib/db/store";
import { createDemoScanBundle } from "@/lib/demo/sample-repo";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    let session = await getCurrentSession();

    if (!session) {
      const demoUser = await upsertUserWithEncryptedToken({
        githubId: 999999001,
        login: "demo-engineer",
        name: "RepoDoctor Demo User",
        avatarUrl: null,
        githubAccessToken: "demo-token-not-used-with-github",
      });

      await createUserSessionCookie({
        userId: demoUser.id,
        githubId: demoUser.githubId,
        login: demoUser.login,
        name: demoUser.name,
        avatarUrl: demoUser.avatarUrl,
        isDemo: true,
      });

      session = {
        userId: demoUser.id,
        githubId: demoUser.githubId,
        login: demoUser.login,
        name: demoUser.name,
        avatarUrl: demoUser.avatarUrl,
        isDemo: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
    }

    const { scan, issues } = createDemoScanBundle(session.userId);
    const saved = await saveDemoScanBundle(scan, issues);

    return NextResponse.json({ scan: saved, isDemoUser: Boolean(session.isDemo) }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to initialize demo scan.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

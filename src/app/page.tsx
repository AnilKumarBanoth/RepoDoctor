import { Suspense } from "react";
import { RepoDoctorDashboard } from "@/components/RepoDoctorDashboard";

async function DashboardWithParams({
  searchParams,
}: {
  searchParams: Promise<{ authError?: string }>;
}) {
  const params = await searchParams;
  return <RepoDoctorDashboard initialAuthError={params.authError ?? null} />;
}

export default function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ authError?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#060911] text-xs text-slate-400">
          Loading RepoDoctor...
        </div>
      }
    >
      <DashboardWithParams searchParams={searchParams} />
    </Suspense>
  );
}

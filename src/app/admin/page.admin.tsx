import type { Metadata } from "next";
import Dashboard from "../../components/admin/Dashboard";

/* The local authoring dashboard.

   It is never deployed: `npm run build` runs scripts/strip-admin.mjs, which
   deletes out/admin and the route's chunks after the export. The noindex here
   and the Disallow in robots.ts are the second and third lines of defence,
   for the case where someone builds without the postbuild step. */

export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false, nocache: true },
};

export default function AdminPage() {
  return <Dashboard />;
}

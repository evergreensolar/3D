// Admin: where the uploaded files are kept (this server's disk or Cloudflare R2), and the connection to R2.
import { headers } from "next/headers";
import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader, rv } from "@/components/ui/kit";
import { requestOrigin } from "@/lib/site-url";
import { filesView } from "@/lib/storage/connect";
import { FileStorage } from "./FileStorage";

export const dynamic = "force-dynamic";
export const metadata = { title: "File storage" };

export default async function FileStoragePage() {
  await requireTeamUser(["ADMIN"]);
  const view = await filesView(requestOrigin(await headers()));
  return (
    <main className="mx-auto max-w-3xl px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
      <PageHeader eyebrow={["Admin", "File storage"]} title="Where the files are kept"
        sentence="3D models, reports, photos and videos. On Cloudflare R2, big files come straight from Cloudflare and the portal stays quick. Enter the four values once and press Connect; the rest happens by itself." />
      <div {...rv(3)} className="reveal mt-8"><FileStorage initial={view} /></div>
    </main>
  );
}

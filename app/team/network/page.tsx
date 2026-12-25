import { requireTeamUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui/kit";
import { NetworkTest } from "./NetworkTest";

export const metadata = { title: "Network test" };

export default async function NetworkPage() {
  await requireTeamUser(undefined, { channelPartnerOk: true });
  return (
    <div className="space-y-6 max-lg:px-4 max-lg:pt-6">
      <PageHeader eyebrow={["Help", "Network test"]} title="Is the line to the portal slow?" sentence="If the 3D or an upload is slow on one computer, run this there and on a computer where it is fast." />
      <NetworkTest />
    </div>
  );
}

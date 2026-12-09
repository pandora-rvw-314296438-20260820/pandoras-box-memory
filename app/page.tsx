import { OwnerAccessShell } from "@/components/owner-access-shell";
import { OwnerAccount } from "@/components/owner-account";

export default function HomePage() {
  return (
    <OwnerAccessShell
      home
      eyebrow="Account & access"
      title="Keep the right context."
      description="Project decisions, their evidence, and a clear history. Manage the account and permissions behind your Pandora memory."
      context={<><p className="context-heading">Your next handoff starts with context.</p><p>Project memory is shared through authorized assistants. This page handles your sign-in and the access requests you choose to approve.</p></>}
    >
      <OwnerAccount />
    </OwnerAccessShell>
  );
}

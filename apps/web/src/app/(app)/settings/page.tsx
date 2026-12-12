import { getSettings, listApiKeys, listMailboxes, listUsers, verifierStatus } from "@crm/core";
import { requirePageActor } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { AccountSection, ApiKeysSection, BusinessSection, MailboxesSection, SchedulingSection, UsersSection, VerificationSection } from "./sections";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const { welcome } = await searchParams;
  const { actor, user } = await requirePageActor();
  const isAdmin = user.role === "admin";
  const [settings, mailboxes, users, keys, verifier] = await Promise.all([
    getSettings(),
    listMailboxes(actor),
    isAdmin ? listUsers(actor) : Promise.resolve([]),
    isAdmin ? listApiKeys(actor) : Promise.resolve([]),
    verifierStatus(actor),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const j = (v: unknown): any => JSON.parse(JSON.stringify(v));
  return (
    <>
      <PageHeader title="Settings" />
      {welcome ? (
        <div className="mb-4 rounded-lg border border-border bg-surface p-3.5 text-[13px] text-zinc-700">
          Welcome. Three things before you write emails: turn on 2FA below, fill in your business address (it goes in every cold email), and add a sending mailbox.
        </div>
      ) : null}
      <div className="space-y-4">
        <AccountSection totpEnabled={user.totpEnabled} />
        {isAdmin ? <BusinessSection settings={settings} /> : null}
        {isAdmin ? <SchedulingSection settings={settings} /> : null}
        {isAdmin ? <VerificationSection settings={settings} hasKey={verifier.hasKey} /> : null}
        {isAdmin ? <MailboxesSection mailboxes={j(mailboxes)} /> : null}
        {isAdmin ? <UsersSection users={j(users)} meId={user.id} /> : null}
        {isAdmin ? <ApiKeysSection keys={j(keys)} /> : null}
      </div>
    </>
  );
}

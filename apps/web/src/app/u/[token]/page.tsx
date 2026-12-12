import { verifyUnsubscribeToken } from "@crm/core";

export const dynamic = "force-dynamic";

/**
 * Unsubscribe landing page. GET only shows a button, because link scanners
 * open every link in an email; the POST (button or one-click header) does it.
 */
export default async function Unsubscribe({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params;
  const { done } = await searchParams;
  const valid = !!verifyUnsubscribeToken(token);
  return (
    <main className="mx-auto mt-24 max-w-md px-6 text-center">
      {!valid ? (
        <>
          <h1 className="text-xl font-semibold">Link not recognised</h1>
          <p className="mt-2 text-sm text-zinc-600">Reply to the email with &quot;unsubscribe&quot; and we&apos;ll remove you.</p>
        </>
      ) : done ? (
        <>
          <h1 className="text-xl font-semibold">You&apos;re unsubscribed</h1>
          <p className="mt-2 text-sm text-zinc-600">You won&apos;t get any more emails from us. Sorry for the bother.</p>
        </>
      ) : (
        <form method="post" action={`/api/unsubscribe/${token}`}>
          <h1 className="text-xl font-semibold">Unsubscribe?</h1>
          <p className="mt-2 text-sm text-zinc-600">Click below and we won&apos;t email you again.</p>
          <button className="mt-6 rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white">Unsubscribe me</button>
        </form>
      )}
    </main>
  );
}

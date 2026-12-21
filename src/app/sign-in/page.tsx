import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { safeDestination } from "@/auth/destination";
import { SignInForm } from "@/components/sign-in-form";
import { whoIsAsking } from "@/auth/request";

export const metadata: Metadata = { title: "Sign in · Finance view" };

/**
 * The only page shown without a session when login is on (ADR-0012). It reads
 * nothing of the household. With login off, and in the demo, it does not exist.
 */
export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const who = await whoIsAsking();
  if (who.kind === "open") notFound();
  const wanted = (await searchParams).next;
  const next = safeDestination(typeof wanted === "string" ? wanted : undefined);
  if (who.kind === "member") redirect(next);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-6 py-10">
      <p className="font-serif text-2xl text-navy">Finance view</p>
      <h1 className="mt-6 mb-2 text-3xl">Sign in</h1>
      <p className="mb-6 text-sm text-muted-foreground">One household&rsquo;s finances, for its members only.</p>
      <SignInForm next={next} />
    </main>
  );
}

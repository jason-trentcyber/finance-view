import type { Metadata, Viewport } from "next";
import { eq } from "drizzle-orm";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { annotations } from "@/db/schema";
import { getDb } from "@/server/db";
import { getToday } from "@/server/ledger";
import { formatDate } from "@/domain/dates";
import "./globals.css";

// Every page reads the household's current data; nothing is prerendered at build time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Finance view",
  description: "One household's finances in one place. Read-only.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f7f3ea" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb();
  const [reviewCount, today] = await Promise.all([db.$count(annotations, eq(annotations.status, "needs_review")), getToday(db)]);
  return (
    <html lang="en">
      <body>
        <SidebarProvider>
          <AppSidebar reviewCount={reviewCount} today={formatDate(today)} />
          <SidebarInset className="min-w-0 bg-background">
            <header className="flex h-12 items-center gap-2 border-b px-4 md:hidden">
              <SidebarTrigger aria-label="Open navigation" />
              <span className="font-serif text-lg text-navy">Finance view</span>
            </header>
            <div className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 md:px-8 md:py-10">{children}</div>
          </SidebarInset>
        </SidebarProvider>
        <Toaster position="bottom-center" />
      </body>
    </html>
  );
}

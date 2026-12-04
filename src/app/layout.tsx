import type { Metadata, Viewport } from "next";
import { AppSidebar } from "@/components/app-sidebar";
import { DemoNotice } from "@/components/demo-notice";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { isDemo } from "@/server/demo";
import { getHousehold } from "@/server/household";
import { formatDate } from "@/domain/dates";
import { THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

// Every page reads the household's current data; nothing is prerendered at build time.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Finance view",
  description: "One household's finances in one place. Read-only.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f3ea" },
    { media: "(prefers-color-scheme: dark)", color: "#141d30" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const household = await getHousehold();
  const [reviewCount, today, synthetic] = await Promise.all([household.reviewCount(), household.today(), household.synthetic()]);
  const demo = isDemo();
  return (
    // data-theme is set on <html> by THEME_SCRIPT before React hydrates, so React is told not to compare it.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Blocking on purpose: it picks the theme before the first frame is painted. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <SidebarProvider>
          <AppSidebar reviewCount={reviewCount} today={formatDate(today)} synthetic={synthetic} />
          <SidebarInset className="min-w-0 bg-background" style={demo ? ({ "--demo-notice": "3.5rem" } as React.CSSProperties) : undefined}>
            {demo ? <DemoNotice idleHours={Number(process.env.FV_DEMO_IDLE_HOURS) || 24} /> : null}
            <header className="flex h-12 items-center gap-2 border-b px-4 md:hidden">
              <SidebarTrigger aria-label="Open navigation" />
              <span className="font-serif text-lg text-navy">Finance view</span>
            </header>
            {/* The dashboard gets more width on a wide screen, and less padding where it fits the screen: 1 rem above and below, which src/app/page.tsx subtracts. */}
            <div className="mx-auto w-full min-w-0 max-w-6xl px-4 py-6 md:px-8 md:py-10 has-[[data-dashboard]]:max-w-[100rem] fit:has-[[data-dashboard]]:py-4">{children}</div>
          </SidebarInset>
        </SidebarProvider>
        <Toaster position="bottom-center" />
      </body>
    </html>
  );
}

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, ChartLine, Inbox, LayoutDashboard, Landmark, LogOut, PiggyBank, ReceiptText, Repeat } from "lucide-react";
import { signOutAction } from "@/auth/actions";
import { ThemeControl } from "@/components/theme-control";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/accounts", label: "Accounts", icon: Landmark },
  { href: "/cashflow", label: "Cashflow", icon: ArrowLeftRight },
  { href: "/budget", label: "Budget", icon: PiggyBank },
  { href: "/transactions", label: "Transactions", icon: ReceiptText },
  { href: "/review", label: "Review queue", icon: Inbox },
  { href: "/recurring", label: "Recurring charges", icon: Repeat },
  { href: "/investments", label: "Investments", icon: ChartLine },
] as const;

/**
 * `member` is the signed-in member's username; it is absent when login is off and in the demo, and so is Sign out.
 * `lookingOnly` is a viewer (#61): they are told so in words, next to their name. They can still sign out.
 */
export function AppSidebar({ reviewCount, today, synthetic, member, lookingOnly = false }: { reviewCount: number; today: string; synthetic: boolean; member?: string; lookingOnly?: boolean }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar>
      <SidebarHeader className="px-4 pt-5 pb-3">
        <Link href="/" className="font-serif text-2xl text-navy" onClick={() => setOpenMobile(false)}>
          Finance view
        </Link>
        <p className="text-sm text-muted-foreground" data-testid="household-label">
          {synthetic ? "Synthetic household" : "Your household"} · read-only
        </p>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV.map((item) => {
                const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton asChild isActive={active}>
                      <Link href={item.href} onClick={() => setOpenMobile(false)}>
                        <item.icon />
                        <span>{item.label}</span>
                      </Link>
                    </SidebarMenuButton>
                    {item.href === "/review" && reviewCount > 0 ? (
                      <SidebarMenuBadge className="text-sm" aria-label={`${reviewCount} waiting for review`}>{reviewCount}</SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="gap-3 px-4 pb-4 text-sm text-muted-foreground">
        <ThemeControl />
        <span>Household date {today}</span>
        {member ? (
          <form action={signOutAction} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-sidebar-border pt-3">
            <span className="min-w-0 truncate" data-testid="signed-in-as">
              Signed in as {member}
            </span>
            <button type="submit" className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none" data-testid="sign-out">
              <LogOut className="size-4" aria-hidden />
              Sign out
            </button>
            {lookingOnly ? (
              <span className="basis-full" data-testid="looking-only">
                Looking only. You cannot change anything.
              </span>
            ) : null}
          </form>
        ) : null}
      </SidebarFooter>
    </Sidebar>
  );
}

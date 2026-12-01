"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, ChartLine, Inbox, LayoutDashboard, Landmark, ReceiptText, Repeat } from "lucide-react";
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
  { href: "/transactions", label: "Transactions", icon: ReceiptText },
  { href: "/review", label: "Review queue", icon: Inbox },
  { href: "/recurring", label: "Recurring charges", icon: Repeat },
  { href: "/investments", label: "Investments", icon: ChartLine },
] as const;

/** `notice` is the demo notice (ADR-0005), shown here on screens wide enough for the sidebar. */
export function AppSidebar({ reviewCount, today, notice }: { reviewCount: number; today: string; notice?: React.ReactNode }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar>
      <SidebarHeader className="px-4 pt-5 pb-3">
        <Link href="/" className="font-serif text-2xl text-navy" onClick={() => setOpenMobile(false)}>
          Finance view
        </Link>
        <p className="text-sm text-muted-foreground">Synthetic household · read-only</p>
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
        {notice}
        <ThemeControl />
        <span>Household date {today}</span>
      </SidebarFooter>
    </Sidebar>
  );
}

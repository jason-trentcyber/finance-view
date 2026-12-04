"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { saveConfigAction } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { WIDGETS, type DashboardConfig } from "@/config/dashboard";

const ALL = "all";

export function CustomizeDashboard({
  config,
  accounts,
  months,
}: {
  config: DashboardConfig;
  accounts: { id: string; name: string }[];
  months: { key: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(config);
  const [pending, start] = useTransition();
  const title = (id: string) => WIDGETS.find((w) => w.id === id)?.title ?? id;

  const move = (i: number, by: number) =>
    setDraft((d) => {
      const widgets = [...d.widgets];
      const [w] = widgets.splice(i, 1);
      widgets.splice(i + by, 0, w!);
      return { ...d, widgets };
    });
  const selected = draft.filter.accountIds ?? accounts.map((a) => a.id);
  const toggleAccount = (id: string, on: boolean) =>
    setDraft((d) => {
      const next = on ? [...selected, id] : selected.filter((x) => x !== id);
      return { ...d, filter: { ...d.filter, accountIds: next.length === accounts.length ? null : next } };
    });
  const toggleNetWorth = (id: string, leftOut: boolean) =>
    setDraft((d) => {
      const rest = d.filter.notInNetWorth.filter((x) => x !== id);
      return { ...d, filter: { ...d.filter, notInNetWorth: leftOut ? [...rest, id] : rest } };
    });
  const setRange = (end: "from" | "to", value: string) =>
    setDraft((d) => {
      if (value === ALL) return { ...d, filter: { ...d.filter, range: null } };
      const cur = d.filter.range ?? { from: months[0]!.key, to: months.at(-1)!.key };
      let next = { ...cur, [end]: value };
      if (next.from > next.to) next = end === "from" ? { from: value, to: value } : { from: value, to: value };
      return { ...d, filter: { ...d.filter, range: next } };
    });

  const save = () =>
    start(async () => {
      const r = await saveConfigAction(draft);
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      setOpen(false);
      router.refresh();
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setDraft(config);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" data-testid="customize">
          <SlidersHorizontal /> Customize
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl font-normal text-navy">Customize the dashboard</DialogTitle>
          <DialogDescription>Show, hide and reorder widgets, and choose which accounts and months they cover.</DialogDescription>
        </DialogHeader>

        <fieldset className="space-y-1">
          <legend className="mb-2 text-sm font-medium">Widgets</legend>
          {draft.widgets.map((w, i) => (
            <div key={w.id} className="flex items-center gap-2 rounded-md px-1 py-1" data-testid={`config-widget-${w.id}`}>
              <Switch
                id={`w-${w.id}`}
                checked={w.visible}
                onCheckedChange={(v) => setDraft((d) => ({ ...d, widgets: d.widgets.map((x) => (x.id === w.id ? { ...x, visible: v } : x)) }))}
                aria-label={`Show ${title(w.id)}`}
              />
              <Label htmlFor={`w-${w.id}`} className="flex-1 font-normal">
                {title(w.id)}
              </Label>
              <Button variant="ghost" size="icon" className="size-8" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${title(w.id)} up`}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" className="size-8" disabled={i === draft.widgets.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${title(w.id)} down`}>
                <ArrowDown />
              </Button>
            </div>
          ))}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium">Accounts</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center gap-2">
                <Checkbox id={`a-${a.id}`} checked={selected.includes(a.id)} onCheckedChange={(v) => toggleAccount(a.id, v === true)} />
                <Label htmlFor={`a-${a.id}`} className="font-normal">
                  {a.name}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-1 text-sm font-medium">Leave out of net worth</legend>
          <p className="mb-2 text-sm text-muted-foreground">These accounts still show everywhere else, with their transactions.</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center gap-2">
                <Checkbox id={`nw-${a.id}`} checked={draft.filter.notInNetWorth.includes(a.id)} onCheckedChange={(v) => toggleNetWorth(a.id, v === true)} aria-label={`Leave ${a.name} out of net worth`} data-testid={`leave-out-${a.id}`} />
                <Label htmlFor={`nw-${a.id}`} className="font-normal">
                  {a.name}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-medium">Months</legend>
          <div className="grid grid-cols-2 gap-3">
            {(["from", "to"] as const).map((end) => (
              <div key={end} className="space-y-1">
                <Label className="text-xs text-muted-foreground">{end === "from" ? "From" : "To"}</Label>
                <Select value={draft.filter.range?.[end] ?? ALL} onValueChange={(v) => setRange(end, v)}>
                  <SelectTrigger className="w-full" aria-label={`Range ${end}`} data-testid={`range-${end}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All months</SelectItem>
                    {months.map((m) => (
                      <SelectItem key={m.key} value={m.key}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </fieldset>

        <DialogFooter>
          <Button variant="ghost" onClick={() => setDraft({ widgets: WIDGETS.map((w) => ({ id: w.id, visible: true })), filter: { accountIds: null, range: null, notInNetWorth: [] } })}>
            Reset
          </Button>
          <Button onClick={save} disabled={pending || selected.length === 0} data-testid="save-config">
            {pending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

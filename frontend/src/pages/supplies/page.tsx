import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import * as Tabs from "@radix-ui/react-tabs";
import { clsx } from "clsx";
import { InventoryPanel } from "./inventory/InventoryPanel";
import { EquipmentPanel } from "./equipment/EquipmentPanel";

type Tab = "inventory" | "equipment";

const TABS: Array<{ id: Tab; label: string; description: string }> = [
  {
    id: "inventory",
    label: "Inventory",
    description: "Consumables, lots, expiry, and replacement cycles.",
  },
  {
    id: "equipment",
    label: "Equipment",
    description: "Operational gear, status, location, and archived restore flows.",
  },
];

export default function SuppliesPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const activeTab = useMemo<Tab>(() => {
    const tab = searchParams.get("tab");
    return tab === "equipment" ? "equipment" : "inventory";
  }, [searchParams]);

  function setTab(tab: Tab) {
    setSearchParams({ tab });
  }

  const current = TABS.find((tab) => tab.id === activeTab) ?? TABS[0];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Supplies</h1>
        <p className="mt-1 text-sm text-foreground">
          Inventory and equipment organized in one working area.
        </p>
      </div>

      <Tabs.Root
        value={activeTab}
        onValueChange={(value) => setTab(value === "equipment" ? "equipment" : "inventory")}
        activationMode="manual"
      >
        <Tabs.List
          aria-label="Supplies sections"
          className="flex overflow-x-auto rounded-lg border border-border bg-card p-1"
        >
          {TABS.map((tab) => (
            <Tabs.Trigger
              key={tab.id}
              value={tab.id}
              className={clsx(
                "flex-none rounded-md border-b-2 border-transparent px-4 py-3 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                "text-foreground hover:bg-accent hover:text-foreground",
                "data-[state=active]:border-primary data-[state=active]:bg-primary/15 data-[state=active]:ring-1 data-[state=active]:ring-primary/30"
              )}
            >
              <div className="text-sm font-semibold">{tab.label}</div>
              <div className="mt-1 hidden text-xs text-foreground sm:block">{tab.description}</div>
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        <section className="mt-6">
          <div className="mb-4">
            <h2 className="text-base font-semibold">{current.label}</h2>
            <p className="mt-1 text-sm text-foreground">{current.description}</p>
          </div>

          <Tabs.Content value="inventory" className="focus-visible:outline-none">
            <InventoryPanel />
          </Tabs.Content>
          <Tabs.Content value="equipment" className="focus-visible:outline-none">
            <EquipmentPanel />
          </Tabs.Content>
        </section>
      </Tabs.Root>
    </div>
  );
}

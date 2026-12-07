import { Page, PageHeader } from "@/components/app/page";
import { SystemHealth } from "@/components/app/qa/system-health";
import { ToolSetupPanel } from "@/components/app/settings/tool-setup";

export function HealthView() {
  return (
    <Page>
      <PageHeader title="Health" description="What REO needs to run and to test apps, and what is installed on this computer." />
      <ToolSetupPanel />
      <SystemHealth />
    </Page>
  );
}

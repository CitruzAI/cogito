"use client";

import { CopilotKit } from "@copilotkit/react-core/v2";
import { AppShell } from "./components/AppShell";

export default function Page() {
  return (
    <CopilotKit runtimeUrl="/api/copilotkit" agent="assistant" useSingleEndpoint={false}>
      <AppShell />
    </CopilotKit>
  );
}


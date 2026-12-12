import type { TestPanel } from "orca/testing";

export async function chooseInitialTeam(view: TestPanel, path: string): Promise<void> {
  await view.settled();
  await view.type({ type: "Input", label: "Team file" }, path, { replace: true });
  await view.press({ type: "Button", text: "Open" });
  await view.settled();
}

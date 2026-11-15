// MCP page actions (run_action) in flight. Kept apart from the MCP action runner so the task runner can read it
// without an import cycle: a task must not start while an MCP client is mid-action on the shared browser context.
let inFlight = 0;

export function beginMcpAction(): void {
  inFlight += 1;
}

/** Returns how many MCP actions are still running after this one ended. */
export function endMcpAction(): number {
  inFlight = Math.max(0, inFlight - 1);
  return inFlight;
}

export function mcpActionsInFlight(): number {
  return inFlight;
}

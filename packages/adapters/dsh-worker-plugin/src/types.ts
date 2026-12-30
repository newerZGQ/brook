export interface ContentBlock {
  type: 'text';
  text: string;
}

export interface ToolOutputDefinition {
  schema: Record<string, unknown>;
  render(args: unknown, value: unknown): ContentBlock[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: ToolOutputDefinition;
  execute(args: Record<string, unknown>, exec: { signal?: AbortSignal }): Promise<unknown>;
}

export interface ToolsService {
  register(tool: ToolDefinition): unknown;
  guard?(guard: (execution: { name: string }) => string | undefined): unknown;
}

export interface PluginContext {
  tools: ToolsService;
  on(
    event: string,
    handler: (...args: any[]) => any,
    options?: { prepend?: boolean },
  ): unknown;
}

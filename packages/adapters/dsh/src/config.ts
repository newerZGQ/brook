import os from 'node:os';
import path from 'node:path';

export interface DshAgentRuntimeOptions {
  /**
   * Path to the DSH Agent CLI entry passed to `@deepseek-ai/dsh-sdk-client`.
   * Optional: when omitted the SDK resolves its same-version bundled DSH.
   */
  dshBin?: string;
  /**
   * Legacy executable name or path. Kept for configuration compatibility when
   * it points at the DSH Agent entry (for example the `dsh` bin symlink).
   */
  executable?: string;
  /** Deployment-layer DSH_HOME (profiles, plugins, credentials). Never a project path. */
  home?: string;
  /**
   * Writable home used for the auto-provisioned Brook worker profile.
   * Defaults to `home`. Keeping this separate lets a read-only deployment
   * DSH_HOME share credentials while the adapter owns its profile directory.
   */
  profileHome?: string;
  /** Optional explicit credential-file path for the worker profile. */
  credentialsPath?: string;
  /** Worker profile name under `$DSH_HOME/profiles`. Defaults to `workflow-worker`. */
  workerProfile?: string;
  /** Conversation profile name under `$DSH_HOME/profiles`. Defaults to `brook-agent`. */
  chatProfile?: string;
  /**
   * Extra existing absolute directories the DSH conversation may write to.
   * When non-empty, the conversation profile enables native file/shell tools
   * in workspace-write mode with these as additionalWritableRoots. The
   * conversation workspace and OS temp dirs stay writable. Reads are not
   * confined by DSH once file tools are enabled.
   */
  conversationWritableRoots?: string[];
  /** Optional override for the bundled `@brook/dsh-worker-plugin` package directory. */
  workerPluginDir?: string;
  /**
   * Create the Brook worker profile automatically when it is missing.
   * Defaults to true so a DSH runtime works without a manual install step.
   */
  autoProvisionProfile?: boolean;
  /** Extra deployment-layer environment variables (for example a provider key). */
  env?: Record<string, string>;
  /**
   * Optional pi-ai provider routes mounted in both the workflow worker and the
   * conversation profile. Each key is a DSH pi-ai provider id (for example
   * `opencode-go`); its value is the route config forwarded to
   * `@deepseek-ai/dsh-llm-pi-ai/provider` (`apiKeyEnv`, `baseURL`, `models`,
   * `modelOverrides`, ...). Routes inherit the provider-local default protocol
   * and catalog from the installed DSH pi-ai package.
   */
  providerRoutes?: Record<string, Record<string, unknown>>;
  /** Provider route used when an agent or conversation does not select one. */
  defaultProvider?: string;
  /** Model used when an agent or conversation does not select one. */
  defaultModel?: string;
  /** Bounds passed to the SDK client process lifecycle. */
  initializeTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  disposeEofGraceMs?: number;
  disposeGraceMs?: number;
  /** Legacy process-termination grace options (mapped to SDK dispose bounds). */
  terminationGraceMs?: number;
  shutdownGraceMs?: number;
}

export const DEFAULT_DSH_PROFILE = 'workflow-worker';

export function resolveDshHome(options: DshAgentRuntimeOptions): string {
  return options.home || process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export function resolveDshProfileHome(options: DshAgentRuntimeOptions): string {
  return options.profileHome || resolveDshHome(options);
}

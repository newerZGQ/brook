#!/usr/bin/env node
// Owner entry for applying approved asset proposals to a Brook workspace.
//
// Default action is a read-only dry-run. Writing requires the `apply`
// subcommand (or `--apply`). Core logic lives in
// packages/core/src/asset-proposal-apply.ts; this file only parses arguments,
// resolves workspace paths and prints the result.
//
// Usage:
//   node scripts/apply-asset-proposals.mjs dry-run --patch-source <asset-patches.json>
//   node scripts/apply-asset-proposals.mjs apply --patch-source <asset-patches.json> [--prop PROP-1]
//
// Options:
//   --patch-source <file>   Proposal package JSON path (runtime data, required)
//   --app-data <dir>        Brook app-data directory (default $BROOK_APP_DATA or ./app-data)
//   --workspace <id|dir>    Workspace id (default ws_default) or workspace root directory
//   --workspace-root <dir>  Workspace root directory directly (overrides --app-data / --workspace)
//   --prop <id>             Proposal id to select; repeatable or comma-separated
//                           (omit to select every proposal; an empty value is a usage error)
//   --applied-by <name>     Identity recorded in applied_by (default $USER or owner)
//   --dry-run               Force dry-run (accepted by both subcommands)
//   --apply                 Same as the `apply` subcommand
//   --json                  Print the JSON report
//   -h, --help              Show this help
//
// Exit codes: 0 = success, 1 = apply had rejected/failed proposals or an error
// occurred, 2 = usage error.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = `Usage:
  node scripts/apply-asset-proposals.mjs dry-run --patch-source <asset-patches.json> [options]
  node scripts/apply-asset-proposals.mjs apply --patch-source <asset-patches.json> [--prop PROP-1] [options]

Options:
  --patch-source <file>   Proposal package JSON path (runtime data, required)
  --app-data <dir>        Brook app-data directory (default $BROOK_APP_DATA or ./app-data)
  --workspace <id|dir>    Workspace id (default ws_default) or workspace root directory
  --workspace-root <dir>  Workspace root directory directly (overrides --app-data / --workspace)
  --prop <id>             Proposal id to select; repeatable or comma-separated
                          (omit to select every proposal; an empty value is a usage error)
  --applied-by <name>     Identity recorded in applied_by (default $USER or owner)
  --dry-run               Force dry-run (accepted by both subcommands)
  --apply                 Same as the \`apply\` subcommand
  --json                  Print the JSON report
  -h, --help              Show this help`;

function usageError(message) {
  console.error(`apply-asset-proposals: ${message}`);
  console.error(USAGE);
  return 2;
}

function parseArgs(argv) {
  const options = {
    subcommand: null,
    patchSource: null,
    appData: null,
    workspace: null,
    workspaceRoot: null,
    props: [],
    appliedBy: null,
    dryRun: false,
    apply: false,
    json: false,
    help: false,
  };
  const positional = [];
  let propFlagSeen = false;
  const valueFlags = new Set([
    'patch-source',
    'app-data',
    'workspace',
    'workspace-root',
    'prop',
    'applied-by',
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--apply') {
      options.apply = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = (eq >= 0 ? arg.slice(2, eq) : arg.slice(2)).trim();
      if (!valueFlags.has(name)) return { error: `unknown option --${name}` };
      const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || (eq < 0 && value.startsWith('--'))) {
        return { error: `option --${name} requires a value` };
      }
      if (name === 'patch-source') options.patchSource = value;
      else if (name === 'app-data') options.appData = value;
      else if (name === 'workspace') options.workspace = value;
      else if (name === 'workspace-root') options.workspaceRoot = value;
      else if (name === 'applied-by') options.appliedBy = value;
      else if (name === 'prop') {
        propFlagSeen = true;
        for (const part of value.split(',')) {
          const trimmed = part.trim();
          if (trimmed) options.props.push(trimmed);
        }
      }
      continue;
    }
    positional.push(arg);
  }
  if (options.help) return options;
  if (positional.length > 0) {
    const first = positional[0];
    if (first === 'dry-run' || first === 'apply') {
      options.subcommand = first;
      positional.shift();
    } else if (first !== undefined && !first.startsWith('-') && options.patchSource === null) {
      // Allow the patch source as the first positional argument.
      options.patchSource = first;
      positional.shift();
    }
  }
  if (positional.length > 0 && options.patchSource === null) {
    options.patchSource = positional.shift();
  }
  if (positional.length > 0) {
    return { error: `unexpected argument: ${positional[0]}` };
  }
  if (!options.patchSource) return { error: 'missing --patch-source <asset-patches.json>' };
  if (propFlagSeen && options.props.length === 0) {
    return {
      error: 'option --prop requires at least one proposal id (omit --prop to select every proposal)',
    };
  }
  return options;
}

async function loadCore() {
  const srcEntry = fileURLToPath(new URL('../packages/core/src/index.ts', import.meta.url));
  try {
    const { tsImport } = await import('tsx/esm/api');
    return await tsImport(srcEntry, import.meta.url);
  } catch (sourceError) {
    try {
      return await import(new URL('../packages/core/dist/index.js', import.meta.url).href);
    } catch (distError) {
      const sourceMessage =
        sourceError instanceof Error ? sourceError.message : String(sourceError);
      const distMessage = distError instanceof Error ? distError.message : String(distError);
      throw new Error(
        `could not load @brook/core from source (${sourceMessage}) or from packages/core/dist ` +
          `(${distMessage}); run \`pnpm build:packages\` (and install repository devDependencies for tsx) first`,
      );
    }
  }
}

function resolveWithinWorkspace(root, value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return path.join(root, fallback);
  }
  const candidate = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
  const rel = path.relative(root, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`workspace paths.${fallback} must stay inside the workspace directory: ${value}`);
  }
  return candidate;
}

function printDryRun(report) {
  console.log(`dry-run: ${report.patch_source}`);
  console.log(`workspace: ${report.workspace_root}`);
  for (const item of report.items) {
    const status = !item.selected
      ? 'NOT SELECTED'
      : item.applicable
        ? 'APPLICABLE'
        : 'NOT APPLICABLE';
    console.log(
      `${item.prop_id}  ${item.kind}/${item.id}  library r${item.current_revision ?? '?'} / base r${item.base_revision}  ${status}`,
    );
    const changes =
      item.changes.length > 0
        ? item.changes.map((change) => `${change.field}: ${change.summary}`).join('; ')
        : 'no field changes';
    console.log(`    changes: ${changes}`);
    if (item.reasons.length > 0) {
      console.log(`    reasons: ${item.reasons.join(' | ')}`);
    }
  }
  if (report.not_selected.length > 0) {
    console.log(`not selected: ${report.not_selected.join(', ')}`);
  }
  console.log(
    `summary: ${report.proposals_total} proposal(s), ${report.applicable_count} applicable, ${report.not_applicable_count} not applicable; no files written (dry-run)`,
  );
}

function printApply(report) {
  console.log(`apply: ${report.patch_source}`);
  console.log(`workspace: ${report.workspace_root}`);
  console.log(`applied log: ${report.applied_log}`);
  for (const item of report.items) {
    const status = item.status.toUpperCase();
    const revision =
      item.to_revision !== undefined
        ? `r${item.current_revision ?? item.base_revision} → r${item.to_revision}`
        : `library r${item.current_revision ?? '?'} / base r${item.base_revision}`;
    console.log(`${item.prop_id}  ${item.kind}/${item.id}  ${revision}  ${status}`);
    if (item.changes.length > 0) {
      console.log(
        `    changes: ${item.changes.map((change) => `${change.field}: ${change.summary}`).join('; ')}`,
      );
    }
    if (item.backup_path) console.log(`    backup: ${item.backup_path}`);
    if (item.error) console.log(`    reason: ${item.error}`);
    else if (item.reasons.length > 0) console.log(`    reasons: ${item.reasons.join(' | ')}`);
  }
  if (report.not_selected.length > 0) {
    console.log(`not selected: ${report.not_selected.join(', ')}`);
  }
  console.log(
    `summary: applied ${report.applied_count}, rejected ${report.rejected_count}, failed ${report.failed_count}, not selected ${report.not_selected.length}`,
  );
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed && parsed.error) {
    process.exitCode = usageError(parsed.error);
    return;
  }
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  const core = await loadCore();
  let workspaceRoot;
  let layout = null;
  if (parsed.workspaceRoot) {
    workspaceRoot = path.resolve(parsed.workspaceRoot);
  } else {
    const workspaceArg = parsed.workspace ?? 'ws_default';
    const looksLikePath =
      path.isAbsolute(workspaceArg) ||
      workspaceArg.startsWith('.') ||
      workspaceArg.includes('/') ||
      workspaceArg.includes('\\');
    if (looksLikePath) {
      workspaceRoot = path.resolve(workspaceArg);
    } else {
      layout = core.workspacePaths(
        path.resolve(parsed.appData ?? process.env.BROOK_APP_DATA ?? 'app-data'),
        workspaceArg,
      );
      workspaceRoot = layout.root;
    }
  }
  const workspaceConfig = await core.loadWorkspaceConfig(workspaceRoot);
  const skillsDir = resolveWithinWorkspace(
    workspaceRoot,
    workspaceConfig.paths?.skills,
    'skills',
  );
  const agentsDir = resolveWithinWorkspace(
    workspaceRoot,
    workspaceConfig.paths?.agents,
    'agents',
  );
  const proposalPaths = core.assetProposalPaths(workspaceRoot);
  const options = {
    patchSource: path.resolve(parsed.patchSource),
    workspaceRoot,
    skillsDir,
    agentsDir,
    appliedLogPath: proposalPaths.appliedFile,
    backupDir: proposalPaths.backupsDir,
    appliedBy:
      parsed.appliedBy ?? (process.env.BROOK_OWNER || process.env.USER || 'owner'),
    ...(parsed.props.length > 0 ? { propIds: parsed.props } : {}),
  };
  const applyMode =
    !parsed.dryRun && (parsed.subcommand === 'apply' || parsed.apply);
  if (applyMode) {
    const report = await core.applyAssetProposals(options);
    if (parsed.json) console.log(JSON.stringify(report, null, 2));
    else printApply(report);
    if (report.rejected_count + report.failed_count > 0) process.exitCode = 1;
  } else {
    const report = await core.dryRunAssetProposals(options);
    if (parsed.json) console.log(JSON.stringify(report, null, 2));
    else printDryRun(report);
  }
}

main().catch((err) => {
  console.error(`apply-asset-proposals: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

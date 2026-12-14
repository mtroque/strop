/** `strop plugin`: install or inspect the Claude Code plugin (/strop command and SessionEnd hook). */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { applyChanges, renderAll, type FileOp } from '../ladder/ops.js';

function pluginRoot(): string {
  // Works from both src/cli/plugin.ts and dist/cli/plugin.js: two levels up is repo/package root.
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', 'plugin');
}

export interface PluginInstallResult {
  commandPath: string;
  hookPath?: string;
  settingsUpdated: boolean;
  pluginDir: string;
}

export function installPlugin(
  project: string,
  opts: { withSessionEnd?: boolean } = {},
): PluginInstallResult {
  const root = pluginRoot();
  const cmdSrc = join(root, 'commands', 'strop.md');
  const hookSrc = join(root, 'hooks', 'session-end.mjs');
  const ops: FileOp[] = [
    {
      op: 'create',
      path: '.claude/commands/strop.md',
      content: readFileSync(cmdSrc, 'utf8'),
    },
  ];
  let hookPath: string | undefined;
  let settingsUpdated = false;
  if (opts.withSessionEnd === true) {
    hookPath = '.claude/hooks/strop-session-end.mjs';
    ops.push(
      {
        op: 'create',
        path: hookPath,
        content: readFileSync(hookSrc, 'utf8'),
        executable: true,
      },
      {
        op: 'settings-hook',
        path: '.claude/settings.json',
        event: 'SessionEnd',
        command: `node "$CLAUDE_PROJECT_DIR"/${hookPath}`,
      },
    );
    settingsUpdated = true;
  }
  const changes = renderAll(ops, project);
  applyChanges(changes, project);
  return {
    commandPath: '.claude/commands/strop.md',
    ...(hookPath !== undefined ? { hookPath } : {}),
    settingsUpdated,
    pluginDir: root,
  };
}

export function registerPlugin(program: Command): void {
  const plugin = program
    .command('plugin')
    .description('install or inspect the Claude Code plugin (/strop command and SessionEnd hook)');

  plugin
    .command('install')
    .description('install the /strop command (and optional SessionEnd hook) into a project')
    .option('--project <dir>', 'target project directory', '.')
    .option('--with-session-end', 'also install the SessionEnd hook that runs `strop scan`')
    .action((flags: { project: string; withSessionEnd?: boolean }) => {
      const project = resolve(flags.project);
      const res = installPlugin(project, {
        ...(flags.withSessionEnd !== undefined ? { withSessionEnd: flags.withSessionEnd } : {}),
      });
      console.log(`installed /strop command -> ${res.commandPath}`);
      if (res.hookPath !== undefined) {
        console.log(`installed SessionEnd hook -> ${res.hookPath}`);
        console.log('wired SessionEnd hook in .claude/settings.json');
      } else {
        console.log(
          'SessionEnd hook not installed (pass --with-session-end to auto-scan ended sessions)',
        );
      }
      console.log(`or load directly with: claude --plugin-dir ${res.pluginDir}`);
    });

  plugin
    .command('status')
    .description('check whether the /strop command and SessionEnd hook are installed')
    .option('--project <dir>', 'target project directory', '.')
    .action((flags: { project: string }) => {
      const project = resolve(flags.project);
      const hasCmd = existsSync(join(project, '.claude/commands/strop.md'));
      const hasHook = existsSync(join(project, '.claude/hooks/strop-session-end.mjs'));
      console.log(`/strop command   ${hasCmd ? 'installed' : 'not installed'}`);
      console.log(`SessionEnd hook  ${hasHook ? 'installed' : 'not installed'}`);
      console.log(`plugin dir       ${pluginRoot()}`);
    });
}

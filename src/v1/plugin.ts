import { type Hooks, type Plugin as PluginV1, type PluginInput } from '@opencode-ai/plugin';
import { mkdirSync, writeFileSync } from 'node:fs';
import { opencodeStateDir, profilesDir, sessionsDir } from '../app/paths.ts';
import { createRuntime as createRulesRuntime } from '../rules-engine/runtime/create-runtime.js';
import { wireV1Rules, createV1RuntimePort } from '../rules-engine/runtime/v1-adapter.js';
import {
  parsePluginOptions,
  resolveAdditionalRuleDirectories,
} from '../rules-engine/config/plugin-options.js';
import { createRuleMatchContextProvider } from '../rules-engine/runtime/match-context-provider.js';
import { createDebugLog } from '../rules-engine/shared/debug.js';
import { adaptV1ToolOutput } from './tool-output.ts';

const SessionGuardPluginV1: PluginV1 = async (ctx: PluginInput): Promise<Hooks> => {
  console.error('[session-guard] plugin v1');

  const projectDir = ctx.directory;
  const baseDir = opencodeStateDir();

  const profiles = profilesDir(projectDir);

  const runtime = sessionsDir(baseDir);
  try {
    mkdirSync(runtime, { recursive: true });
  } catch {
    /* не критично */
  }

  // The computed defaults are handed to this instance, never written into
  // process.env. Writing them turned the first project's local default into a
  // global override, and a second plugin instance for another project was
  // served the first project's profiles and sessions.
  try {
    const { createRuntime } = await import('../app/runtime.ts');
    // Разделяемый провайдер наблюдений правил и автостарта, создаётся ДО
    // createRuntime: getCurrentStage резолвится ленивой ссылкой, потому что
    // сам провайдер должен быть встроен в hooks.
    let getCurrentStage: ((sessionID: string) => Promise<string | undefined>) | undefined;
    const matchContextProvider = createRuleMatchContextProvider({
      projectDirectory: ctx.worktree || ctx.directory,
      getCurrentStage: (sessionID) => getCurrentStage?.(sessionID) ?? Promise.resolve(undefined),
      debugLog: createDebugLog(),
    });
    const hooks = createRuntime(ctx, {
      storeDir: runtime,
      profilesDir: profiles,
      matchContextProvider,
    });
    getCurrentStage = hooks.getCurrentStage;
    const pluginOptions = ctx as PluginInput & { options?: unknown };
    const { additionalRuleDirectories } = parsePluginOptions(
      pluginOptions.options as Readonly<Record<string, unknown>> | undefined
    );
    const rulesRuntime = await createRulesRuntime({
      port: createV1RuntimePort({
        hooks,
        client: ctx.client,
        directory: ctx.worktree || ctx.directory,
      }),
      directory: ctx.worktree || ctx.directory,
      projectDirectory: ctx.directory,
      // Общий провайдер передаётся в rules-runtime: при внешнем провайдере
      // opts.getCurrentStage игнорируется (create-runtime.ts), поэтому стадж
      // автостарта идёт через ленивую ссылку, которую провайдер держит сам.
      matchContextProvider,
      additionalRuleDirectories: resolveAdditionalRuleDirectories(
        additionalRuleDirectories,
        ctx.directory
      ),
    });
    adaptV1ToolOutput(hooks);
    const rulesCleanup = await wireV1Rules(rulesRuntime, hooks);
    const runtimeDispose = hooks.dispose;
    hooks.dispose = async () => {
      try {
        await rulesCleanup();
      } finally {
        await runtimeDispose?.();
      }
    };
    return hooks;
  } catch (e) {
    console.error('[session-guard] init error:', process.env.OPENCODE_HARNESS_DIR);
    writeFileSync(
      `${runtime}/sm-init-error.json`,
      JSON.stringify({
        error: e instanceof Error ? e.message : String(e),
        stack: e instanceof Error ? e.stack?.slice(0, 500) : '',
        ts: new Date().toISOString(),
      })
    );
    return {};
  }
};

export default SessionGuardPluginV1;

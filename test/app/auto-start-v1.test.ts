import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOpencodeClient } from '@opencode-ai/sdk/client';
import { createRuntime, type RuntimeHooks } from '../../src/app/runtime.ts';
import { createRuntime as createRulesRuntime } from '../../src/rules-engine/runtime/create-runtime.ts';
import { createV1RuntimePort, wireV1Rules } from '../../src/rules-engine/runtime/v1-adapter.ts';
import { createRuleMatchContextProvider } from '../../src/rules-engine/runtime/match-context-provider.ts';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true });
});

function fixture(): { root: string; profilesDir: string; storeDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'session-guard-auto-start-v1-'));
  temporaryDirectories.push(root);
  return { root, profilesDir: join(root, 'profiles'), storeDir: join(root, 'store') };
}

function addProfile(profilesDir: string, id: string, trigger: string): void {
  const dir = join(profilesDir, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'profile.json'), JSON.stringify({ id, schemas: ['default.yaml'] }));
  writeFileSync(join(dir, 'default.yaml'), `${trigger}\nstages:\n  start: {}\n`);
}

function v1Ctx(root: string, overrides: Record<string, unknown> = {}) {
  return {
    client: createOpencodeClient(),
    project: { id: 'test', name: 'test', directory: root, worktree: root, time: { created: 0 } },
    directory: root,
    worktree: root,
    serverUrl: new URL('http://localhost:0'),
    $: Bun.$,
    experimental_workspace: { register: () => undefined },
    ...overrides,
  };
}

/**
 * Собирает V1-путь так, как это делает src/v1/plugin.ts: PluginInput-ветка
 * createRuntime + общий RuleMatchContextProvider + rules-runtime + wireV1Rules.
 */
async function makeV1Runtime(
  root: string,
  profilesDir: string,
  storeDir: string,
  overrides: Record<string, unknown> = {}
): Promise<{
  cleanup: () => Promise<void>;
  hooks: RuntimeHooks;
  provider: ReturnType<typeof createRuleMatchContextProvider>;
  rulesRuntime: Awaited<ReturnType<typeof createRulesRuntime>>;
}> {
  const matchContextProvider = createRuleMatchContextProvider({
    projectDirectory: root,
    debugLog: () => undefined,
  });
  const hooks = createRuntime(v1Ctx(root, overrides) as never, {
    profilesDir,
    storeDir,
    matchContextProvider,
  });
  const rulesRuntime = await createRulesRuntime({
    port: createV1RuntimePort({
      hooks: hooks as never,
      client: (v1Ctx(root) as { client: unknown }).client as never,
      directory: root,
    }),
    directory: root,
    projectDirectory: root,
    additionalRuleDirectories: [],
    matchContextProvider,
  });
  const cleanup = await wireV1Rules(rulesRuntime, hooks as never);
  return { cleanup, hooks, provider: matchContextProvider, rulesRuntime };
}

async function promptFrom(hooks: RuntimeHooks, sessionID: string, text: string): Promise<void> {
  const chatMessage = hooks['chat.message'] as unknown as (
    input: { sessionID: string },
    output: { message: { id: string }; parts: Array<Record<string, unknown>> }
  ) => Promise<void>;
  await chatMessage(
    { sessionID },
    {
      message: { id: `msg-${sessionID}` },
      parts: [{ id: 'a', type: 'text', text, synthetic: false }],
    }
  );
}

async function readObservation(
  hooks: RuntimeHooks,
  sessionID: string,
  filePath: string,
  content: string
): Promise<void> {
  const toolAfter = hooks['tool.execute.after'] as unknown as (
    input: { tool: string; sessionID: string; callID: string; args: unknown },
    output: { title: string; output: string; metadata: unknown }
  ) => Promise<void>;
  await toolAfter(
    { tool: 'read', sessionID, callID: `call-${sessionID}`, args: { filePath } },
    { title: 'read', output: `Read file ${filePath}\n${content}`, metadata: null }
  );
}

async function beforeBash(hooks: RuntimeHooks, sessionID: string, command: string): Promise<void> {
  const before = hooks['tool.execute.before'] as unknown as (
    input: { tool: string; sessionID: string; callID: string; agent?: string; messageID?: string },
    output: { args: unknown }
  ) => Promise<void>;
  await before({ tool: 'bash', sessionID, callID: `call-${sessionID}` }, { args: { command } });
}

type StoredSession = { profileId?: string; schemaId?: string } | null;

async function loadStored(storeDir: string, sessionID: string): Promise<StoredSession> {
  // Возвращает только публичный срез сессии (проверяется через toMatchObject).
  const { WorkflowStore } = await import('../../src/session/session-store.ts');
  const raw = await new WorkflowStore(storeDir).load(sessionID);
  return raw ? { profileId: raw.profileId, schemaId: raw.schemaId } : null;
}

describe('workflow auto-start in V1', () => {
  it('starts a workflow from a file observation before bash (V1 path)', async () => {
    const { root, profilesDir, storeDir } = fixture();
    addProfile(
      profilesDir,
      'files',
      'autoStartTrigger:\n  globs: [src/**]\n  fileContains: [auto-start-observation]\n  match: all'
    );

    const { cleanup, hooks } = await makeV1Runtime(root, profilesDir, storeDir);
    try {
      await readObservation(hooks, 'session-1', 'src/example.ts', '1: auto-start-observation');
      await beforeBash(hooks, 'session-1', 'npm test');
    } finally {
      await cleanup();
    }

    expect(await loadStored(storeDir, 'session-1')).toMatchObject({
      profileId: 'files',
      schemaId: 'default',
    });
  });

  it('starts a workflow from a keyword prompt before bash (V1 chat.message path)', async () => {
    const { root, profilesDir, storeDir } = fixture();
    addProfile(profilesDir, 'review', 'autoStartTrigger:\n  keywords: [review]');

    const { cleanup, hooks } = await makeV1Runtime(root, profilesDir, storeDir);
    try {
      await promptFrom(hooks, 'session-1', '/review inspect this change');
      await beforeBash(hooks, 'session-1', 'npm test');
    } finally {
      await cleanup();
    }

    expect(await loadStored(storeDir, 'session-1')).toMatchObject({
      profileId: 'review',
      schemaId: 'default',
    });
  });

  it('does not start a workflow when the keyword does not match', async () => {
    const { root, profilesDir, storeDir } = fixture();
    addProfile(profilesDir, 'review', 'autoStartTrigger:\n  keywords: [review]');

    const { cleanup, hooks } = await makeV1Runtime(root, profilesDir, storeDir);
    try {
      await promptFrom(hooks, 'session-1', 'run the tests');
      await beforeBash(hooks, 'session-1', 'npm test');
    } finally {
      await cleanup();
    }

    expect(await loadStored(storeDir, 'session-1')).toBeNull();
  });

  it('resolves a child session to its root via client.session.get parentID', async () => {
    const { root, profilesDir, storeDir } = fixture();
    addProfile(profilesDir, 'review', 'autoStartTrigger:\n  keywords: [review]');

    const { cleanup, hooks } = await makeV1Runtime(root, profilesDir, storeDir, {
      client: {
        session: {
          get: async () => ({ data: { parentID: 'root-session' } }),
        },
        tool: { ids: async () => ({ data: [] }) },
        app: { log: async () => {} },
        post: async () => undefined,
        mcp: { status: async () => ({ data: {} }) },
        prompt: async () => undefined,
      },
    });
    try {
      await promptFrom(hooks, 'child-session', '/review inspect this change');
      await beforeBash(hooks, 'child-session', 'npm test');
    } finally {
      await cleanup();
    }

    expect(await loadStored(storeDir, 'root-session')).toMatchObject({
      profileId: 'review',
      schemaId: 'default',
    });
    expect(await loadStored(storeDir, 'child-session')).toBeNull();
  });
});

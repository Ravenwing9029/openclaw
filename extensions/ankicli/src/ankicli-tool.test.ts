import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { ankicliToolNames, createAnkiCliTool } from "./ankicli-tool.js";

const spawnState = vi.hoisted(() => ({
  queue: [] as Array<{ stdout: string; stderr?: string; exitCode?: number | null }>,
  spawn: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => spawnState.spawn(...args),
  };
});

let moduleExports: typeof import("./ankicli-tool.js");

function fakeApi(overrides: Partial<OpenClawPluginApi> = {}): OpenClawPluginApi {
  return {
    id: "ankicli",
    name: "ankicli",
    source: "test",
    registrationMode: "full",
    config: {},
    pluginConfig: {},
    runtime: { version: "test" } as never,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    registerTool() {},
    registerChannel() {},
    registerGatewayMethod() {},
    registerCli() {},
    registerService() {},
    registerProvider() {},
    registerSpeechProvider() {},
    registerMediaUnderstandingProvider() {},
    registerImageGenerationProvider() {},
    registerWebSearchProvider() {},
    registerInteractiveHandler() {},
    onConversationBindingResolved() {},
    registerHook() {},
    registerHttpRoute() {},
    registerCommand() {},
    registerContextEngine() {},
    registerMemoryPromptSection() {},
    on() {},
    resolvePath: (value) => `/resolved/${value}`,
    ...overrides,
  };
}

function queueJsonEnvelope(envelope: Record<string, unknown>, exitCode = 0) {
  spawnState.queue.push({
    stdout: JSON.stringify(envelope),
    exitCode,
  });
}

function queueSpawnError(error: Error & { code?: string }) {
  spawnState.spawn.mockImplementationOnce(() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => true;
    setImmediate(() => child.emit("error", error));
    return child;
  });
}

describe("ankicli plugin tool", () => {
  beforeEach(async () => {
    moduleExports = await import("./ankicli-tool.js");
    spawnState.queue.length = 0;
    spawnState.spawn.mockReset();
    spawnState.spawn.mockImplementation(() => {
      const next = spawnState.queue.shift() ?? { stdout: "{}", exitCode: 0 };
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        kill: () => boolean;
      };
      child.stdout = stdout;
      child.stderr = stderr;
      child.kill = () => true;
      setImmediate(() => {
        stdout.end(next.stdout);
        stderr.end(next.stderr ?? "");
        child.emit("exit", next.exitCode ?? 0);
      });
      return child;
    });
  });

  it("exports the expected tool names", () => {
    expect(ankicliToolNames).toEqual([
      "anki_collection_info",
      "anki_deck_list",
      "anki_model_list",
      "anki_search_notes",
      "anki_search_cards",
      "anki_note_get",
      "anki_note_add",
      "anki_note_update",
      "anki_card_suspend",
      "anki_card_unsuspend",
    ]);
  });

  it("builds collection info argv from plugin config", async () => {
    queueJsonEnvelope({
      ok: true,
      backend: "python-anki",
      data: { collection_path: "/tmp/collection.anki2" },
      meta: {},
    });

    const tool = createAnkiCliTool(
      fakeApi({
        pluginConfig: {
          ankicliPath: "./.venv/bin/ankicli",
          backend: "python-anki",
          collectionPath: "./fixtures/test.anki2",
        },
      }),
      {
        name: "anki_collection_info",
        label: "Anki Collection Info",
        description: "x",
        parameters: moduleExports.ankicliPluginConfigSchema,
        buildArgs: () => ["collection", "info"],
      },
    );

    await tool.execute("call1", {});

    expect(spawnState.spawn).toHaveBeenCalledWith(
      "/resolved/./.venv/bin/ankicli",
      [
        "--json",
        "--backend",
        "python-anki",
        "--collection",
        "/resolved/./fixtures/test.anki2",
        "collection",
        "info",
      ],
      expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] }),
    );
  });

  it("builds search note argv with limit and offset", async () => {
    queueJsonEnvelope({
      ok: true,
      backend: "python-anki",
      data: { items: [1, 2], total: 2 },
      meta: {},
    });

    const tool = createAnkiCliTool(fakeApi(), {
      name: "anki_search_notes",
      label: "Anki Search Notes",
      description: "x",
      parameters: moduleExports.ankicliPluginConfigSchema,
      buildArgs: (params: { query: string; limit?: number; offset?: number }) => [
        "search",
        "notes",
        "--query",
        params.query,
        "--limit",
        String(params.limit),
        "--offset",
        String(params.offset),
      ],
    });

    await tool.execute("call2", { query: "deck:Default", limit: 10, offset: 3 });

    expect(spawnState.spawn).toHaveBeenCalledWith(
      "ankicli",
      ["--json", "search", "notes", "--query", "deck:Default", "--limit", "10", "--offset", "3"],
      expect.anything(),
    );
  });

  it("builds note add argv with fields tags and dry-run", async () => {
    queueJsonEnvelope({
      ok: true,
      backend: "python-anki",
      data: { id: 123, dry_run: true },
      meta: {},
    });

    const tool = createAnkiCliTool(fakeApi(), {
      name: "anki_note_add",
      label: "Anki Note Add",
      description: "x",
      parameters: moduleExports.ankicliPluginConfigSchema,
      buildArgs: (params: {
        deck: string;
        model: string;
        fields: Record<string, string>;
        tags?: string[];
        dryRun?: boolean;
      }) => {
        const args = ["note", "add", "--deck", params.deck, "--model", params.model];
        for (const [name, value] of Object.entries(params.fields)) {
          args.push("--field", `${name}=${value}`);
        }
        for (const tag of params.tags ?? []) {
          args.push("--tag", tag);
        }
        if (params.dryRun) {
          args.push("--dry-run");
        }
        return args;
      },
    });

    await tool.execute("call3", {
      deck: "Default",
      model: "Basic",
      fields: { Front: "Q", Back: "A" },
      tags: ["tag1", "tag2"],
      dryRun: true,
    });

    expect(spawnState.spawn).toHaveBeenCalledWith(
      "ankicli",
      [
        "--json",
        "note",
        "add",
        "--deck",
        "Default",
        "--model",
        "Basic",
        "--field",
        "Front=Q",
        "--field",
        "Back=A",
        "--tag",
        "tag1",
        "--tag",
        "tag2",
        "--dry-run",
      ],
      expect.anything(),
    );
  });

  it("passes ANKICONNECT_URL when configured", async () => {
    queueJsonEnvelope({
      ok: true,
      backend: "ankiconnect",
      data: { items: [] },
      meta: {},
    });

    const tool = createAnkiCliTool(
      fakeApi({
        pluginConfig: { ankiconnectUrl: "http://127.0.0.1:9999", backend: "ankiconnect" },
      }),
      {
        name: "anki_deck_list",
        label: "Anki Deck List",
        description: "x",
        parameters: moduleExports.ankicliPluginConfigSchema,
        buildArgs: () => ["deck", "list"],
      },
    );

    await tool.execute("call4", {});

    expect(spawnState.spawn.mock.calls[0]?.[2]).toMatchObject({
      env: expect.objectContaining({ ANKICONNECT_URL: "http://127.0.0.1:9999" }),
    });
  });

  it("raises structured CLI errors from nonzero exits", async () => {
    queueJsonEnvelope(
      {
        ok: false,
        backend: "python-anki",
        error: {
          code: "COLLECTION_REQUIRED",
          message: "collection path required",
          details: { hint: "--collection" },
        },
        meta: {},
      },
      4,
    );

    const tool = createAnkiCliTool(fakeApi(), {
      name: "anki_collection_info",
      label: "Anki Collection Info",
      description: "x",
      parameters: moduleExports.ankicliPluginConfigSchema,
      buildArgs: () => ["collection", "info"],
    });

    await expect(tool.execute("call5", {})).rejects.toMatchObject({
      name: "AnkiCliToolError",
      code: "COLLECTION_REQUIRED",
      backend: "python-anki",
      details: { hint: "--collection" },
    });
  });

  it("rejects invalid JSON from ankicli", async () => {
    spawnState.queue.push({
      stdout: "not json",
      exitCode: 0,
    });

    const tool = createAnkiCliTool(fakeApi(), {
      name: "anki_collection_info",
      label: "Anki Collection Info",
      description: "x",
      parameters: moduleExports.ankicliPluginConfigSchema,
      buildArgs: () => ["collection", "info"],
    });

    await expect(tool.execute("call6", {})).rejects.toThrow(/invalid JSON/);
  });

  it("rejects missing ankicli executable cleanly", async () => {
    const err = Object.assign(new Error("spawn failed"), { code: "ENOENT" });
    queueSpawnError(err);

    const tool = createAnkiCliTool(fakeApi(), {
      name: "anki_collection_info",
      label: "Anki Collection Info",
      description: "x",
      parameters: moduleExports.ankicliPluginConfigSchema,
      buildArgs: () => ["collection", "info"],
    });

    await expect(tool.execute("call7", {})).rejects.toThrow(/executable not found/);
  });
});

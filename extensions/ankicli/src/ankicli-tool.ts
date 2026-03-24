import { spawn } from "node:child_process";
import path from "node:path";
import { Type, type Static, type TSchema } from "@sinclair/typebox";
import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";

const BACKEND_VALUES = ["python-anki", "ankiconnect"] as const;

type BackendName = (typeof BACKEND_VALUES)[number];

type AnkiCliPluginConfig = {
  ankicliPath?: string;
  backend?: string;
  collectionPath?: string;
  ankiconnectUrl?: string;
};

type CliEnvelope = {
  ok: boolean;
  backend: string;
  data?: Record<string, unknown>;
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
  meta?: Record<string, unknown>;
};

type ToolSpec<TSchemaValue extends TSchema> = {
  name: string;
  label: string;
  description: string;
  parameters: TSchemaValue;
  buildArgs: (params: Static<TSchemaValue>) => string[];
  summarize?: (data: Record<string, unknown>) => string;
};

const FieldsSchema = Type.Record(Type.String(), Type.String());

const ToolSpecs = [
  {
    name: "anki_collection_info",
    label: "Anki Collection Info",
    description: "Fetch high-level collection metadata and counts through ankicli.",
    parameters: Type.Object({}, { additionalProperties: false }),
    buildArgs: () => ["collection", "info"],
    summarize: (data) =>
      `Fetched collection info via ${String(data.backend_available ?? "unknown")}.`,
  },
  {
    name: "anki_deck_list",
    label: "Anki Deck List",
    description: "List decks in the configured collection through ankicli.",
    parameters: Type.Object({}, { additionalProperties: false }),
    buildArgs: () => ["deck", "list"],
    summarize: (data) => `Returned ${countItems(data)} decks.`,
  },
  {
    name: "anki_model_list",
    label: "Anki Model List",
    description: "List note types in the configured collection through ankicli.",
    parameters: Type.Object({}, { additionalProperties: false }),
    buildArgs: () => ["model", "list"],
    summarize: (data) => `Returned ${countItems(data)} note types.`,
  },
  {
    name: "anki_search_notes",
    label: "Anki Search Notes",
    description: "Search note ids with an Anki-style query through ankicli.",
    parameters: Type.Object(
      {
        query: Type.String(),
        limit: Type.Optional(Type.Number({ minimum: 0 })),
        offset: Type.Optional(Type.Number({ minimum: 0 })),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => buildSearchArgs("notes", params.query, params.limit, params.offset),
    summarize: (data) =>
      `Returned ${countItems(data)} notes (total=${String(data.total ?? countItems(data))}).`,
  },
  {
    name: "anki_search_cards",
    label: "Anki Search Cards",
    description: "Search card ids with an Anki-style query through ankicli.",
    parameters: Type.Object(
      {
        query: Type.String(),
        limit: Type.Optional(Type.Number({ minimum: 0 })),
        offset: Type.Optional(Type.Number({ minimum: 0 })),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => buildSearchArgs("cards", params.query, params.limit, params.offset),
    summarize: (data) =>
      `Returned ${countItems(data)} cards (total=${String(data.total ?? countItems(data))}).`,
  },
  {
    name: "anki_note_get",
    label: "Anki Note Get",
    description: "Fetch one normalized note record by id through ankicli.",
    parameters: Type.Object(
      {
        id: Type.Number(),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => ["note", "get", "--id", String(params.id)],
    summarize: (data) => `Fetched note ${String(data.id ?? "?")}.`,
  },
  {
    name: "anki_note_add",
    label: "Anki Note Add",
    description: "Add a note through ankicli with optional dry-run safety.",
    parameters: Type.Object(
      {
        deck: Type.String(),
        model: Type.String(),
        fields: FieldsSchema,
        tags: Type.Optional(Type.Array(Type.String())),
        dryRun: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => {
      const args = ["note", "add", "--deck", params.deck, "--model", params.model];
      appendFieldArgs(args, params.fields);
      appendTagArgs(args, params.tags);
      if (params.dryRun === true) {
        args.push("--dry-run");
      }
      return args;
    },
    summarize: (data) =>
      `Note add completed for note ${String(data.id ?? "?")} (dry_run=${String(data.dry_run ?? false)}).`,
  },
  {
    name: "anki_note_update",
    label: "Anki Note Update",
    description: "Update note fields through ankicli with optional dry-run safety.",
    parameters: Type.Object(
      {
        id: Type.Number(),
        fields: FieldsSchema,
        dryRun: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => {
      const args = ["note", "update", "--id", String(params.id)];
      appendFieldArgs(args, params.fields);
      if (params.dryRun === true) {
        args.push("--dry-run");
      }
      return args;
    },
    summarize: (data) =>
      `Note update completed for note ${String(data.id ?? "?")} (dry_run=${String(data.dry_run ?? false)}).`,
  },
  {
    name: "anki_card_suspend",
    label: "Anki Card Suspend",
    description: "Suspend a card through ankicli with explicit yes/dry-run flags.",
    parameters: Type.Object(
      {
        id: Type.Number(),
        yes: Type.Optional(Type.Boolean()),
        dryRun: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => buildCardMutationArgs("suspend", params.id, params.yes, params.dryRun),
    summarize: (data) =>
      `Card ${String(data.id ?? "?")} suspend result (dry_run=${String(data.dry_run ?? false)}).`,
  },
  {
    name: "anki_card_unsuspend",
    label: "Anki Card Unsuspend",
    description: "Unsuspend a card through ankicli with explicit yes/dry-run flags.",
    parameters: Type.Object(
      {
        id: Type.Number(),
        yes: Type.Optional(Type.Boolean()),
        dryRun: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    buildArgs: (params) => buildCardMutationArgs("unsuspend", params.id, params.yes, params.dryRun),
    summarize: (data) =>
      `Card ${String(data.id ?? "?")} unsuspend result (dry_run=${String(data.dry_run ?? false)}).`,
  },
] satisfies Array<ToolSpec<TSchema>>;

function stringEnum<T extends readonly string[]>(values: T) {
  return Type.Unsafe<T[number]>({
    type: "string",
    enum: [...values],
  });
}

function resolvePluginConfig(api: OpenClawPluginApi): {
  ankicliPath: string;
  backend?: BackendName;
  collectionPath?: string;
  ankiconnectUrl?: string;
} {
  const config = (api.pluginConfig ?? {}) as AnkiCliPluginConfig;
  const rawPath =
    typeof config.ankicliPath === "string" && config.ankicliPath.trim()
      ? config.ankicliPath.trim()
      : "ankicli";
  const ankicliPath =
    rawPath.includes(path.sep) || rawPath.startsWith(".") ? api.resolvePath(rawPath) : rawPath;
  const collectionPath =
    typeof config.collectionPath === "string" && config.collectionPath.trim()
      ? api.resolvePath(config.collectionPath.trim())
      : undefined;
  const backend =
    typeof config.backend === "string" &&
    (BACKEND_VALUES as readonly string[]).includes(config.backend.trim())
      ? (config.backend.trim() as BackendName)
      : undefined;
  const ankiconnectUrl =
    typeof config.ankiconnectUrl === "string" && config.ankiconnectUrl.trim()
      ? config.ankiconnectUrl.trim()
      : undefined;

  return {
    ankicliPath,
    backend,
    collectionPath,
    ankiconnectUrl,
  };
}

function countItems(data: Record<string, unknown>): number {
  const items = data.items;
  return Array.isArray(items) ? items.length : 0;
}

function appendFieldArgs(args: string[], fields: Record<string, string>) {
  for (const [name, value] of Object.entries(fields)) {
    args.push("--field", `${name}=${value}`);
  }
}

function appendTagArgs(args: string[], tags?: string[]) {
  for (const tag of tags ?? []) {
    args.push("--tag", tag);
  }
}

function buildSearchArgs(kind: "notes" | "cards", query: string, limit?: number, offset?: number) {
  const args = ["search", kind, "--query", query];
  if (typeof limit === "number") {
    args.push("--limit", String(limit));
  }
  if (typeof offset === "number") {
    args.push("--offset", String(offset));
  }
  return args;
}

function buildCardMutationArgs(
  command: "suspend" | "unsuspend",
  id: number,
  yes?: boolean,
  dryRun?: boolean,
) {
  const args = ["card", command, "--id", String(id)];
  if (yes === true) {
    args.push("--yes");
  }
  if (dryRun === true) {
    args.push("--dry-run");
  }
  return args;
}

function buildCliArgv(params: {
  config: ReturnType<typeof resolvePluginConfig>;
  commandArgs: string[];
}): string[] {
  const argv = ["--json"];
  if (params.config.backend) {
    argv.push("--backend", params.config.backend);
  }
  if (params.config.collectionPath) {
    argv.push("--collection", params.config.collectionPath);
  }
  argv.push(...params.commandArgs);
  return argv;
}

async function runSubprocessOnce(params: {
  execPath: string;
  argv: string[];
  env?: Record<string, string | undefined>;
  timeoutMs: number;
  maxStdoutBytes: number;
}) {
  return await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>(
    (resolve, reject) => {
      const child = spawn(params.execPath, params.argv, {
        env: { ...process.env, ...params.env },
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let settled = false;

      const settle = (
        result:
          | { ok: true; value: { stdout: string; stderr: string; exitCode: number | null } }
          | { ok: false; error: Error },
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (result.ok) {
          resolve(result.value);
        } else {
          reject(result.error);
        }
      };

      const failAndTerminate = (message: string) => {
        try {
          child.kill("SIGKILL");
        } finally {
          settle({ ok: false, error: new Error(message) });
        }
      };

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");

      child.stdout?.on("data", (chunk) => {
        const value = String(chunk);
        stdoutBytes += Buffer.byteLength(value, "utf8");
        if (stdoutBytes > params.maxStdoutBytes) {
          failAndTerminate("ankicli output exceeded maxStdoutBytes");
          return;
        }
        stdout += value;
      });

      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });

      const timer = setTimeout(
        () => {
          failAndTerminate("ankicli subprocess timed out");
        },
        Math.max(200, params.timeoutMs),
      );

      child.once("error", (error) => {
        settle({ ok: false, error });
      });

      child.once("exit", (exitCode) => {
        settle({ ok: true, value: { stdout, stderr, exitCode } });
      });
    },
  );
}

function parseEnvelope(stdout: string): CliEnvelope {
  const trimmed = stdout.trim();
  const tryParse = (value: string) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  };

  let parsed = tryParse(trimmed);
  if (parsed === undefined) {
    const suffixMatch = trimmed.match(/({[\s\S]*}|\[[\s\S]*])\s*$/);
    if (suffixMatch?.[1]) {
      parsed = tryParse(suffixMatch[1]);
    }
  }
  if (parsed === undefined || !parsed || typeof parsed !== "object") {
    throw new Error("ankicli returned invalid JSON");
  }
  const candidate = parsed as Partial<CliEnvelope>;
  if (typeof candidate.ok !== "boolean" || typeof candidate.backend !== "string") {
    throw new Error("ankicli returned invalid JSON envelope");
  }
  return candidate as CliEnvelope;
}

function buildErrorFromEnvelope(envelope: CliEnvelope): Error {
  const code = envelope.error?.code ?? "ANKICLI_ERROR";
  const message = envelope.error?.message ?? "ankicli command failed";
  const error = new Error(`${code}: ${message}`) as Error & {
    code?: string;
    details?: Record<string, unknown>;
    backend?: string;
  };
  error.name = "AnkiCliToolError";
  error.code = code;
  error.details = envelope.error?.details;
  error.backend = envelope.backend;
  return error;
}

function renderToolText(spec: ToolSpec<TSchema>, data: Record<string, unknown>): string {
  if (spec.summarize) {
    return `${spec.summarize(data)}\n${JSON.stringify(data, null, 2)}`;
  }
  return JSON.stringify(data, null, 2);
}

export function registerAnkiCliTools(api: OpenClawPluginApi) {
  for (const spec of ToolSpecs) {
    api.registerTool(createToolFactory(api, spec), { name: spec.name });
  }
}

function createToolFactory<TSchemaValue extends TSchema>(
  api: OpenClawPluginApi,
  spec: ToolSpec<TSchemaValue>,
) {
  return () => createAnkiCliTool(api, spec);
}

export function createAnkiCliTool<TSchemaValue extends TSchema>(
  api: OpenClawPluginApi,
  spec: ToolSpec<TSchemaValue>,
): AnyAgentTool {
  return {
    name: spec.name,
    label: spec.label,
    description: spec.description,
    parameters: spec.parameters,
    execute: async (_toolCallId, rawParams) => {
      const config = resolvePluginConfig(api);
      const argv = buildCliArgv({
        config,
        commandArgs: spec.buildArgs(rawParams as Static<TSchemaValue>),
      });
      const env =
        config.ankiconnectUrl !== undefined ? { ANKICONNECT_URL: config.ankiconnectUrl } : {};
      let result;
      try {
        result = await runSubprocessOnce({
          execPath: config.ankicliPath,
          argv,
          env,
          timeoutMs: 20_000,
          maxStdoutBytes: 1_000_000,
        });
      } catch (error) {
        const normalized = error as NodeJS.ErrnoException;
        if (normalized.code === "ENOENT") {
          throw new Error(`ankicli executable not found: ${config.ankicliPath}`);
        }
        throw error;
      }

      const envelope = parseEnvelope(result.stdout);
      if (!envelope.ok) {
        throw buildErrorFromEnvelope(envelope);
      }

      const data = envelope.data ?? {};
      return {
        content: [
          {
            type: "text",
            text: renderToolText(spec, data),
          },
        ],
        details: {
          backend: envelope.backend,
          data,
          meta: envelope.meta ?? {},
        },
      };
    },
  };
}

export const ankicliPluginConfigSchema = Type.Object(
  {
    ankicliPath: Type.Optional(Type.String()),
    backend: Type.Optional(stringEnum(BACKEND_VALUES)),
    collectionPath: Type.Optional(Type.String()),
    ankiconnectUrl: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const ankicliToolNames = ToolSpecs.map((spec) => spec.name);

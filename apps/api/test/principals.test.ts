// Default client mapping plus run-identity legs (API-01). DB-free per D-21:
// the registry is parsed from inline yaml text plus a stub env, never from
// live secrets or the network.

import { describe, expect, it } from "vitest";
import {
  assertTokensPresent,
  DEFAULT_APP_CLIENT_ID,
  InvalidThreadError,
  isValidThreadId,
  loadRegistryFromFile,
  mintRunContext,
  parseClientRegistry,
  resolveDefaultClient,
  THREAD_ID_MAX_LENGTH,
  type ClientRegistry,
} from "../src/principals.js";

const REGISTRY_YAML = `
version: 1
clients:
  - clientId: analytics_app
    tokenEnv: MCP_TOKEN_APP
    scopes: [schema:read, data:read]
`;

function fixtureRegistry(): ClientRegistry {
  const lines = REGISTRY_YAML.split("\n");
  const clients: ClientRegistry["clients"] = [];
  let current: Record<string, unknown> | null = null;
  for (const line of lines) {
    const clientMatch = /^\s*-\s*clientId:\s*(\S+)/.exec(line);
    if (clientMatch) {
      current = { clientId: clientMatch[1] };
      clients.push(current as unknown as ClientRegistry["clients"][number]);
      continue;
    }
    if (!current) continue;
    const kv = /^\s*([A-Za-z]+):\s*(.+?)\s*$/.exec(line);
    if (!kv) continue;
    const [, key, raw] = kv;
    if (key === "scopes") {
      current[key] = raw.replace(/[\[\]]/g, "").split(",").map((s) => s.trim());
    } else {
      current[key] = raw;
    }
  }
  return parseClientRegistry({ version: 1, clients });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function stubEnv(): NodeJS.ProcessEnv {
  return {
    MCP_TOKEN_APP: "stub-app",
  } as NodeJS.ProcessEnv;
}

describe("default client resolution", () => {
  it("resolves the default analytics_app client and its scopes", () => {
    const registry = fixtureRegistry();
    const resolved = resolveDefaultClient(registry, stubEnv());
    expect(resolved.principal).toEqual({
      userId: DEFAULT_APP_CLIENT_ID,
      scopes: ["schema:read", "data:read"],
    });
    expect(resolved.token).toBe("stub-app");
  });

  it("throws fail-fast when a token env var is missing", () => {
    const registry = fixtureRegistry();
    const env = {};
    expect(() => assertTokensPresent(registry, env)).toThrow(/MCP_TOKEN_APP/);
    expect(() => resolveDefaultClient(registry, env)).toThrow(/MCP_TOKEN_APP/);
  });

  it("loads the real policies file with only the non-evalOnly analytics_app client", () => {
    const registry = loadRegistryFromFile();
    expect(registry.version).toBe(1);
    expect(registry.clients.map((c) => c.clientId)).toEqual([DEFAULT_APP_CLIENT_ID]);
  });

  it("drops evalOnly clients so boot never needs their token", () => {
    const registry = parseClientRegistry({
      version: 1,
      clients: [
        { clientId: "analytics_app", tokenEnv: "MCP_TOKEN_APP", scopes: ["schema:read"] },
        {
          clientId: "eval_probe",
          tokenEnv: "MCP_TOKEN_EVAL_PROBE",
          scopes: ["schema:read"],
          evalOnly: true,
        },
      ],
    });
    expect(registry.clients.map((c) => c.clientId)).toEqual(["analytics_app"]);
    expect(() =>
      assertTokensPresent(registry, { MCP_TOKEN_APP: "x" } as NodeJS.ProcessEnv),
    ).not.toThrow();
  });

  it("rejects a clientId shared by a served and an evalOnly client", () => {
    expect(() =>
      parseClientRegistry({
        version: 1,
        clients: [
          { clientId: "analytics_app", tokenEnv: "MCP_TOKEN_APP", scopes: ["schema:read"] },
          {
            clientId: "analytics_app",
            tokenEnv: "MCP_TOKEN_EVAL_PROBE",
            scopes: ["schema:read"],
            evalOnly: true,
          },
        ],
      }),
    ).toThrow(/unique clientId/);
  });

  it("rejects a non-boolean evalOnly flag", () => {
    expect(() =>
      parseClientRegistry({
        version: 1,
        clients: [
          {
            clientId: "analytics_app",
            tokenEnv: "MCP_TOKEN_APP",
            scopes: ["schema:read"],
            evalOnly: "yes",
          },
        ],
      }),
    ).toThrow(/evalOnly/);
  });
});

describe("client registry shape guard", () => {
  it("rejects malformed registries", () => {
    expect(() => parseClientRegistry(null)).toThrow(/mapping/);
    expect(() => parseClientRegistry({ version: 2, clients: [] })).toThrow();
    expect(() => parseClientRegistry({ version: 1, clients: [] })).toThrow(/non-empty/);
    expect(() =>
      parseClientRegistry({
        version: 1,
        clients: [{ clientId: "a", scopes: ["data:read"] }],
      }),
    ).toThrow(/tokenEnv/);
    expect(() =>
      parseClientRegistry({
        version: 1,
        clients: [
          { clientId: "a", tokenEnv: "T_A", scopes: ["data:read"] },
          { clientId: "a", tokenEnv: "T_B", scopes: ["data:read"] },
        ],
      }),
    ).toThrow(/unique/);
    expect(() =>
      parseClientRegistry({
        version: 1,
        clients: [
          { clientId: "eval_only", tokenEnv: "T_E", scopes: ["schema:read"], evalOnly: true },
        ],
      }),
    ).toThrow(/non-evalOnly/);
  });
});

describe("run context minting (D-13)", () => {
  it("mints UUID runIds with one thousand unique values", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const ctx = mintRunContext(DEFAULT_APP_CLIENT_ID);
      expect(ctx.runId).toMatch(UUID_RE);
      seen.add(ctx.runId);
    }
    expect(seen.size).toBe(1000);
  });

  it("mints chat:userId:runId threads and keeps run and thread distinct", () => {
    const ctx = mintRunContext(DEFAULT_APP_CLIENT_ID);
    expect(ctx.threadId).toBe(`chat:${DEFAULT_APP_CLIENT_ID}:${ctx.runId}`);
    expect(ctx.threadId).not.toBe(ctx.runId);
    expect(isValidThreadId(ctx.threadId, DEFAULT_APP_CLIENT_ID)).toBe(true);
  });

  it("accepts a well-formed client threadId and rejects malformed ones", () => {
    const ok = mintRunContext("u1", "chat:u1:session-7");
    expect(ok.threadId).toBe("chat:u1:session-7");
    expect(ok.runId).toMatch(UUID_RE);
    expect(() => mintRunContext("u1", "chat:other:session-7")).toThrow(InvalidThreadError);
    expect(() => mintRunContext("u1", "nota-chat-id")).toThrow(InvalidThreadError);
    expect(() => mintRunContext("u1", `chat:u1:${"s".repeat(THREAD_ID_MAX_LENGTH)}`)).toThrow(
      InvalidThreadError,
    );
    expect(() => mintRunContext("u1", "")).toThrow(InvalidThreadError);
  });
});

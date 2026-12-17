import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type {
  RetrieveFn,
  RootGraphDeps,
  SynthesizeFn,
  VizFn,
} from "@shared/agent";
import type { ApprovalMode, AnomalyAlert, DbToolError } from "@shared/contracts";
import type { ThreadLockAcquirer } from "./ports.js";
import type { ClientRegistry } from "./principals.js";
import type { AppStateStore } from "./store/alertStore.js";
import type { SemanticDocumentStore } from "./store/semanticStore.js";

export type ApiShellError = DbToolError;

export interface AlertRunResult {
  date?: string;
  checkedAt?: string;
  totalSubscriptions?: number;
  evaluatedSubscriptions?: number;
  anomaliesDetected: number;
  alertsSent: number;
  alertsQueued: number;
  alertsSkippedDuplicate: number;
  alertsBlocked?: number;
  flushedDigestCount?: number;
  alerts?: AnomalyAlert[];
}

export interface ReindexResult {
  added: number;
  updated: number;
  skipped: number;
  deleted: number;
}

export interface BuildAppOptions {
  checkpointer: BaseCheckpointSaver;
  mcpUrl: string;
  tracesDir?: string;
  semanticDir?: string;
  registry?: ClientRegistry;
  env?: NodeJS.ProcessEnv;
  // Held for UC-10 write-after-send; ask and resume never call it directly.
  store?: AppStateStore;
  acquireThreadLock?: ThreadLockAcquirer;
  allowInMemoryLockForTests?: boolean;
  routes?: RootGraphDeps["routes"];
  router?: RootGraphDeps["router"];
  routerDeps?: RootGraphDeps["routerDeps"];
  textToSql?: RootGraphDeps["textToSql"];
  retrieve?: RetrieveFn;
  viz?: VizFn;
  synthesize?: SynthesizeFn;
  reindex?: (ctx: { token: string; mcpUrl: string }) => Promise<ReindexResult>;
  runAlerts?: (options: {
    targetDate?: string;
    flushDigest: boolean;
    subscriptionId?: string;
  }) => Promise<AlertRunResult>;
}

export interface StoredRun {
  threadId: string;
  userId: string;
  approvalMode: ApprovalMode;
  token: string;
  mcpUrl: string;
  tracesDir: string;
}

export interface AppContext {
  options: BuildAppOptions;
  tracesDir: string;
  env: NodeJS.ProcessEnv;
  registry: ClientRegistry;
  runs: Map<string, StoredRun>;
  vizAbortControllers: Map<string, AbortController>;
  acquireThreadLock: ThreadLockAcquirer;
  semanticStore: SemanticDocumentStore;
}

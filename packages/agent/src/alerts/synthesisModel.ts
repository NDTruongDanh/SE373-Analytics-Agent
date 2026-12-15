import { createChatModel } from "../models/factory.js";
import type { AgentSpanEmitter } from "../telemetry/spans.js";
import {
  estimateCostUsd,
  modelFromMessage,
  usageFromMessage,
} from "../telemetry/usage.js";
import type { ChatModelLike } from "./drillDown.js";

export function createTracedAlertSynthesisModel(
  emit?: AgentSpanEmitter,
  callbacks?: unknown[],
): ChatModelLike | undefined {
  if (!process.env.AGENT_MODEL_API_KEY) {
    return undefined;
  }
  const baseModel = createChatModel("synthesis");
  const baseRecord = baseModel as unknown as { model?: string; modelName?: string };
  const defaultModelId =
    baseRecord.model ?? baseRecord.modelName ?? process.env.AGENT_MODEL_ID_SYNTHESIS;

  const wrap = (target: ChatModelLike): ChatModelLike => ({
    invoke: async (messages, options) => {
      const startedAt = Date.now();
      const invokeOpts =
        callbacks && callbacks.length > 0
          ? { ...(options ?? {}), callbacks }
          : options;
      const response = await target.invoke(messages, invokeOpts);
      if (emit) {
        const usage = usageFromMessage(response);
        const modelId = modelFromMessage(response) ?? defaultModelId;
        const priced = estimateCostUsd(modelId, usage.inputTokens, usage.outputTokens);
        emit.emitLlmCall("drilldown_synthesis", {
          model: modelId,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          estimatedCostUsd: priced.estimatedCostUsd,
          pricingKnown: priced.pricingKnown,
          durationMs: Date.now() - startedAt,
        });
      }
      return response;
    },
    bindTools: (tools) => {
      if (typeof target.bindTools === "function") {
        return wrap(target.bindTools(tools) as unknown as ChatModelLike);
      }
      return wrap(target);
    },
  });

  return wrap(baseModel as unknown as ChatModelLike);
}

import {
  type AgentSession,
  createAgentSession,
  SessionManager,
  SettingsManager,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { chatGPTHint, planModel } from "./chatgpt.js";
import { hostedApi } from "./hosted-provider.js";
import type { initializePi } from "./pi-model.js";
import { pilotFile } from "./pilot-admission.js";
import { ActivityKind, observeRole, type RoleObservation } from "./role-activity.js";
import { resources } from "./role-resources.js";
import { subscriptionRoute } from "./subscription-policy.js";
import { candidateTools } from "./tools.js";

export const MessageRole = { Assistant: "assistant" } as const;

/** Explicit role names used in receipts and system prompts. */
export const Role = {
  Architect: "architect",
  Planner: "planner",
  Implementer: "implementer",
  Reviewer: "reviewer",
  Feature: "feature-assessor",
  Repair: "repair",
  SubscriptionProbe: "subscription-probe",
} as const;
/** Identifies the Pi session role recorded in a delivery receipt. */
export type Role = (typeof Role)[keyof typeof Role];

export { initializePi, resolvePiModel } from "./pi-model.js";

/** Restricts native reads to approved files and offers find only during read-only discovery. */
export async function openRole(
  pi: Awaited<ReturnType<typeof initializePi>>,
  root: string,
  role: Role,
  scope: readonly string[],
  protectedPaths: readonly string[],
  grantWrite?: () => Promise<void>,
  pilot = false,
  observation?: RoleObservation,
  observeWrite?: (path: string) => Promise<void>,
  discoveryFiles?: readonly string[],
  readScope?: readonly string[],
) {
  const { tools, preflight } = candidateTools(
    root,
    scope,
    protectedPaths,
    grantWrite,
    pilot ? [pilotFile] : (discoveryFiles ?? readScope),
    observeWrite,
    !pilot && Boolean(discoveryFiles),
  );
  return openTrustedRole(pi, root, role, tools, preflight, pilot, observation);
}

/** Opens the same isolated SDK session with no candidate tools and a fixed subscription effort. */
export async function openProbeRole(pi: Awaited<ReturnType<typeof initializePi>>, root: string) {
  return openTrustedRole(pi, root, Role.SubscriptionProbe, [], () => {
    throw new Error("Subscription qualification has no tools");
  });
}

/** Uses one resource and session configuration for the scoped delivery and no-tool roles. */
async function openTrustedRole(
  pi: Awaited<ReturnType<typeof initializePi>>,
  root: string,
  role: Role,
  tools: ReturnType<typeof candidateTools>["tools"],
  preflight: ReturnType<typeof candidateTools>["preflight"],
  pilot = false,
  observation?: RoleObservation,
) {
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: pi.profile,
    modelRuntime: pi.modelRuntime,
    model: pi.model,
    thinkingLevel: role === Role.SubscriptionProbe || pilot ? subscriptionRoute.effort : "off",
    sessionManager: SessionManager.inMemory(root),
    settingsManager: SettingsManager.inMemory({
      cacheWarming: "off",
      transport: "sse",
      compaction: { enabled: false },
      retry: { enabled: false },
    }),
    resourceLoader: resources(
      role,
      preflight,
      pilot,
      observation
        ? (callId, path) => {
            observation.approvedPaths.set(callId, path);
          }
        : undefined,
      pi.model.api === hostedApi,
    ),
    tools: tools.map((tool) => tool.name),
    customTools: tools,
  });
  if (
    session.messages.length > 0 ||
    session.getActiveToolNames().sort().join() !==
      tools
        .map((tool) => tool.name)
        .sort()
        .join()
  ) {
    session.dispose();
    throw new Error("Pi initialized with unexpected context or tools");
  }
  return session;
}

/** Runs the actual Pi tool loop and observes completed tool events and the final assistant message. */
export async function dispatch(
  session: AgentSession,
  role: Role,
  prompt: string,
  observation?: RoleObservation,
) {
  const paths = new Map<string, string>();
  const toolEvents: { name: string; callId: string; path?: string; error: boolean }[] = [];
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      observeRole(observation, { kind: ActivityKind.ToolStart, role, tool: event.toolName });
      const args: unknown = event.args;
      if (args && typeof args === "object" && "path" in args && typeof args.path === "string") {
        paths.set(event.toolCallId, args.path);
      }
    }
    if (event.type === "tool_execution_end") {
      const path = paths.get(event.toolCallId);
      toolEvents.push({
        name: event.toolName,
        callId: event.toolCallId,
        ...(path === undefined ? {} : { path }),
        error: event.isError,
      });
      const approved = event.isError ? undefined : observation?.approvedPaths.get(event.toolCallId);
      observation?.approvedPaths.delete(event.toolCallId);
      observeRole(observation, {
        kind: ActivityKind.ToolEnd,
        role,
        tool: event.toolName,
        error: event.isError,
        ...(approved === undefined ? {} : { path: approved }),
      });
    }
  });
  const initialMessages = session.messages.length;
  try {
    observeRole(observation, {
      kind: ActivityKind.Role,
      role,
      provider: session.model?.provider ?? "",
      model: session.model?.id ?? "",
      effort: session.thinkingLevel,
    });
    await session.prompt(prompt);
    const last = session.messages.at(-1);
    if (last?.role !== MessageRole.Assistant) {
      throw new Error(`Pi ${role} ended without an assistant message`);
    }
    if (last.stopReason !== "stop") {
      if (session.model?.api === hostedApi) {
        if (planModel(session.model.provider, session.model.id)) {
          throw new Error(chatGPTHint);
        }
        throw new Error("Hosted Pi request failed. Check the selected model and API key.");
      }
      throw new Error(
        `Pi ${role} stopped with ${last.stopReason}: ${last.errorMessage ?? "no provider detail"}`,
      );
    }
    return {
      role,
      sdk: VERSION,
      binary: process.execPath,
      node: process.version,
      profile: {
        cacheWarming: session.settingsManager.getCacheWarmingMode(),
        transport: session.settingsManager.getTransport(),
        compaction: session.settingsManager.getCompactionEnabled(),
        retry: session.settingsManager.getRetryEnabled(),
        extensions: session.resourceLoader
          .getExtensions()
          .extensions.map((extension) => extension.path),
        skills: session.resourceLoader.getSkills().skills.length,
        prompts: session.resourceLoader.getPrompts().prompts.length,
        agentsFiles: session.resourceLoader.getAgentsFiles().agentsFiles.length,
      },
      sessionId: session.sessionId,
      provider: session.model?.provider,
      model: session.model?.id,
      thinking: session.thinkingLevel,
      prompt,
      initialMessages,
      tools: session.getActiveToolNames(),
      toolEvents,
      response: session.getLastAssistantText(),
    };
  } finally {
    unsubscribe();
    observeRole(observation, { kind: ActivityKind.RoleEnd, role });
  }
}

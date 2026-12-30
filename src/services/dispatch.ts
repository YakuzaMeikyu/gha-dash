import type { Octokit } from "@octokit/rest";
import { parse as parseYaml } from "yaml";
import type { DispatchInput, WorkflowDispatchInfo } from "../types.js";
import { Cache } from "./cache.js";

const dispatchCache = new Cache<WorkflowDispatchInfo | null>(300);

export async function getDispatchInfo(
  octokit: Octokit,
  owner: string,
  repo: string,
  workflowId: number,
  workflowPath: string,
): Promise<WorkflowDispatchInfo | null> {
  const cacheKey = `${owner}/${repo}/${workflowId}`;
  const cached = dispatchCache.get(cacheKey);
  if (cached && !dispatchCache.isStale(cacheKey)) {
    return cached.data;
  }

  const content = await fetchWorkflowYaml(octokit, owner, repo, workflowPath);
  const info = parseWorkflowDispatch(content, workflowId, workflowPath);
  dispatchCache.set(cacheKey, info);
  return info;
}

async function fetchWorkflowYaml(
  octokit: Octokit,
  owner: string,
  repo: string,
  path: string,
): Promise<string> {
  const { data } = await octokit.repos.getContent({ owner, repo, path });

  if (!("content" in data) || !data.content) {
    throw new Error(`No content found at ${path}`);
  }

  return Buffer.from(data.content, "base64").toString();
}

export function parseWorkflowDispatch(
  yamlContent: string,
  workflowId: number,
  workflowName: string,
): WorkflowDispatchInfo | null {
  let doc: Record<string, unknown>;
  try {
    doc = parseYaml(yamlContent);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object") return null;

  const on = doc.on ?? doc.true;

  if (!on) return null;

  if (typeof on === "string") {
    if (on === "workflow_dispatch") {
      return { workflowId, workflowName, inputs: [] };
    }
    return null;
  }

  if (Array.isArray(on)) {
    if (on.includes("workflow_dispatch")) {
      return { workflowId, workflowName, inputs: [] };
    }
    return null;
  }

  if (typeof on === "object" && on !== null) {
    const onObj = on as Record<string, unknown>;
    const wd = onObj.workflow_dispatch;
    if (wd === undefined) return null;

    if (
      !wd ||
      typeof wd !== "object" ||
      !(wd as Record<string, unknown>).inputs
    ) {
      return { workflowId, workflowName, inputs: [] };
    }

    const inputs = parseInputs(
      (wd as Record<string, unknown>).inputs as Record<string, unknown>,
    );
    return { workflowId, workflowName, inputs };
  }

  return null;
}

function parseInputs(rawInputs: Record<string, unknown>): DispatchInput[] {
  return Object.entries(rawInputs).map(([name, def]) => {
    const d = (def ?? {}) as Record<string, unknown>;
    return {
      name,
      type: normalizeType(d.type as string | undefined),
      description: String(d.description ?? ""),
      required: Boolean(d.required),
      default: String(d.default ?? ""),
      options: Array.isArray(d.options) ? d.options.map(String) : [],
    };
  });
}

function normalizeType(t: string | undefined): DispatchInput["type"] {
  if (t === "choice" || t === "boolean" || t === "environment") return t;
  return "string";
}

export async function dispatchWorkflow(
  octokit: Octokit,
  owner: string,
  repo: string,
  workflowId: number,
  ref: string,
  inputs: Record<string, string>,
): Promise<void> {
  await octokit.actions.createWorkflowDispatch({
    owner,
    repo,
    workflow_id: workflowId,
    ref,
    inputs,
  });
}

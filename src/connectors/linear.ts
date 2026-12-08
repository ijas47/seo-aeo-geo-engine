import { env, loadDotEnv } from "../lib/env.js";

const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

export type LinearLane = "seo-write" | "seo-improve" | "seo-backlink" | "seo-review";

export interface LinearIssueInput {
  title: string;
  description: string;
  branch?: string;
  lane?: LinearLane;
}

export interface LinearIssueResult {
  created: boolean;
  skipped: boolean;
  reason?: string;
  id?: string;
  identifier?: string;
  url?: string;
  state?: string;
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  url: string;
  state: { id: string; name: string; type: string };
  lane: LinearLane;
}

export async function createLinearReviewIssue(
  input: LinearIssueInput,
): Promise<LinearIssueResult> {
  return createLinearIssue({
    ...input,
    lane: input.lane ?? "seo-review",
  });
}

export async function createLinearIssue(input: LinearIssueInput): Promise<LinearIssueResult> {
  await loadDotEnv();
  const ctx = await linearContext();
  if (!ctx) {
    return {
      created: false,
      skipped: true,
      reason: "LINEAR_API_KEY or LINEAR_TEAM_ID is not set; skipping the ticket.",
    };
  }

  const lane = input.lane ?? "seo-review";
  const title = input.title.startsWith("[") ? input.title : `[${lane}] ${input.title}`;
  const payload: Record<string, unknown> = {
    teamId: ctx.teamId,
    title,
    description: input.description,
  };
  if (ctx.projectId) {
    payload.projectId = ctx.projectId;
  }
  const todo = ctx.states.find((state) => state.type === "unstarted") ?? ctx.states[0];
  if (todo) {
    payload.stateId = todo.id;
  }

  try {
    const data = await linearGraphql<{
      issueCreate?: {
        success: boolean;
        issue?: { id: string; identifier: string; url: string; state: { name: string } };
      };
    }>(ctx.apiKey, `
      mutation IssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue { id identifier url state { name } }
        }
      }
    `, { input: payload });

    const issue = data.issueCreate?.issue;
    if (!data.issueCreate?.success || !issue) {
      return {
        created: false,
        skipped: false,
        reason: "Linear issueCreate returned success=false.",
      };
    }
    return {
      created: true,
      skipped: false,
      id: issue.id,
      identifier: issue.identifier,
      url: issue.url,
      state: issue.state.name,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      created: false,
      skipped: false,
      reason: `Linear API error: ${message}`,
    };
  }
}

export async function listLinearIssues(lane?: LinearLane, openOnly = true): Promise<LinearIssue[]> {
  const ctx = await linearContext();
  if (!ctx) {
    return [];
  }
  const data = await linearGraphql<{
    issues: { nodes: Array<LinearIssue & { description?: string | null }> };
  }>(ctx.apiKey, `
    query TeamIssues($teamId: ID!) {
      issues(
        filter: { team: { id: { eq: $teamId } } }
        first: 50
        orderBy: updatedAt
      ) {
        nodes {
          id identifier title description url
          state { id name type }
        }
      }
    }
  `, { teamId: ctx.teamId });

  return data.issues.nodes
    .map((issue) => ({
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      description: issue.description ?? "",
      url: issue.url,
      state: issue.state,
      lane: laneFromTitle(issue.title),
    }))
    .filter((issue) => (lane === undefined || issue.lane === lane) && (!openOnly || issue.state.type !== "completed"));
}

export async function nextLinearIssue(lane: LinearLane = "seo-write"): Promise<LinearIssue | undefined> {
  const open = await listLinearIssues(lane, true);
  const unstarted = open.find((issue) => issue.state.type === "unstarted");
  return unstarted ?? open[0];
}

export async function startLinearIssue(id: string): Promise<LinearIssueResult> {
  const ctx = await linearContext();
  if (!ctx) {
    return { created: false, skipped: true, reason: "Linear is not configured." };
  }
  const started = ctx.states.find((state) => state.type === "started");
  if (!started) {
    return { created: false, skipped: false, reason: "No Linear 'started' workflow state." };
  }
  return updateIssueState(ctx.apiKey, id, started.id);
}

export async function completeLinearIssue(id: string): Promise<LinearIssueResult> {
  const ctx = await linearContext();
  if (!ctx) {
    return { created: false, skipped: true, reason: "Linear is not configured." };
  }
  const done = ctx.states.find((state) => state.type === "completed");
  if (!done) {
    return { created: false, skipped: false, reason: "No Linear 'completed' workflow state." };
  }
  return updateIssueState(ctx.apiKey, id, done.id);
}

async function updateIssueState(
  apiKey: string,
  id: string,
  stateId: string,
): Promise<LinearIssueResult> {
  const data = await linearGraphql<{
    issueUpdate?: {
      success: boolean;
      issue?: { id: string; identifier: string; url: string; state: { name: string } };
    };
  }>(apiKey, `
    mutation IssueUpdate($id: String!, $stateId: String!) {
      issueUpdate(id: $id, input: { stateId: $stateId }) {
        success
        issue { id identifier url state { name } }
      }
    }
  `, { id, stateId });
  const issue = data.issueUpdate?.issue;
  if (!data.issueUpdate?.success || !issue) {
    return { created: false, skipped: false, reason: "Linear issueUpdate returned success=false." };
  }
  return {
    created: true,
    skipped: false,
    id: issue.id,
    identifier: issue.identifier,
    url: issue.url,
    state: issue.state.name,
  };
}

interface LinearContext {
  apiKey: string;
  teamId: string;
  projectId?: string;
  states: Array<{ id: string; name: string; type: string }>;
}

async function linearContext(): Promise<LinearContext | undefined> {
  await loadDotEnv();
  const apiKey = env("LINEAR_API_KEY");
  const teamRef = env("LINEAR_TEAM_ID");
  if (!apiKey || !teamRef) {
    return undefined;
  }
  const teamId = isUuid(teamRef) ? teamRef : await resolveTeamId(apiKey, teamRef);
  const data = await linearGraphql<{
    team: { states: { nodes: Array<{ id: string; name: string; type: string }> } };
  }>(apiKey, `
    query TeamStates($id: String!) {
      team(id: $id) {
        states { nodes { id name type } }
      }
    }
  `, { id: teamId });
  const projectId = env("LINEAR_PROJECT_ID");
  return {
    apiKey,
    teamId,
    states: data.team.states.nodes,
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

function laneFromTitle(title: string): LinearLane {
  const match = title.match(/\[(seo-write|seo-improve|seo-backlink|seo-review)\]/i);
  const lane = match?.[1]?.toLowerCase();
  if (lane === "seo-write" || lane === "seo-improve" || lane === "seo-backlink" || lane === "seo-review") {
    return lane;
  }
  return "seo-review";
}

async function resolveTeamId(apiKey: string, key: string): Promise<string> {
  const data = await linearGraphql<{
    teams: { nodes: Array<{ id: string; key: string }> };
  }>(apiKey, `
    query Teams($key: String!) {
      teams(filter: { key: { eq: $key } }) {
        nodes { id key }
      }
    }
  `, { key: key.toUpperCase() });
  const team = data.teams.nodes[0];
  if (!team) {
    throw new Error(`No Linear team found for key "${key}". Set LINEAR_TEAM_ID to the team UUID.`);
  }
  return team.id;
}

async function linearGraphql<T>(
  apiKey: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(LINEAR_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: apiKey.startsWith("lin_") ? apiKey : `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as {
    data?: T;
    errors?: Array<{ message: string }>;
  };
  if (body.errors && body.errors.length > 0) {
    throw new Error(body.errors.map((item) => item.message).join("; "));
  }
  if (body.data === undefined) {
    throw new Error("Linear response had no data.");
  }
  return body.data;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

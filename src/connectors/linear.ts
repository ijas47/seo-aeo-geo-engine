import { env, loadDotEnv } from "../lib/env.js";

const LINEAR_ENDPOINT = "https://api.linear.app/graphql";

export interface LinearIssueInput {
  title: string;
  description: string;
  branch?: string;
}

export interface LinearIssueResult {
  created: boolean;
  skipped: boolean;
  reason?: string;
  id?: string;
  identifier?: string;
  url?: string;
}

export async function createLinearReviewIssue(
  input: LinearIssueInput,
): Promise<LinearIssueResult> {
  await loadDotEnv();
  const apiKey = env("LINEAR_API_KEY");
  const teamRef = env("LINEAR_TEAM_ID");
  if (!apiKey || !teamRef) {
    return {
      created: false,
      skipped: true,
      reason: "LINEAR_API_KEY or LINEAR_TEAM_ID is not set; skipping the review ticket.",
    };
  }

  try {
    const teamId = isUuid(teamRef) ? teamRef : await resolveTeamId(apiKey, teamRef);
    const projectId = env("LINEAR_PROJECT_ID");
    const payload: Record<string, unknown> = {
      teamId,
      title: input.title,
      description: input.description,
    };
    if (projectId) {
      payload.projectId = projectId;
    }

    const data = await linearGraphql<{
      issueCreate?: {
        success: boolean;
        issue?: { id: string; identifier: string; url: string };
      };
    }>(apiKey, `
      mutation IssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue { id identifier url }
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

// Files the server release's checklist as a Linear issue: one issue per
// release run that moved traffic, so a release nobody walked shows as an open Urgent
// issue (postmortem HOO-3097, action 11). Run by the `ticket` job of
// `.github/workflows/server-release.yml` after traffic moved.
//
//   node scripts/lib/release/linear-ticket.mjs
//
// LINEAR_API_KEY       a Linear API key, sent as `Authorization`
// RELEASE_VERSION      the version that now holds all traffic
// RELEASE_ACTOR        the GitHub login that ran the release
// LINEAR_ASSIGNEES     optional secret: JSON object from GitHub login to Linear
//                      email; a login it does not name leaves the issue
//                      unassigned
// GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_STEP_SUMMARY
//                      set by GitHub Actions
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LINEAR_API = "https://api.linear.app/graphql";
const REQUEST_TIMEOUT_MS = 30_000;
/** The Linear team and project of Solana Playground */
const TEAM_KEY = "HOO";
const PROJECT_ID = "b85e8e2a-5ca4-449a-acda-70d1ccef68eb";
/** The area of a server release: the build and deploy path ("Labels" in Linear) */
const LABEL_NAMES = ["spg-deploy"];
/** Urgent: an open one past a day is escalated (postmortem action 3) */
const PRIORITY_URGENT = 1;
const CHECKLIST_DOC =
  "https://github.com/solana-foundation/solana-playground/blob/master/docs/testing.md#12-server-release-smoke";

/**
 * The issue's title and description for `release`.
 *
 * @param {{ version: string, actor: string, runUrl?: string }} release
 */
export const issueFor = (release) => {
  const run = release.runUrl ? ` ([run](${release.runUrl}))` : "";
  return {
    title: `Server release smoke: ${release.version}`,
    description: [
      `\`${release.version}\` went live, released by @${release.actor}${run}. Walk the checklist on production and close this issue; a failure in SR-2 to SR-4 is an incident: post it to the critical-alerts channel and roll back with an empty **Server: release** input.`,
      "",
      `Each step, and what it expects: [docs/testing.md, "12. Server release smoke"](${CHECKLIST_DOC}). Tick it here once it passes.`,
      "",
      // The ids only: the doc owns what each step checks
      ...["SR-1", "SR-2", "SR-3", "SR-4"].map((id) => `- [ ] ${id}`),
    ].join("\n"),
  };
};

/**
 * The Linear email `actor` maps to in `assignees`, a JSON object; `undefined`
 * when the map is unset, does not parse, or does not name the actor.
 *
 * @param {string | undefined} assignees
 */
export const assigneeEmailFor = (assignees) => (actor) => {
  if (!assignees?.trim()) return undefined;
  try {
    const map = JSON.parse(assignees);
    const email = map?.[actor];
    return typeof email === "string" ? email : undefined;
  } catch (e) {
    console.warn(`LINEAR_ASSIGNEES is not JSON (${e.name}); filing unassigned`);
    return undefined;
  }
};

/**
 * A GraphQL request to Linear with `apiKey`.
 *
 * @param {typeof fetch} fetchImpl
 */
export const linearWith =
  (fetchImpl) => (apiKey) => async (query, variables) => {
    const response = await fetchImpl(LINEAR_API, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: apiKey },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch (e) {
      throw new Error(
        `Linear answered ${response.status} with no JSON: ${text.slice(
          0,
          200
        )}`,
        { cause: e }
      );
    }
    // Linear answers a refused query 200 with `errors` and `data: null`
    if (!response.ok || body.errors?.length || !body.data) {
      const reason = body.errors?.map((e) => e.message).join("; ");
      throw new Error(
        `Linear answered ${response.status}: ${reason || "no data"}`
      );
    }
    return body.data;
  };

const TEAM_QUERY = `query Team($key: String!, $labels: [String!]) {
  teams(filter: { key: { eq: $key } }) {
    nodes { id labels(filter: { name: { in: $labels } }) { nodes { id name } } }
  }
}`;

const USER_QUERY = `query User($email: String!) {
  users(filter: { email: { eq: $email } }) { nodes { id } }
}`;

const CREATE_MUTATION = `mutation Create($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { identifier url } }
}`;

/**
 * Files the release's issue.
 *
 * @param {(query: string, variables: object) => Promise<any>} linear
 * @returns {(release: { version: string, actor: string, runUrl?: string, assigneeEmail?: string }) => Promise<{ identifier: string, url: string } | undefined>}
 *   `undefined` when Linear filed the issue but returned no link to it
 */
export const fileIssueWith = (linear) => async (release) => {
  const teams = await linear(TEAM_QUERY, {
    key: TEAM_KEY,
    labels: LABEL_NAMES,
  });
  const team = teams.teams.nodes[0];
  if (!team) throw new Error(`Linear has no team ${TEAM_KEY}`);
  // The project-tracking spec requires the area label; a renamed label still
  // files the checklist, but says so on the run
  const found = new Set(team.labels.nodes.map((l) => l.name));
  const missing = LABEL_NAMES.filter((label) => !found.has(label));
  if (missing.length > 0) {
    console.log(
      `::warning::Team ${TEAM_KEY} has no label ${missing.join(
        ", "
      )}; the release issue is filed without it`
    );
  }

  let assigneeId;
  if (release.assigneeEmail) {
    const users = await linear(USER_QUERY, { email: release.assigneeEmail });
    assigneeId = users.users.nodes[0]?.id;
    if (!assigneeId) {
      console.warn(
        `No Linear user has the email LINEAR_ASSIGNEES maps ${release.actor} to; filing unassigned`
      );
    }
  }

  const { title, description } = issueFor(release);
  // No template: the team's issue templates are Feature and Bug, and a
  // release checklist is neither, so the project-tracking spec's template
  // requirement does not apply; the project is set as it requires
  const input = {
    teamId: team.id,
    projectId: PROJECT_ID,
    title,
    description,
    priority: PRIORITY_URGENT,
    labelIds: team.labels.nodes.map((l) => l.id),
  };
  if (assigneeId) input.assigneeId = assigneeId;
  const created = await linear(CREATE_MUTATION, { input });
  if (!created?.issueCreate?.success)
    throw new Error("Linear did not create the issue");
  // Filed, but Linear returned no issue to link: a failure here would invite
  // a rerun, and a rerun files a second Urgent issue
  return created.issueCreate.issue ?? undefined;
};

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch (e) {
    console.warn(
      `Not run as a script: ${e instanceof Error ? e.message : String(e)}`
    );
    return false;
  }
};

if (isMain()) {
  const env = process.env;
  const summary = (line) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY)
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  try {
    if (!env.LINEAR_API_KEY) throw new Error("LINEAR_API_KEY is not set");
    if (!env.RELEASE_VERSION) throw new Error("RELEASE_VERSION is not set");
    const actor = env.RELEASE_ACTOR?.trim() || "unknown";
    const runUrl =
      env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
        ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : undefined;
    const issue = await fileIssueWith(linearWith(fetch)(env.LINEAR_API_KEY))({
      version: env.RELEASE_VERSION,
      actor,
      runUrl,
      assigneeEmail: assigneeEmailFor(env.LINEAR_ASSIGNEES)(actor),
    });
    summary(
      issue
        ? `Release checklist: [${issue.identifier}](${issue.url})`
        : "Release checklist: filed, but Linear returned no link; find it in the project, do not rerun"
    );
  } catch (e) {
    console.error(`::error::The release checklist was not filed: ${e.message}`);
    process.exitCode = 1;
  }
}

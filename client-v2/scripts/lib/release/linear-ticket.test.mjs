import assert from "node:assert/strict";
import test, { describe } from "node:test";

import {
  assigneeEmailFor,
  fileIssueWith,
  issueFor,
  linearWith,
} from "./linear-ticket.mjs";

const RELEASE = {
  version: "20261217t101500",
  actor: "octo",
  runUrl: "https://github.com/o/r/actions/runs/1",
  assigneeEmail: undefined,
};

/** A fake Linear that answers each query by its operation name */
const linearFake = (answers) => {
  const calls = [];
  const linear = async (query, variables) => {
    const operation = query.match(/^(query|mutation) (\w+)/)[2];
    calls.push({ operation, variables });
    return answers[operation];
  };
  return { linear, calls };
};

const TEAM = {
  teams: {
    nodes: [
      {
        id: "team-1",
        labels: { nodes: [{ id: "label-1", name: "spg-deploy" }] },
      },
    ],
  },
};
const CREATED = {
  issueCreate: {
    success: true,
    issue: { identifier: "HOO-1", url: "https://linear/HOO-1" },
  },
};

describe("issueFor", () => {
  test("names the version and links the checklist, with a box per step id", () => {
    const issue = issueFor(RELEASE);
    assert.equal(issue.title, "Server release smoke: 20261217t101500");
    assert.match(
      issue.description,
      /released by @octo \(\[run\]\(https:\/\/github.com\/o\/r\/actions\/runs\/1\)\)/
    );
    assert.match(
      issue.description,
      /docs\/testing\.md#12-server-release-smoke/
    );
    for (const item of ["SR-1", "SR-2", "SR-3", "SR-4"]) {
      assert.match(issue.description, new RegExp(`^- \\[ \\] ${item}$`, "m"));
    }
  });
});

describe("assigneeEmailFor", () => {
  test("maps the actor through the JSON object", () => {
    assert.equal(
      assigneeEmailFor('{"octo":"octo@example.com"}')("octo"),
      "octo@example.com"
    );
  });

  test("leaves the issue unassigned for an unset, unknown or broken map", (t) => {
    t.mock.method(console, "warn", () => undefined);
    assert.equal(assigneeEmailFor(undefined)("octo"), undefined);
    assert.equal(
      assigneeEmailFor('{"other":"x@example.com"}')("octo"),
      undefined
    );
    assert.equal(assigneeEmailFor("{not json")("octo"), undefined);
  });
});

describe("fileIssueWith", () => {
  test("files an Urgent issue in the project with the area label", async () => {
    const { linear, calls } = linearFake({ Team: TEAM, Create: CREATED });
    const issue = await fileIssueWith(linear)(RELEASE);
    assert.deepEqual(issue, {
      identifier: "HOO-1",
      url: "https://linear/HOO-1",
    });
    const { input } = calls.find((c) => c.operation === "Create").variables;
    assert.equal(input.teamId, "team-1");
    assert.equal(input.projectId, "b85e8e2a-5ca4-449a-acda-70d1ccef68eb");
    assert.equal(input.priority, 1);
    assert.deepEqual(input.labelIds, ["label-1"]);
    assert.equal("assigneeId" in input, false);
    assert.deepEqual(calls.find((c) => c.operation === "Team").variables, {
      key: "HOO",
      labels: ["spg-deploy"],
    });
  });

  test("warns when the team lacks the area label", async (t) => {
    const log = t.mock.method(console, "log", () => undefined);
    const { linear, calls } = linearFake({
      Team: { teams: { nodes: [{ id: "team-1", labels: { nodes: [] } }] } },
      Create: CREATED,
    });
    await fileIssueWith(linear)(RELEASE);
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::warning::Team HOO has no label spg-deploy/
    );
    assert.deepEqual(
      calls.find((c) => c.operation === "Create").variables.input.labelIds,
      []
    );
  });

  test("fails when Linear has no such team", async () => {
    const { linear } = linearFake({ Team: { teams: { nodes: [] } } });
    await assert.rejects(fileIssueWith(linear)(RELEASE), /no team HOO/);
  });

  test("files unassigned when no Linear user has the email", async (t) => {
    t.mock.method(console, "warn", () => undefined);
    const { linear, calls } = linearFake({
      Team: TEAM,
      User: { users: { nodes: [] } },
      Create: CREATED,
    });
    await fileIssueWith(linear)({
      version: RELEASE.version,
      actor: RELEASE.actor,
      runUrl: RELEASE.runUrl,
      assigneeEmail: "nobody@example.com",
    });
    assert.equal(
      "assigneeId" in
        calls.find((c) => c.operation === "Create").variables.input,
      false
    );
  });

  test("assigns the Linear user with the mapped email", async () => {
    const { linear, calls } = linearFake({
      Team: TEAM,
      User: { users: { nodes: [{ id: "user-1" }] } },
      Create: CREATED,
    });
    await fileIssueWith(linear)({
      version: RELEASE.version,
      actor: RELEASE.actor,
      runUrl: RELEASE.runUrl,
      assigneeEmail: "octo@example.com",
    });
    assert.equal(
      calls.find((c) => c.operation === "Create").variables.input.assigneeId,
      "user-1"
    );
  });

  test("fails when Linear does not create the issue", async () => {
    const { linear } = linearFake({
      Team: TEAM,
      Create: { issueCreate: { success: false, issue: null } },
    });
    await assert.rejects(fileIssueWith(linear)(RELEASE), /did not create/);
  });

  test("returns no link for an issue Linear filed but did not return", async () => {
    const { linear } = linearFake({
      Team: TEAM,
      Create: { issueCreate: { success: true, issue: null } },
    });
    assert.equal(await fileIssueWith(linear)(RELEASE), undefined);
  });
});

describe("linearWith", () => {
  test("sends the key as Authorization and throws Linear's errors", async (t) => {
    const fetchImpl = t.mock.fn(
      async () =>
        new Response(
          JSON.stringify({ errors: [{ message: "Authentication required" }] }),
          {
            status: 400,
          }
        )
    );
    await assert.rejects(
      linearWith(fetchImpl)("made-up-key")("query Team { x }", {}),
      /400: Authentication required/
    );
    assert.equal(
      fetchImpl.mock.calls[0].arguments[1].headers.authorization,
      "made-up-key"
    );
  });

  test("returns the data of a good answer", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ data: { ok: 1 } }), { status: 200 });
    assert.deepEqual(
      await linearWith(fetchImpl)("made-up-key")("query Team { x }", {}),
      { ok: 1 }
    );
  });

  test("throws the errors Linear answers with a 200", async () => {
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          data: null,
          errors: [{ message: "Entity not found" }],
        }),
        { status: 200 }
      );
    await assert.rejects(
      linearWith(fetchImpl)("made-up-key")("query Team { x }", {}),
      /200: Entity not found/
    );
  });

  test("throws a 200 that carries no data", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ data: null }), { status: 200 });
    await assert.rejects(
      linearWith(fetchImpl)("made-up-key")("query Team { x }", {}),
      /200: no data/
    );
  });

  test("keeps the status of an answer that is not JSON", async () => {
    const fetchImpl = async () => new Response("<html>", { status: 502 });
    await assert.rejects(
      linearWith(fetchImpl)("made-up-key")("query Team { x }", {}),
      /Linear answered 502 with no JSON/
    );
  });
});

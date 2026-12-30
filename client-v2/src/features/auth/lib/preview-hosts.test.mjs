import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  invalidPreviewHosts,
  isPreviewHostsValid,
  matchPreviewURLWith,
} from "./preview-hosts.mjs";

const TEAM = "solana-playground-*-my-team.vercel.app";

describe("matchPreviewURLWith", () => {
  for (const [label, hosts, url] of [
    [
      "a deployment URL of the project",
      TEAM,
      "https://solana-playground-pkjmoi7zg-my-team.vercel.app/a?b=c",
    ],
    [
      "a hostname listed in full",
      `${TEAM}, solana-playground-git-new-face-my-team.vercel.app`,
      "https://solana-playground-git-new-face-my-team.vercel.app",
    ],
    [
      "any hostname directly under an owned domain",
      "*.preview.example.com",
      "https://solana-playground-git-x.preview.example.com",
    ],
  ]) {
    test(`accepts ${label}`, () => {
      assert.equal(matchPreviewURLWith(hosts)(url), true);
    });
  }

  for (const [label, hosts, url] of [
    ["everything with nothing listed", "", "https://a.example"],
    [
      "another project of the team",
      TEAM,
      "https://other-pkjmoi7zg-my-team.vercel.app",
    ],
    [
      "a team whose slug ends in ours",
      TEAM,
      "https://solana-playground-pkjmoi7zg-evil-my-team.vercel.app",
    ],
    // What a team named `evil-my-team` gets for a branch of its own
    // `solana-playground`: why a branch alias is only ever listed in full
    [
      "a branch alias a pattern would have to guess",
      TEAM,
      "https://solana-playground-git-main-evil-my-team.vercel.app",
    ],
    [
      "our hostname as a prefix",
      TEAM,
      "https://solana-playground-pkjmoi7zg-my-team.vercel.app.evil.example",
    ],
    [
      "our hostname as credentials",
      TEAM,
      "https://solana-playground-pkjmoi7zg-my-team.vercel.app@evil.example",
    ],
    [
      "plain http",
      TEAM,
      // eslint-disable-next-line @microsoft/sdl/no-insecure-url -- the URL under test
      "http://solana-playground-pkjmoi7zg-my-team.vercel.app",
    ],
    [
      "another port",
      TEAM,
      "https://solana-playground-pkjmoi7zg-my-team.vercel.app:8443",
    ],
    [
      "a dot that is not one",
      "solana-playground.example.com",
      "https://solana-playgroundxexample.com",
    ],
    [
      "two labels under an owned domain",
      "*.preview.example.com",
      "https://a.b.preview.example.com",
    ],
    ["what is not a URL", TEAM, "/relative"],
  ]) {
    test(`refuses ${label}`, () => {
      assert.equal(matchPreviewURLWith(hosts)(url), false);
    });
  }
});

describe("invalidPreviewHosts", () => {
  test("finds nothing wrong with each accepted form", () => {
    assert.deepEqual(
      invalidPreviewHosts(`${TEAM},a.vercel.app, *.preview.example.com`),
      []
    );
  });

  for (const entry of [
    "*.vercel.app",
    "*-my-team.vercel.app",
    "solana-playground-*.vercel.app",
    "solana-playground-git-*-my-team.vercel.app",
    "*",
    "*.com",
    "https://a.vercel.app",
    "a.vercel.app/path",
    "a-*-b-*-c.vercel.app",
    "a-*-b.example.com",
  ]) {
    test(`reports ${entry}, which then matches nothing`, () => {
      assert.deepEqual(invalidPreviewHosts(entry), [entry]);
      assert.equal(matchPreviewURLWith(entry)("https://a.vercel.app"), false);
    });
  }
});

describe("isPreviewHostsValid", () => {
  for (const [hosts, expected] of [
    [TEAM, true],
    [`${TEAM},*.vercel.app`, false],
    [undefined, false],
    [" , ", false],
  ]) {
    test(`is ${expected} for ${JSON.stringify(hosts)}`, () => {
      assert.equal(isPreviewHostsValid(hosts), expected);
    });
  }
});

# Tasks

- [x] 1. Release a merged server change from `cicd.yml` through `server-release.yml`, with `resolve-deploy.sh`, `server-changed.sh`,
  `check-health.mjs` and `api-keys.sh require`; the docs; verify with
  `node --test client-v2/scripts/lib/release/*.test.mjs` (HOO-3232)
- [ ] 2. Let the deploy account read the API keys' secret, with the commands under "The server's API keys" in
  `docs/server-release.md`; verify that a **Server: deploy** run's summary says the version has API keys (HOO-3232)
- [ ] 3. After the first merge that changes `server/`: check that its run released the version and tagged the commit, then roll back with an
  empty input and release it again. Depends on 1 and 2 (HOO-3232)

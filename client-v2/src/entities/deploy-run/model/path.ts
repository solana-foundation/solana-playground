const DEPLOY_PATHS = ["kora", "own_sol"] as const;

/** Who pays for a deploy: the Kora paymaster, or the user's own SOL */
export type DeployPath = typeof DEPLOY_PATHS[number];

export const isDeployPath = (value: unknown): value is DeployPath =>
  DEPLOY_PATHS.some((path) => path === value);

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("entities/deploy-run/model/path", () => {
    it("takes the two paths and nothing else", () => {
      expect(["kora", "own_sol"].every(isDeployPath)).toBe(true);
      expect(["own-sol", "", undefined, 1].some(isDeployPath)).toBe(false);
    });
  });
}

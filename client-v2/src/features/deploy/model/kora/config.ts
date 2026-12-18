import { koraEnv } from "@/shared/config/client-env";

/** The deployer a build without `REACT_APP_KORA_URL` talks to */
export const DEFAULT_KORA_URL = "https://deployer.devnet.solana.com";

/**
 * What the build says about Kora deploys: `isEnabled` only when
 * `REACT_APP_KORA_DEPLOY` is exactly `"true"`, and the deployer's `url`. Read
 * when called, because tests stub the variables per case.
 */
export const getKoraConfig = () => {
  const env = koraEnv();
  return {
    isEnabled: env.DEPLOY === "true",
    url: env.URL || DEFAULT_KORA_URL,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, afterEach, vi } = import.meta.vitest;

  describe("features/deploy/model/kora/config", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("reads an unset flag as off", () => {
      vi.stubEnv("REACT_APP_KORA_DEPLOY", undefined);
      expect(getKoraConfig().isEnabled).toBe(false);
    });

    it.each(["", "TRUE", "1", "false", "yes"])(
      "reads %j as off, since only an exact true turns it on",
      (value) => {
        vi.stubEnv("REACT_APP_KORA_DEPLOY", value);
        expect(getKoraConfig().isEnabled).toBe(false);
      }
    );

    it("reads true as on", () => {
      vi.stubEnv("REACT_APP_KORA_DEPLOY", "true");
      expect(getKoraConfig().isEnabled).toBe(true);
    });

    it("defaults the deployer's address", () => {
      vi.stubEnv("REACT_APP_KORA_URL", undefined);
      expect(getKoraConfig().url).toBe("https://deployer.devnet.solana.com");
    });

    it("defaults the deployer's address when the variable is empty", () => {
      vi.stubEnv("REACT_APP_KORA_URL", "");
      expect(getKoraConfig().url).toBe(DEFAULT_KORA_URL);
    });

    it("takes the deployer's address from the build", () => {
      vi.stubEnv("REACT_APP_KORA_URL", "https://deployer.example.test");
      expect(getKoraConfig().url).toBe("https://deployer.example.test");
    });
  });
}

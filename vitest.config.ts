import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL("./migrations", import.meta.url)));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          // Test-only values. Tests never reach Discord or Anthropic.
          bindings: {
            TEST_MIGRATIONS: migrations,
            DISCORD_TOKEN: "test-discord-token",
            DISCORD_PUBLIC_KEY: "",
            ANTHROPIC_API_KEY: "test-anthropic-key",
            GUILD_ID: "100000000000000001",
            TEAM_ROLE_ID: "200000000000000002",
            DISCORD_APPLICATION_ID: "300000000000000003",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/setup.ts"],
    },
  };
});

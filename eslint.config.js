import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(globalIgnores(["backend/"]), js.configs.recommended, {
  files: ["**/*.ts"],
  extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
  languageOptions: { parserOptions: { projectService: true } },
  rules: {
    // k6's types describe scenario options as classes, but k6 expects plain objects.
    "@typescript-eslint/no-unsafe-class-instance-assignment": "off",
    // node:test reports a failed test itself, so its returned promises needn't be awaited.
    "@typescript-eslint/no-floating-promises": [
      "error",
      {
        allowForKnownSafeCalls: [
          { from: "package", package: "node:test", name: ["describe", "it"] },
        ],
      },
    ],
  },
});

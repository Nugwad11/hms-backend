import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "coverage/**", "storage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": ["error", { prefer: "type-imports" }],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/explicit-module-boundary-types": "off",
      // `ignoreRestSiblings` is what makes the omit-a-key idiom
      // (`const { etag, ...rest } = meta`) legal: the discarded binding exists to be
      // dropped, and a rule that flags it would push the code towards `delete` or a
      // hand-copied object, both of which are worse.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      eqeqeq: ["error", "smart"],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    // Plain JS (this config, any future build script, the PM2 ecosystem file) is
    // outside the tsconfig project, so the type-aware rules have nothing to
    // resolve against. Everything here runs under Node, so give them the Node
    // globals (`module`, `require`, `process`, `__dirname`, builtins) — a bare
    // `module.exports` is not an "undefined variable" violation.
    files: ["**/*.js", "**/*.cjs", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    // `.cjs` is CommonJS; the flat-config default sourceType is `module`, which
    // is correct for `eslint.config.js` and any ESM build script but wrong for
    // the PM2 ecosystem file.
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
  {
    files: ["**/*.test.ts", "prisma/seed.ts", "scripts/**/*.ts"],
    rules: { "no-console": "off", "@typescript-eslint/no-unsafe-assignment": "off" },
  },
  {
    // §4.3 the public interface rule — modules may only import sibling modules
    // through their *.module.ts barrel, never another module's service/repository.
    files: ["src/modules/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/modules/*/service.js", "**/modules/*/repository.js", "**/modules/*/schemas.js"],
              message:
                "Module cross-imports must go through the module barrel (*.module.ts). See guide §4.3.",
            },
          ],
        },
      ],
    },
  },
);
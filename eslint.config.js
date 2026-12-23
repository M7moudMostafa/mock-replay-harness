import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

const NODE_ONLY_SRC_FILES = [
  "src/cli.ts",
  "src/core/store.ts",
  "src/devtools/server.ts",
  "src/devtools/index.ts",
  "src/server/index.ts",
  "src/server/node-http.ts",
  "src/server/node-realtime.ts",
  "src/testing/isolation.ts",
  "src/testing/index.ts",
  "src/vitest/index.ts",
  "src/playwright/index.ts",
  "src/vite/index.ts",
  "src/index.ts",
  "src/core/index.ts"
];

/**
 * Project-local ESLint plugin enforcing Mock & Replay Harness repository invariants
 * (for example, forbidding coverage-ignore pragmas so 100% coverage remains genuine).
 */
const mrhPlugin = {
  rules: {
    "no-coverage-ignore": {
      meta: {
        type: "problem",
        docs: {
          description: "Disallow v8, c8, and istanbul coverage ignore directives"
        },
        schema: [],
        messages: {
          forbidden:
            "Coverage ignore directives (v8/c8/istanbul ignore) are forbidden; cover all branches with tests instead."
        }
      },
      create(context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (/\b(?:v8|c8|istanbul)\s+ignore\b/i.test(comment.value)) {
                context.report({
                  loc: comment.loc,
                  messageId: "forbidden"
                });
              }
            }
          }
        };
      }
    }
  }
};

export default [
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "node_modules/**",
      "demo/node_modules/**",
      "demo/dist/**",
      "*.tgz"
    ]
  },

  js.configs.recommended,

  // Strict TypeScript-aware linting for library source files
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ["src/**/*.ts"]
  })),
  {
    files: ["src/**/*.ts"],
    plugins: {
      mrh: mrhPlugin
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "mrh/no-coverage-ignore": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" }
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description"
        }
      ],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } }
      ],
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error",
      "no-console": ["error", { allow: ["warn", "error"] }]
    }
  },

  // Enforce browser-safe module boundaries (zero node:* imports outside Node-only modules)
  {
    files: ["src/**/*.ts"],
    ignores: NODE_ONLY_SRC_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*"],
              message: "Browser-safe modules must not import Node.js built-in modules."
            }
          ]
        }
      ]
    }
  },

  // CLI and logger are the designated console output entry points
  {
    files: ["src/cli.ts", "src/core/logger.ts"],
    rules: {
      "no-console": "off"
    }
  },

  // TypeScript-aware linting for Vitest test suite and root TS config
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ["tests/**/*.ts", "vitest.config.ts"]
  })),
  {
    files: ["tests/**/*.ts", "vitest.config.ts"],
    plugins: {
      mrh: mrhPlugin
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "mrh/no-coverage-ignore": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" }
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-expect-error": "allow-with-description"
        }
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error"
    }
  },
  // Test-specific relaxations for untyped dynamic mocks, JSON.parse(), and CJS interop tests
  {
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/require-await": "off"
    }
  },

  // Node.js scripts, root JS config files, examples, and Node demo scripts
  {
    files: [
      "scripts/**/*.mjs",
      "eslint.config.js",
      "commitlint.config.js",
      "examples/**/*.{js,mjs}",
      "demo/backend.mjs",
      "demo/vite.config.js"
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.node
      }
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-debugger": "error"
    }
  },

  // Next.js App Router JSX example page
  {
    files: ["examples/nextjs-app-router/src/app/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        ecmaFeatures: {
          jsx: true
        }
      },
      globals: {
        ...globals.node,
        ...globals.browser
      }
    }
  },

  // Browser demo frontend script
  {
    files: ["demo/src/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.browser
      }
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error"
    }
  },

  // Manifest V3 Chrome Extension scripts (strict browser + Chrome API security rules)
  {
    files: ["extensions/chrome/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        chrome: "readonly"
      }
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-debugger": "error"
    }
  },

  // Disable ESLint formatting rules that conflict with Prettier (must remain last)
  eslintConfigPrettier
];

import ts from "typescript-eslint";
export default [
  { ignores: ["**/dist/**", "**/node_modules/**"] },
  ...ts.configs.recommended.map((config) => ({
    ...config,
    files: config.files ?? ["modules/**/*.{js,cjs,mjs,jsx,ts,tsx,mts,cts}"],
  })),
  {
    files: ["**/*.{js,cjs,mjs,jsx,ts,tsx,mts,cts}"],
    plugins: {
      project: {
        rules: {
          "license-only": {
            create(context) {
              return {
                Program() {
                  for (const token of context.sourceCode.getAllComments()) {
                    const header = token.value.replace(/^[\s*!]+/, "");
                    if (
                      /^(?:SPDX-License-Identifier:\s*\S+|Copyright\s+\S+|@license\s+\S+|SPDX-FileCopyrightText:\s*\S+)/i.test(
                        header,
                      )
                    )
                      continue;
                    context.report({
                      loc: token.loc,
                      message: "Only licensing comments are permitted.",
                    });
                  }
                },
              };
            },
          },
        },
      },
    },
    rules: { "project/license-only": "error" },
  },
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": true },
      ],
      "@typescript-eslint/no-non-null-assertion": "error",
    },
  },
  {
    files: ["**/src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: Object.fromEntries(
      [
        "no-floating-promises",
        "no-unsafe-assignment",
        "no-unsafe-call",
        "no-unsafe-member-access",
        "no-unsafe-return",
        "no-unsafe-argument",
        "switch-exhaustiveness-check",
      ].map((name) => ["@typescript-eslint/" + name, "error"]),
    ),
  },
];

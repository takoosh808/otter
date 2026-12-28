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
  {
    files: ["modules/communication/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    ignores: ["modules/communication/src/database.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:sqlite",
              message:
                "Use the communication database adapter for private storage and atomic writes.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(ImportExpression[source.value='node:sqlite'], ImportExpression[source.quasis.0.value.cooked='node:sqlite'][source.expressions.length=0])",
          message: "Use the communication database adapter.",
        },
        {
          selector:
            ":matches(CallExpression[callee.name='require'], CallExpression[callee.property.name='getBuiltinModule']):matches([arguments.0.value='node:sqlite'],[arguments.0.quasis.0.value.cooked='node:sqlite'][arguments.0.expressions.length=0])",
          message: "Use the communication database adapter.",
        },
      ],
    },
  },
];

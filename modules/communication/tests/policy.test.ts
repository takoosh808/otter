import { it, expect } from "vitest";
import { ESLint } from "eslint";
const eslint = new ESLint();
it.each([
  ["mts", 'import {DatabaseSync} from "node:sqlite"'],
  ["mjs", 'process.getBuiltinModule("node:sqlite")'],
  ["mjs", "import(`node:sqlite`)"],
  ["cjs", "require('node:sqlite')"],
])("blocks raw SQLite access in %s via %s", async (ext, source) => {
  const [result] = await eslint.lintText(source, {
    filePath: "modules/communication/src/example." + ext,
  });
  expect(
    result.messages.some((m) =>
      ["no-restricted-imports", "no-restricted-syntax"].includes(m.ruleId),
    ),
  ).toBe(true);
});

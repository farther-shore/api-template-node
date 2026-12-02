// ESLint flat config. One rule beyond the formatter: no `?:` ternaries.
// Spell a branch as if/else, an early return or `??`.

import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", "node_modules/**"] },
  {
    files: ["src/**/*.ts", "*.config.ts", "eslint.config.js"],
    languageOptions: { parser: tseslint.parser },
    rules: {
      "no-ternary": "error",
    },
  },
];

// typescript-eslint does not yet support TypeScript 7.x (peer range is <6.1.0 as of
// this writing), so TypeScript/TSX source here is type-checked via `tsc --noEmit`
// (the `typecheck` script) instead of linted. This config only covers plain JS/MJS files.
import js from "@eslint/js";

export default [{ ignores: ["dist/**", "node_modules/**"] }, js.configs.recommended];

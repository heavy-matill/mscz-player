import { existsSync } from "node:fs";
import { defineConfig } from "vite";

// The demo plays from per-instrument files once `npm run sounds` created them.
export default defineConfig({
  define: { SPLIT_SOUNDS: existsSync("public/sounds/ms-basic/manifest.json") },
});

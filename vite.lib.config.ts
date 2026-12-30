import { defineConfig } from "vite";

export default defineConfig({
  // The example score belongs to the demo only.
  publicDir: false,
  build: {
    outDir: "lib",
    minify: false,
    lib: {
      entry: "src/library.ts",
      formats: ["es"],
      fileName: "index",
      cssFileName: "mscz-player",
    },
    rollupOptions: {
      // StemMixer's stylesheet is not external, so that it ends up in ours.
      external: ["opensheetmusicdisplay", /^pdfjs-dist/, "spessasynth_core", "spessasynth_lib", "stemmixer.js"],
    },
  },
});

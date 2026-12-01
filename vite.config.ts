import { defineConfig } from "vite";

// Builds the admin app to one file among the Worker's assets. A fixed name is fine:
// browsers check assets with the server each time (they're served with an ETag).
export default defineConfig({
  root: "admin",
  publicDir: false,
  build: {
    outDir: "../public/static",
    emptyOutDir: false,
    target: "es2022",
    rolldownOptions: {
      input: "admin/main.tsx",
      output: { format: "iife", entryFileNames: "admin.js" },
    },
  },
});

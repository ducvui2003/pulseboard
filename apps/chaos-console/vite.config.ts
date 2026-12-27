import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const port = Number(process.env.CHAOS_CONSOLE_PORT || 5175);

export default defineConfig({
  plugins: [react()],
  server: {
    host: "0.0.0.0",
    port,
    strictPort: true,
  },
  preview: {
    host: "0.0.0.0",
    port,
    strictPort: true,
  },
});

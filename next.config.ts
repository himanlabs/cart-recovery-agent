import type { NextConfig } from "next";

// Cache Components is switched off on purpose: this app is a live, dynamic
// dashboard, so every page should read fresh data on each request.
const nextConfig: NextConfig = {
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

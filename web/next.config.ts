import path from "node:path";
import type { NextConfig } from "next";

// The page shares code with the scripts, so the repository root is the project root.
const root = path.join(process.cwd(), "..");
const config: NextConfig = { turbopack: { root }, outputFileTracingRoot: root };

export default config;

# Bathtub BVR Simulator

[中文](../../README.md) | English

A 3D beyond-visual-range (BVR) air combat simulator built with TypeScript, Three.js, and Vite.

## Quick Start

Requires **Node.js 18+** and **npm**.

```bash
# 1. Install dependencies
npm install

# 2. Start the local dev server (defaults to http://127.0.0.1:5173)
npm run dev

# Optional: bind to a custom host and port (e.g., for LAN access or another port)
npm run dev -- --host 0.0.0.0 --port 8080
```

Common commands:

```bash
# Type-check and build for production (outputs to dist/)
npm run build

# Preview the production build (also supports --host / --port)
npm run preview
npm run preview -- --host 0.0.0.0 --port 4173

# Run all unit tests
npm test
```

> Tip: `vite.config.ts` sets `strictPort: false`, so Vite automatically picks the next free port if the requested one is in use. Pass `--strictPort` to fail instead.

## Documentation

Detailed docs are located in the [`docs/`](../) directory (English editions in [`docs/en/`](./)):

- [Architecture Guide](architecture.md): Directory layout, main-loop data flow, core simulation subsystems, and the 20 default modules.
- [Creating External Modules (`external_modules`)](creating-external-modules.md): Automatic module discovery, the `GameModule` contract, merge rules, and development examples for each module type.

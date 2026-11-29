import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    // The Worker entry (wrangler.toml `main` = src/server.ts) runs in the
    // SSR environment so it can hand admin requests to TanStack Start.
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    tanstackStart(),
    react(),
    tailwindcss(),
  ],
  resolve: {
    // @kardoe/ui is a symlinked, source-only package: resolve its imports
    // (react, @base-ui/react, ...) through this app's node_modules so there
    // is exactly one React and one Base UI context tree.
    preserveSymlinks: true,
    dedupe: ['react', 'react-dom', '@base-ui/react'],
    tsconfigPaths: true,
  },
  build: {
    rolldownOptions: {
      treeshake: {
        // @kardoe/ui ships source without a "sideEffects" field, so its barrel
        // would pull every component (and tiptap, cmdk...) into the bundle.
        // Its modules have no import-time side effects: let unused ones drop.
        moduleSideEffects: (id: string) => !/[\\/]@kardoe[\\/]ui[\\/]src[\\/].*\.tsx?$/.test(id),
      },
    },
  },
})

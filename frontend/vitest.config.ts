import { defaultExclude, defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

/** The vite pipeline a spec needs to load app code: JSX transform and `@` alias. */
const appPipeline = {
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
}

/** Applies to both projects: vitest's globals, and where the matchers come from. */
const shared = {
  globals: true,
  setupFiles: ['./src/test/setup.ts'],
}

// Two projects, deliberately separated by test-file name:
//
//   unit    — `*.test.ts(x)` under jsdom. The default suite; no browser binaries.
//   browser — `*.browser.test.ts(x)` in headless chromium. jsdom has no layout
//             engine, so anything that measures an element can only be tested
//             there. Kept small on purpose: it needs playwright's chromium
//             download, which CI installs for that job alone.
export default defineConfig({
  test: {
    projects: [
      {
        ...appPipeline,
        resolve: {
          alias: {
            ...appPipeline.resolve.alias,
            // The one shared grid-library substitute (seam 3): jsdom has no
            // layout engine, so the unit project never loads the real thing.
            // The browser project keeps the real library — that is its point.
            'gridstack/dist/react': path.resolve(import.meta.dirname, './src/test/gridstack.tsx'),
          },
        },
        test: {
          ...shared,
          name: 'unit',
          environment: 'jsdom',
          // Node >= 25 defines a `localStorage` of its own, which has no methods
          // without a file to keep them in, and hides the one of jsdom.
          execArgv: ['--no-experimental-webstorage'],
          exclude: [...defaultExclude, '**/*.browser.test.{ts,tsx}'],
        },
      },
      {
        ...appPipeline,
        // The Tailwind build only runs on a stylesheet that imports it, so a
        // spec that wants the product's real utility classes imports
        // `@/index.css`; every other browser spec still runs unstyled, on the
        // inline geometry it sets for itself.
        plugins: [...appPipeline.plugins, tailwindcss()],
        test: {
          ...shared,
          name: 'browser',
          include: ['src/**/*.browser.test.{ts,tsx}'],
          browser: {
            enabled: true,
            headless: true,
            // A desktop. Below 640 px of window the page is a phone's.
            viewport: { width: 1280, height: 800 },
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
})

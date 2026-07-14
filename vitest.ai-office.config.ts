import { defineConfig } from 'vitest/config'
import viteTsConfigPaths from 'vite-tsconfig-paths'

export default defineConfig({
  plugins: [viteTsConfigPaths()],
  test: {
    include: [
      'src/screens/fleet/**/*.test.{ts,tsx}',
      'src/server/company*.test.ts',
      'src/lib/company*.test.ts',
      'src/lib/fleet-state.test.ts',
      'src/routes/api/-fleet-state.test.ts',
    ],
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'json-summary'],
      reportsDirectory: 'coverage/ai-office',
      include: [
        'src/lib/company-board-state.ts',
        'src/lib/company-board-view.ts',
        'src/lib/fleet-state.ts',
        'src/server/company-event-spool.ts',
        'src/server/company-event-writer.ts',
        'src/server/company-host-control-store.ts',
        'src/server/company-local-intent-consumer.ts',
        'src/server/company-local-telemetry.ts',
        'src/server/company-task-projector.ts',
        'src/server/company-worker-event-intent.ts',
      ],
      exclude: ['**/*.test.ts', '**/*.test.tsx'],
      thresholds: {
        statements: 85,
        branches: 80,
        functions: 95,
        lines: 85,
      },
    },
  },
})

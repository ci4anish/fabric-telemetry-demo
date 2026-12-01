import { defineConfig } from 'drizzle-kit';

// `npx drizzle-kit generate` writes SQL migrations into ./drizzle; they are committed and applied
// by the api on start. Generating does not need a database.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
});

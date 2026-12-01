/** Runtime configuration from the environment. Secrets live only in git-ignored `.env` files. */
export interface AppConfig {
  databaseUrl: string;
  port: number;
  /** Directory with the built web app; served as static files when it exists. */
  webDist: string | undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set');
  }
  return {
    databaseUrl,
    port: Number(env.PORT ?? 3000),
    webDist: env.WEB_DIST,
  };
}

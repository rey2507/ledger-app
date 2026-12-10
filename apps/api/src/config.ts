export type AppConfig = {
  databaseUrl: string;
  nodeEnv: "development" | "test" | "staging" | "production";
  publicBaseUrl: string;
  appAccessCode?: string;
  otpRelayToken?: string;
  trustProxy: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const missing: string[] = [];
  for (const name of ["DATABASE_URL", "NODE_ENV", "PUBLIC_BASE_URL"]) if (!env[name]) missing.push(name);
  const nodeEnv = env.NODE_ENV;
  if (nodeEnv && !["development", "test", "staging", "production"].includes(nodeEnv)) throw new Error("NODE_ENV must be development, test, staging, or production");
  if (nodeEnv && nodeEnv !== "production" && !env.APP_ACCESS_CODE) missing.push("APP_ACCESS_CODE");
  if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  if (!/^https?:\/\//.test(env.PUBLIC_BASE_URL!)) throw new Error("PUBLIC_BASE_URL must start with http:// or https://");
  if (nodeEnv === "production" && !env.PUBLIC_BASE_URL!.startsWith("https://")) throw new Error("PUBLIC_BASE_URL must use https:// in production");
  return {
    databaseUrl: env.DATABASE_URL!,
    nodeEnv: nodeEnv as AppConfig["nodeEnv"],
    publicBaseUrl: env.PUBLIC_BASE_URL!,
    appAccessCode: env.APP_ACCESS_CODE,
    otpRelayToken: env.OTP_RELAY_TOKEN,
    trustProxy: env.TRUST_PROXY === "true"
  };
}

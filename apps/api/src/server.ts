import { buildApp } from "./app.js";
import { ConsoleOtpSender, ProviderOtpSender } from "./auth/otp.js";
import { AuthService } from "./auth/service.js";
import { createDatabase } from "./db/client.js";
import { LedgerStore } from "./ledger/store.js";
import { loadConfig } from "./config.js";
import { StagingRelayOtpSender } from "./staging/relay.js";

let config;
try { config = loadConfig(); } catch (error) {
  console.error(error instanceof Error ? error.message : "Invalid configuration");
  process.exit(1);
}
const port = Number(process.env.API_PORT ?? 3000);
const database = createDatabase(config.databaseUrl);
const sender = config.nodeEnv === "development" ? new ConsoleOtpSender(config.nodeEnv) : config.nodeEnv === "staging" ? new StagingRelayOtpSender(config.nodeEnv, config.otpRelayToken) : new ProviderOtpSender();
const auth = new AuthService(database.pool, sender);
const app = buildApp({ healthCheck: database.healthCheck, store: new LedgerStore(database.pool), auth, environment: config.nodeEnv, accessCode: config.appAccessCode, publicBaseUrl: config.publicBaseUrl, relay: sender instanceof StagingRelayOtpSender ? sender : undefined, trustProxy: config.trustProxy });

try {
  await app.listen({ port, host: "0.0.0.0" });
} catch (error) {
  app.log.error(error);
  await database.close();
  process.exit(1);
}

const shutdown = async () => {
  await app.close();
  await database.close();
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

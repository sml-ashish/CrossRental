/**
 * Verifies the Salesforce OAuth 2.0 client-credentials token flow.
 *
 * Run from the backend directory:
 *   npx ts-node --compiler-options '{"module":"commonjs"}' verify-salesforce.ts
 *
 * Reads SALESFORCE_* from backend/.env. Prints whether a token was obtained
 * (masked) and the instance URL — never the token or secret itself.
 */
import "dotenv/config";
import { env } from "./src/config/env";
import { getAccessToken, salesforceConfigured } from "./src/services/salesforce.service";

async function main() {
  const s = env.salesforce;
  console.log("Salesforce configuration:");
  console.log(`  enabled:            ${s.enabled}`);
  console.log(`  clientId:           ${s.clientId ? `${s.clientId.slice(0, 8)}…` : "(not set)"}`);
  console.log(`  clientSecret:       ${s.clientSecret ? "(set)" : "(not set)"}`);
  console.log(`  loginUrl:           ${s.loginUrl}`);
  console.log(`  instanceUrl:        ${s.instanceUrl || "(not set)"}`);
  console.log(`  eventsUrl:          ${s.eventsUrl || "(not set)"}`);
  console.log(`  configured:         ${salesforceConfigured()}`);
  console.log();

  if (!salesforceConfigured()) {
    console.log("Integration is not configured. Set SALESFORCE_ENABLED=true,");
    console.log("SALESFORCE_CLIENT_ID, SALESFORCE_CLIENT_SECRET and SALESFORCE_EVENTS_URL.");
    process.exit(1);
  }

  try {
    const { accessToken, instanceUrl } = await getAccessToken();
    console.log("Token obtained successfully.");
    console.log(`  accessToken: ${accessToken.slice(0, 12)}… (${accessToken.length} chars)`);
    console.log(`  instanceUrl: ${instanceUrl}`);
    console.log();
    console.log("Token flow works. The background job will push crane events to:");
    console.log(`  ${s.eventsUrl}`);
  } catch (error) {
    console.error("Token request FAILED:");
    console.error(`  ${(error as Error).message}`);
    console.error();
    console.error("Check that the client id and secret are correct and that the");
    console.error("Connected App has the 'Client Credentials' flow enabled.");
    process.exit(1);
  }
}

void main();

# CrossRental → Salesforce Integration (Technical Design)

Outbound integration: when a crane is created or updated in CrossRental, an event is sent to the **Salesforce** application so the sales team has current crane data in the CRM.

```
CrossRental crane create/update
        │
        ▼
  Event dispatcher (backend)
        │  POST https://<your-instance>.salesforce.com/services/data/vXX.X/...
        │  Authorization: Bearer <access_token>
        ▼
   Salesforce
```

The event payload:

```json
{
  "eventId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "occurredAt": "2026-12-21T04:05:12Z",
  "vendor": { "vendorCode": "SGC", "vendorName": "Shree Ganesh Cranes" },
  "cranes": [
    {
      "id": 1,
      "craneCode": "SGC-000001",
      "typeOfCraneCode": "CRAWLER",
      "capacityT": 300,
      "make": "Liebherr",
      "model": "LR 1300",
      "yom": 2018,
      "currentLocation": "Pune",
      "state": "Maharashtra",
      "mainBoomM": 60.0,
      "fixedJibM": 12.0,
      "luffingJibM": null,
      "availableFrom": "2027-01-15",
      "status": "UNDER_MAINTENANCE",
      "uniqueKey": "SGC_SGC-000001"
    }
  ]
}
```

---

## Authentication: OAuth 2.0 (Salesforce Connected App)

Salesforce does not use API keys or mTLS for server-to-server integrations. It uses **OAuth 2.0** with a **Connected App**. Two flows are viable:

| | **JWT Bearer flow** (recommended) | **Client Credentials flow** |
|---|---|---|
| Credential | Certificate (public key registered in Salesforce; CrossRental holds the private key) | Consumer key + consumer secret |
| Security | Higher — private key never leaves CrossRental, no shared secret to leak | Good — secret stored server-side only |
| Setup in Salesforce | Connected App + cert upload | Connected App + secret generated |
| Setup in CrossRental | Sign JWT with private key per token request | POST key+secret, get token |
| Token lifetime | ~2 min–10 min (short-lived) | ~2 hours (long-lived) |
| Rotation | Replace certificate (months) | Rotate secret (months) |
| Verdict | **Recommended for production** | Simpler, acceptable for internal tools |

> Note: the JWT Bearer flow uses a **certificate for signing only** — it is NOT mTLS. There is no client-certificate TLS handshake. Salesforce validates the JWT signature against the cert on file.

---

## Setup — what needs to be done

### A. In Salesforce (one-time, by Salesforce admin)

1. **Create a Connected App**: Setup → App Manager → New Connected App
   - Enable "Web OAuth" / "API" OAuth settings
   - Set callback URL (can be placeholder for server-to-server)
   - Select OAuth scopes: `api`, `refresh_token, offline_access` (if refresh needed)
2. **For JWT Bearer**: upload the **public certificate** (PEM) to the Connected App's "Certificates" section
3. **For Client Credentials**: note the **Consumer Key** and **Consumer Secret** from the Connected App
4. Note the instance URL (e.g. `https://yourcompany.salesforce.com`) and login URL (`https://login.salesforce.com` for token requests)

### B. In CrossRental (backend)

1. **Credential storage** (server-side only, in env or a secrets store):
   - JWT flow: private key PEM (`SALESFORCE_JWT_PRIVATE_KEY`) + consumer key (`SALESFORCE_CONSUMER_KEY`)
   - Client credentials: consumer key + secret (`SALESFORCE_CLIENT_ID` / `SALESFORCE_CLIENT_SECRET`)
   - Instance URL (`SALESFORCE_INSTANCE_URL`)
2. **Token service** (`backend/src/services/salesforce.service.ts`):
   - JWT flow: build a JWT (header `alg=RS256`, claims `iss`=consumer key, `sub`=integration username, `aud`=`https://login.salesforce.com`, `exp`=~3 min), sign with private key → POST to `/services/oauth2/token` with `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer` → get `access_token`
   - Client credentials: POST `grant_type=client_credentials` + key/secret → get `access_token`
   - Cache the token; refresh ~5 min before expiry
3. **Event dispatcher**: on crane create/update (hook into `crane.service.ts`), enqueue an event
4. **Outbound sender**: worker reads the queue, POSTs the event to Salesforce with `Authorization: Bearer <token>`
   - Map payload to the Salesforce object/API Salesforce expects (REST API record create/update, or a custom endpoint, or Platform Event)
   - **Idempotency**: use `uniqueKey` (`SGC_SGC-000001`) as the Salesforce external ID so retries upsert instead of duplicate
   - **Retry queue**: failed sends (timeout, 5xx) go to a retry table with backoff; `eventId` prevents duplicate processing
5. **Audit**: log every outbound event in `audit.service.ts` / a dedicated `OutboundEvent` table (status, attempts, last error)

---

## Maintenance — what needs to be done

### JWT Bearer flow

1. **Certificate rotation**: certs typically expire in 1–2 years. Before expiry: generate new keypair, upload new public cert to Salesforce Connected App, switch CrossRental to new private key. Overlap period avoids downtime.
2. **Token monitoring**: alert if token requests start failing (wrong cert, expired cert, deactivated app).

### Client Credentials flow

1. **Secret rotation**: generate a new consumer secret in Salesforce, update CrossRental env, then delete the old secret in Salesforce.
2. **Secret storage**: never commit secrets to git; use env vars or a secrets manager.

### Both flows

1. **Failure monitoring**: dashboard of outbound event statuses — pending / sent / failed / retrying. Alert on rising failure counts.
2. **Retry handling**: automatic retries with exponential backoff for transient errors (timeouts, 5xx); manual review for auth errors (401) or validation errors (400).
3. **Salesforce side changes**: if the Salesforce admin changes the Connected App (scopes, deactivates it, rotates certs/secrets), CrossRental integration breaks — coordinate changes.
4. **Rate limits**: Salesforce enforces API rate limits per instance. Monitor `X-Salesforce-API-Usage` headers in responses; batch events if volume grows.

---

## Recommendation

- **JWT Bearer flow** for production: no shared secret to leak, short-lived tokens, industry standard for Salesforce server-to-server.
- **Client Credentials** if simplicity is preferred and the secret is well protected.
- Either way, the CrossRental side is the same: a token service + an event dispatcher + a retrying sender. Only the token acquisition differs.

---

## Implementation estimate

| Task | Effort |
|---|---|
| Salesforce Connected App setup (admin) | ~1 h (external) |
| Token service (JWT or client credentials) | ~2–3 h |
| Event dispatcher on crane create/update | ~2 h |
| Outbound sender + retry queue + idempotency | ~3–4 h |
| Audit + monitoring | ~1–2 h |
| **Total (CrossRental side)** | **~1 week** |

---

*A management-friendly summary of this document exists at `Salesforce-Integration-Management.md`.*

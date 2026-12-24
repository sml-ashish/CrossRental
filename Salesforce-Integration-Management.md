# Crane Data Integration with Salesforce

## A proposal for management review

---

## 1. What we are building

Today, crane information lives only inside the CrossRental portal. The sales team works in **Salesforce** (our CRM) and has no live view of crane availability, location, or status.

We propose to **automatically send crane data from CrossRental to Salesforce** whenever a crane is added or updated. Sales staff then see current crane information inside Salesforce — no manual data entry, no duplicate systems.

```
CrossRental portal                    Salesforce (CRM)
(where cranes are managed)     -->   (where the sales team works)
      crane added/updated  ——send event——>  crane data appears in Salesforce
```

**Example of what is sent:** crane code, type (crawler / truck-mounted), capacity, make & model, year, current location, availability date, and status — along with the vendor it belongs to.

---

## 2. Why this matters (business case)

| Today (manual) | With integration (automated) |
|---|---|
| Sales team asks operations for crane status | Sales team sees live status in Salesforce |
| Data copied by hand — errors and delays | Data flows automatically, in near real time |
| Two systems can disagree | One source of truth (CrossRental), reflected in Salesforce |
| Reporting takes hours of manual work | Reporting is immediate |

---

## 3. Security options compared

The integration needs a secure way to prove to Salesforce that the request genuinely comes from CrossRental. Two established approaches exist:

### Option A — Certificate-based sign-in (recommended)

CrossRental proves its identity to Salesforce using a **digital certificate** (the same technology used for secure websites). Salesforce checks the signature and issues a short-lived access token.

- **Security:** Very high. The private key never leaves our servers; nothing shared can be stolen in transit.
- **Tokens:** Short-lived (minutes), so even if one is exposed it is useless quickly.
- **Maintenance:** Certificate replaced every 1–2 years — a planned, simple task.

### Option B — Secret key sign-in

CrossRental sends a **consumer key and secret** (like a username/password for systems) to Salesforce, which returns an access token.

- **Security:** Good, provided the secret is stored safely on our servers.
- **Tokens:** Longer-lived (hours).
- **Maintenance:** Secret replaced every few months — also simple.
- **Note:** This is the simpler option to set up, but the longer-lived secret is a slightly larger risk if it ever leaks.

### Comparison at a glance

| | Option A — Certificate | Option B — Secret key |
|---|---|---|
| Security level | Very high | Good |
| Setup effort | Moderate | Low |
| Ongoing maintenance | Certificate renewal (1–2 yrs) | Secret rotation (months) |
| Risk if credential leaks | Low (short-lived tokens) | Moderate (longer-lived tokens) |
| Industry standard for Salesforce | Yes — recommended by Salesforce | Yes — commonly used |

---

## 4. Our recommendation

**Option A — certificate-based sign-in.**

It is the approach Salesforce itself recommends for server-to-server integrations, offers the strongest security, and its maintenance (renewing a certificate every 1–2 years) is a routine, low-effort task. The extra setup effort versus Option B is modest and one-time.

---

## 5. Effort and timeline

| Activity | Effort |
|---|---|
| Salesforce admin setup (Connected App, certificate registration) | ~1 day (Salesforce team) |
| CrossRental: secure sign-in service | ~2–3 days |
| CrossRental: automatic event sending on crane changes | ~2 days |
| CrossRental: retry handling, monitoring, audit trail | ~3–4 days |
| Testing and rollout | ~2 days |
| **Total (our side)** | **~2 weeks** |

---

## 6. How failures are handled

- **Automatic retries:** if Salesforce is temporarily unreachable, the event is retried automatically with increasing intervals — no data is lost.
- **No duplicates:** every event carries a unique identifier, so a retried event never creates a duplicate record in Salesforce.
- **Full audit trail:** every sent event is logged (what was sent, when, and the result), so any issue can be traced.
- **Alerts:** our team is notified if failures start accumulating, so problems are fixed before they affect the sales team.

---

## 7. Risks and how we manage them

| Risk | Mitigation |
|---|---|
| Salesforce changes its connection settings | We coordinate changes with the Salesforce admin; both sides are notified before changes. |
| Certificate or secret expiry | Tracked with reminders; renewed before expiry — no downtime. |
| Salesforce rate limits | We monitor usage and batch events if volume grows. |
| Credential leakage | Certificate approach keeps the private key on our servers only; access is restricted and audited. |

---

## 8. What we need from management

1. **Approval** to proceed with Option A (certificate-based).
2. A point of contact on the **Salesforce admin team** to create the Connected App and register the certificate (~1 day of their effort).
3. Confirmation of the **Salesforce instance** (sandbox first, then production) for phased rollout.

---

*Prepared from the technical design document `API-AUTHENTICATION.md`, which contains the detailed implementation plan for the engineering team.*

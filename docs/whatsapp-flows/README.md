# WhatsApp Flows (CrossRental)

These JSON files are the Flow definitions to paste into Meta WhatsApp Manager → Flows → Flow Builder.

Both Flows use **Flow JSON version 7.3**, have **no Data Endpoint** and **no `data_exchange` action**, and declare `__example__` values for all dynamic data so the Flow Builder preview renders.

## One mode per task

`WHATSAPP_INPUT_MODE=auto|flow|chat` (default `auto`, passed through `docker-compose.yml`) is chosen **once at the start** of each add-crane or quote task:

- `auto`: try to send the Flow. If Meta accepts it, the entire task runs inside the Flow — every field, crane choice, location (state → city → pincode) and load chart upload is collected in the Flow, and the bot sends only the final confirmation. If Meta refuses the send (for example error `139000` before business verification), the same task runs as a chat wizard from the first question; no Flow is sent during that task.
- `flow`: try to send the Flow; if Meta refuses it, send one plain-text notice pointing to the portal. No chat questions.
- `chat`: never send a Flow; ask every field one at a time in chat, then show a summary with Confirm / Edit / Cancel.

Both modes use the same required fields, zod validation and portal save services (`createCrane`, `previewOffer`, `appendOffer`) through `backend/src/services/whatsappSave.service.ts`, and write the same audit entries.

### What Flow JSON 7.3 can and cannot collect
- **Location**: there is no LocationPicker component. Location is collected inside the Flow as text/dropdown in this order: **State → City / location → Pincode**; `createCrane` geocodes it.
- **Load chart**: `DocumentPicker` (PDF/JPG/PNG) is supported from Flow JSON 4.0. Meta allows only one picker per screen and forbids mixing `PhotoPicker` and `DocumentPicker`; therefore each Flow has a **second screen** for the load chart. The picker value is a top-level key (`load_chart`) in the terminal `complete` payload.
- **Crane photos**: not collected — `Crane` has no photo storage columns yet. No chat step was added for photos.
- Uploaded media arrives in Meta's `nfm_reply.response_json` as `{ id, file_name, mime_type, sha256 }`; the backend downloads and stores it with the existing storage service.

## Add crane flow (`add-crane.flow.json`)
- Screen `ADD_CRANE_DETAILS`: crane type, make, model, capacity, main boom, YOM, serial/registration, status, available-from, then location in order **State → City / location → Pincode**. Footer navigates to `ADD_CRANE_CHART`.
- Screen `ADD_CRANE_CHART` (terminal, `success: true`): `DocumentPicker` for the load chart, Footer `complete` carrying all fields via global dynamic references plus `load_chart`.
- Completed payload maps to `createCraneSchema`: `typeOfCraneCode`, `make`, `model`, `capacityT`, `mainBoomM`, `yom`, `serialRegistrationNo`, `currentStatus`, `availableFrom`, `stateCode`, `currentLocation`, `pincode` (+ `purpose: "add_crane"`, optional `load_chart`).

## Quote flow (`quote.flow.json`)
- Screen `QUOTE_DETAILS`: dynamic `crane_list` (from `buildQuoteFlowCraneList` — portal quote rules and `quoteBlockers`), rate, rate basis, GST basis, mobilisation, demobilisation, availability, available-from, not-available reason, deviations, note to SML. Footer navigates to `QUOTE_CHART`.
- Screen `QUOTE_CHART` (terminal, `success: true`): `DocumentPicker` for the load chart (required before quoting if the crane has none; saved before `previewOffer` / `appendOffer`), Footer `complete` carrying all fields plus `load_chart`.
- Choosing `not_available` records `RfqVendorResponse` (`NOT_AVAILABLE`) and an audit entry; no chat follow-up.

## Draft testing before Meta business verification

1. Set `WHATSAPP_FLOW_MESSAGE_MODE=draft` and `WHATSAPP_INPUT_MODE=auto` (or `flow` to test the no-chat notice) in root `.env`, with `WHATSAPP_ADD_CRANE_FLOW_ID` and `WHATSAPP_QUOTE_FLOW_ID` set to your draft Flow IDs, and redeploy (`bash deploy/uat-deploy.sh origin/main`).
2. Paste the two JSON files into Meta WhatsApp Manager → Flows → Flow Builder and save as drafts. Draft testing does not depend on the `rfq_invitation` template's Flow button parameters.
3. Send `hi` from a registered vendor contact's WhatsApp number. In draft mode with `auto`, the bot sends the draft Add-crane Flow; if Meta rejects it (e.g. `139000`), the same task continues exclusively in chat.
4. Draft-mode `hi` trigger only applies when conversation state is `IDLE`; to run the quote Flow, use the normal menu: `menu` → My RFQs → select an RFQ → Submit quotation.

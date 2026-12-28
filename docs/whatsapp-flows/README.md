# WhatsApp Flows (CrossRental)

These JSON files are the Flow definitions to paste into Meta WhatsApp Manager → Flows → Flow Builder.

Both Flows use **Flow JSON version 7.3** (currently supported/recommended), have **no Data Endpoint** and **no `data_exchange` action**, and declare `__example__` values for all dynamic data so the Flow Builder preview renders.

## Add crane flow (`add-crane.flow.json`)
- Screen `ADD_CRANE` (terminal, `success: true`), Footer action `complete`.
- Dynamic dropdown data: `crane_types`, `states`, `statuses` (preview examples included).
- Completed payload fields map to `createCraneSchema`: `typeOfCraneCode`, `make`, `model`, `capacityT`, `mainBoomM`, `yom`, `serialRegistrationNo`, `currentStatus`, `availableFrom`, `currentLocation`, `stateCode`, `pincode` (+ `purpose: "add_crane"`).
- After submit, the bot asks for a location pin and load chart in chat (both optional).
- If Meta refuses the Flow message (e.g. error 139000), the bot starts the same fields as a one-question-at-a-time chat wizard with buttons/lists, a confirmation summary, and the same `createCrane` validation/service. `cancel` or `menu` exits at any step. The Flow is always tried first.

## Quote flow (`quote.flow.json`)
- Screen `QUOTE_DETAILS` (terminal, `success: true`), Footer action `complete`.
- Dynamic data: `rfq_id`, `flow_token`, `rfq_number`, `crane_list` (includes `not_available`), `rate_basis_options`, `tax_basis_options`, `availability_options` (preview examples included).
- Completed payload: `purpose: "quote"`, `rfqId`, `flow_token`, `craneId`, `rentalRate`, `rateBasis`, `mobilisationCharges`, `demobilisationCharges`, `taxBasis`, `availabilityConfirmed`, `availableFrom`, `selectedOption`, `reason`, `deviationText`, `message`.
- At runtime, `flow_token` and `crane_list` are supplied in the `rfq_invitation` Flow button `flow_action_data`; the server then computes the total/warnings and asks for `Send quote` / `Edit` in chat.
- If Meta refuses the Flow message (e.g. error 139000), the bot collects the same quote fields in chat using buttons/lists and the same `previewOffer` / `appendOffer` portal rules, with a confirmation summary; `cancel` or `menu` exits at any step.

## Publish steps (manual)
1. Meta Business Manager → WhatsApp Manager → Flows → Create Flow.
2. Paste the relevant JSON file into the Flow Builder and confirm validation passes (no endpoint URI needed).
3. Publish the Flow and copy its Flow ID.
4. Set `WHATSAPP_ADD_CRANE_FLOW_ID` / `WHATSAPP_QUOTE_FLOW_ID` in `backend/.env` and restart the backend.
5. Configure the Flow button on the `rfq_invitation` template (button index `0`) and confirm the button parameter names (`WHATSAPP_QUOTE_FLOW_TOKEN_PARAM`, `WHATSAPP_QUOTE_FLOW_CRANES_PARAM`) with the values shown by Meta.

Until Flow IDs are configured, the bot uses the chat menu/lists and does not send Flow messages.

## Testing an unpublished (draft) Flow

Set `WHATSAPP_FLOW_MESSAGE_MODE=draft` (default: `published`) and `WHATSAPP_ADD_CRANE_FLOW_ID=<draft flow id>` in `backend/.env`, then restart the backend.

1. From a registered vendor contact number, send `hi` to the business WhatsApp number.
2. The bot replies with an **interactive Flow message** in `mode: "draft"` (no `rfq_invitation` template is used), opening the `ADD_CRANE` screen.
3. Submit the Flow; the bot then asks for the optional location pin and load chart in chat.

Draft mode is intended for pre-verification testing with the app's test numbers; Meta restricts who can receive draft Flow messages. Once verified and published, switch back to `WHATSAPP_FLOW_MESSAGE_MODE=published`.

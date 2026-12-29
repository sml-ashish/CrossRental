# Changes

Running log of changes made in this session (working tree, uncommitted). All changes are display/validation features; no stored enum values were altered. Backend and frontend typechecks pass after each group.

## 1. Label pluralisation (frontend only)

Count-aware noun agreement using the existing `pluralWord()` helper from `frontend/src/lib/format.ts`:

- `frontend/src/routes/app/analytics.tsx` — "1 open RFQ in total" (was "1 open RFQs in total"); added `pluralWord` import.
- `frontend/src/routes/app/vendor-analytics.tsx` — "1 RFQ received in this period." and RFQ-history count "1 RFQ" (were "1 RFQs").

Already aligned (no change needed): `craneTypeLabel()` ("Crawler crane"), `craneStatus.ts` status labels (Available · Booked · Mobilising · On hire · Demobilising · Under maintenance · Not available), period labels, ageing buckets.

## 2. Rental-rate guard rails (offer forms)

Configurable min/max rental rate per rate basis, enforced inline on the client and again on the server.

- `backend/src/config/env.ts`, `backend/.env.example` — new defaults: `RATE_MIN_PER_DAY=1000`, `RATE_MAX_PER_DAY=500000`, `RATE_MIN_PER_MONTH=25000`, `RATE_MAX_PER_MONTH=10000000`.
- `backend/src/utils/settings.ts` — new `SETTING_KEYS`, `PortalSettings` fields, fallback/parsing; new `RateLimits`, `rateLimitsOf()`, and `assertRateLimits()` which throws `AppError(400, "RATE_OUT_OF_LIMITS", [{path: "rentalRate", message}])`.
- `backend/src/controllers/settings.controller.ts` — admin `PATCH /api/settings` accepts the four limits (with min ≤ max refinement) and persists them via `setSetting`.
- `backend/src/services/thread.service.ts` — `assertRateLimits` in `previewOffer` and `appendOffer`; `getThread` now returns `rateLimits` on the thread.
- `backend/src/services/quotation.service.ts` — same check in `previewQuotation` and `submitQuotation`.
- `frontend/src/lib/threads.ts` — `RateLimits` type; `ThreadDetail.thread.rateLimits`.
- `frontend/src/components/threads/thread-offer-form.tsx` — inline field errors for rate (required / > 0 / outside basis bounds), negative mobilisation/demobilisation; `canPreview` requires zero field errors so Send stays disabled; server field errors merged after local ones.
- `frontend/src/components/threads/offer-fields.tsx` — new `rateHint` prop showing the allowed range under the Rental rate field.

New settings seed into `app_settings` on next backend start; until then the env defaults apply. Limits are API/env-configurable; the admin Settings screen does not expose them yet.

## 3. Enquiry site: city list, PIN, map pin, RFQ copy

- `backend/prisma/schema.prisma` — `Enquiry` gains `sitePincode`, `siteLatitude`, `siteLongitude`, `siteCoordinateSource`. Migration `20261221142628_enquiry_site_pin` applied to the dev DB; client regenerated.
- `backend/src/validation/siteFields.ts` (new) — shared `sitePinFields` + `requirePairedPin`, moved out of `rfqFields.ts` to avoid a circular import between the RFQ and enquiry fields files.
- `backend/src/validation/rfqFields.ts` — pin fields now imported from `siteFields`.
- `backend/src/validation/enquiryFields.ts` — header gains `sitePincode` (6-digit or blank) and the shared pin pair; create/update schemas `superRefine(requirePairedPin)`.
- `backend/src/services/enquiry.service.ts` — city must match the state's listed towns (`findListedCity`; aliases/case handled) and is stored under the list's canonical spelling; a listed town supplies its coordinates (`auto`), a dropped pin wins (`manual`); unchanged legacy cities keep their stored value and pin; audit old/new now includes `sitePincode`; views convert the decimals and expose `siteLocationUnverified`.
- `backend/src/services/rfq.service.ts` — `createRfq` copies city/state/PIN/pin from the enquiry whenever the RFQ is line-linked (caller site fields ignored); `updateRfq` audit now records old/new values when the site changes (previously a bare "update").
- `frontend/src/components/city-select.tsx` — new optional `disabled` prop.
- `frontend/src/lib/enquiries.ts` — `Enquiry`/`EnquiryForm` gain the site fields; payload and form mapping included.
- `frontend/src/routes/app/enquiry-form.tsx` — Step 1 Site: city dropdown, PIN input, optional latitude/longitude pin, matching client validation, PIN on the review step.
- `frontend/src/routes/app/rfq-detail.tsx` — "Location unverified" notice on the Requirement tab when the site has no map pin.

Notes: bulk enquiry upload goes through the same create path, so unlisted cities now fail with a message. Existing inconsistent records are not retroactively changed; only new RFQs copy from the enquiry.

## 4. Crane form validation and make/model

- `backend/src/validation/craneFields.ts` — `blankAsNaN` preprocess on `capacityField` and `yomField`: blank input is "missing" instead of coercing to 0, so empty year reads "Enter the year of manufacture" and empty capacity "Enter the capacity in tonnes".
- `frontend/src/routes/app/crane-form.tsx` — client-side `craneFieldError()` mirroring server messages; per-field validation on blur (selects on change); full validation before submit; `type="number"` inputs for year, capacity, boom/jib and coordinates; `Coordinates` gained an `onBlur` prop.
- `frontend/src/lib/format.ts` — new `craneMakeModel(make, model)`: "Make Model" with dedupe when the model already starts with the make.
- Display uses of the helper: `frontend/src/routes/app/fleet.tsx` (`craneName`), `frontend/src/routes/app/cranes.tsx`, `frontend/src/routes/app/vendor-crane-detail.tsx`.
- `backend/prisma/schema.prisma` — `Crane.modelReviewNote`. Migration `20261221143531_crane_model_review` applied; client regenerated.
- `backend/src/services/crane.service.ts` — `modelReviewNoteOf()` compares make+model against other cranes (type mismatch, or capacity differing by >10%) and stores a review note on create/update; exposed through `CRANE_SELECT`, `CraneView` and both view mappers. A flag, not a block — the fleet is the reference because no model catalogue exists.
- Review note surfaced in `frontend/src/lib/fleet.ts` (`Crane.modelReviewNote`), `fleet.tsx`, `cranes.tsx`, `crane-detail.tsx` ("Make/model review" fact) and `vendor-crane-detail.tsx` (amber note).

## Environment note

OneDrive created conflict copies (`internal 2`, `models 2`) inside `backend/src/generated/prisma`, which broke backend types project-wide. The generated folder was deleted and regenerated cleanly. Consider excluding `backend/src/generated` from OneDrive sync.

## 5. Find-cranes map and enquiry list requirement cell

- `frontend/src/components/google-crane-map.tsx` — map framing is now clamped to an India bounding box (`indiaClampedBounds`), both on the initial result fit and on "Fit all", so a pin geocoded to the wrong country can no longer open a world view. The "N not on map" indicator is now a separate amber button that expands a list of the cranes without coordinates (make/model, code, serial, location, vendor) so they can be fixed.
- `frontend/src/routes/app/enquiries.tsx` — the Requirement column in the enquiries list now shows every line's requirement joined with " · " (e.g. "Crawler 250 T · All-terrain 100 T") instead of the first plus "+1"; the full list remains in the cell tooltip, and long text ellipsizes.

## 6. Discard confirmations and Cancel RFQ dialog

- `frontend/src/components/ui/discard-dialog.tsx` (new) — shared "Discard changes?" dialog (Keep editing / Discard) built on the portal `Dialog` shell.
- Forms with unsaved input now ask before cancelling:
  - `frontend/src/routes/app/enquiry-form.tsx` — new/edit enquiry Cancel (was a plain link that discarded immediately); dirty tracked through header fields and line add/remove/edit.
  - `frontend/src/routes/app/crane-form.tsx` — Add/Edit crane Cancel; dirty tracked through the shared `set` helper.
  - `frontend/src/components/threads/thread-offer-form.tsx` — quote drawer offer, close/reject/decline/withdraw and accept forms; dirty computed against the initial offer values, the typed reason, the confirm checkbox and an attached load chart.
- `frontend/src/routes/app/rfq-detail.tsx` + `frontend/src/lib/rfq-display.ts` — Cancel RFQ: the "Cancelling tells every recipient…" warning now appears once (dialog description; the duplicate in-body sentence removed), and the free-text reason is a required dropdown (Customer cancelled / Found own crane / Rates too high / Other) plus an optional note, composed into the single reason string the API stores.

## 7. Quote drawer requirement summary and Quote now crane order

- `frontend/src/components/threads/requirement-summary.tsx` (new) — compact requirement recap (capacity × quantity, lift weight/height, start date, duration, payment/mobilisation/OT terms) shown at the top of the quote action form inside the drawer, so the requirement stays visible while the drawer covers the RFQ. Wired into the vendor drawer (`vendor-rfq-detail.tsx`, ahead of the existing status/location checks) and the SML drawer (`rfq-detail.tsx`, covering Log vendor offer and Counter). Note: the schema has no quote-by/deadline field, so no quote-by row is shown yet.
- `backend/src/services/quotation.service.ts` — the vendor inbox threads query had no `orderBy`, and `actionThreadId` picked the oldest-waiting thread, so "Quote now" could open a different crane than the first in the list. Threads are now ordered exactly like the RFQ detail crane list (`listThreads`: crane type code, then createdAt) and the action thread is the first pending one in that order; `waitingSince` still reports the oldest wait.

## 8. Counter labels per viewer and crane ID in fleet labels

- `frontend/src/lib/thread-display.ts` — new `threadStatusLabelFor()`: per-viewer status wording. A vendor reading SML's counter now sees **"Countered"** instead of "Awaiting vendor".
- `frontend/src/components/threads/thread-offer-form.tsx` — `ThreadStatusChip` and `ThreadCurrentOffer` accept the viewer `actor`; the vendor's current-offer header shows the "Countered" badge with a "· your reply needed" hint. The amber note label is now by author: **"SML note"** for SML's own counter text, "Deviation from SML's terms" only for vendor deviations.
- `frontend/src/components/threads/thread-comparison.tsx` — passes `actor` (and the offer's author) into the chip and current-offer panel.
- `frontend/src/routes/app/fleet.tsx` — dialog titles and row accessibility labels now use the **crane ID** instead of the make/model, so identical models are distinguishable: "Update status · RUT-000073", "Change status for RUT-000073", "Actions for RUT-000073", and the update-location/deactivate titles. Visible list names are unchanged.

## 9. Vendors default tile and top-nav overflow

- `frontend/src/routes/app/approvals.tsx` — the Vendors page now opens on the **All** tile instead of "Under review", so approved vendors are visible immediately instead of an empty review queue.
- `frontend/src/routes/app/layout.tsx` — **Users** and **Settings** are grouped under an **Admin ▾** dropdown in the top navigation (with active-route highlighting and click-outside close), so all items stay visible at laptop widths instead of clipping "Find cranes"/"Users" and hiding Settings. The mobile drawer keeps the flat list.

## 10. Dead ends and responsive tables

- `frontend/src/components/guards.tsx` — a signed-in user opening a route for the wrong role now sees **"You don't have access to this page"** with a "Back to my page" link (and sign-in-with-another-account), instead of a silent redirect. `ForbiddenNotice` gained the back link.
- `frontend/src/router.tsx` — the 404 page and the global error page now offer signed-in users a **"Back to My RFQs" / "Back to Enquiries"** link to their home, instead of only "Go to sign in".
- `frontend/src/routes/landing.tsx` — a signed-in user opening the site root is redirected straight to their home page instead of seeing the marketing landing and sign-in card.
- Responsive tables:
  - `enquiries.tsx` — card layout now applies below `lg` (1,024px) instead of `md`; the enquiry-number column no longer truncates (fixed width, no ellipsis); **Last activity** and **Logged** hide below `xl`, lowest-value columns first.
  - `vendor-rfqs.tsx` — new **card layout below `lg`** (RFQ number, status, crane, site/start, quotes, offer, last activity, and the Quote now action), replacing the sideways-scrolling 1,340px table; the table drops its min-width and hides **Your cranes** and **Last activity** below `xl`.
  - `fleet.tsx` — removed the 1,080px table min-width; **Confirmed** and **Load chart** columns hide below `xl`; the crane code/serial link no longer truncates. The existing card layout below `lg` is unchanged.

## 11. Back links on top-level pages and destructive close action

- `frontend/src/components/ui/page-back-button.tsx` + `frontend/src/routes/app/layout.tsx` — `NAV_ITEMS` is now exported, and the Back button renders **nothing on top-level pages** (nav destinations and the role home: My RFQs, My fleet, My analytics, and the SML list pages). Detail pages keep their Back link.
- `frontend/src/components/threads/thread-offer-form.tsx` — the destructive close action is renamed **"Withdraw crane from RFQ"** (was "Close quote"); `ThreadActionButtons` gained a `closeActions` mode so close actions can be split from other actions; the reason form now **requires a reason** for reject, close and withdraw.
- `frontend/src/components/threads/thread-comparison.tsx` — the drawer footer keeps only the non-destructive actions beside the neutral **Close** button; destructive quote actions moved to a separate **"Quote actions"** section at the bottom of the panel, shown only when such actions exist.

## 12. Quote drawer buttons, search clearing, crane image and section layout

- `frontend/src/components/threads/thread-comparison.tsx` — **one close control** in the quote drawer: the pinned footer (and its Close button) now renders only when no action form is open; while a form is open, its own Cancel/Submit are the only controls.
- `frontend/src/routes/app/vendor-rfqs.tsx` — **one clear control** in My RFQs search: the input is `type="text"` (no browser ×), the extra **Clear** button and **Clear search** link are removed; the in-field × is the only way to clear the search (status resets via the All tab).
- Crane picture: removed every `CraneFiller` usage (RFQ requirement grids on both SML and vendor screens) and deleted the now-unused `components/ui/crane-filler.tsx`, which injected a generic wheeled-crane PNG into empty grid cells. No crane image is shown in the Requirement grids now.
- Section headings and grids: both `WorkspaceSection` implementations (`rfq-detail.tsx`, `vendor-rfq-detail/workspace.tsx`) no longer render the numeric index (no more 04/05/06 or restarting at 01, and no typewriter numerals in headers). The RFQ fact grids, vendor fact grids and the enquiry summary grid were converted from fixed-column grids with filler cells to **flex-wrap layouts**, so there are no empty tiles at any width.

## 13. Vendor "Your cranes" counts follow the shared matching rule

- `backend/src/services/quotation.service.ts` — `matchFleet()` (the vendor My RFQs **Your cranes** column) no longer uses its own divergent predicate. It now mirrors the shared matching rule in `candidate.service.ts` so the counts agree with the RFQ Vendors tab for the same crane and date window:
  - **Capacity** uses the shared best-fit band (`withinBestFitCapacity`, ±50 t) instead of a separate ±50 t check; a missing RFQ capacity means "any tonnage of this type", as the shared service decides.
  - **Offerable status** is Available, or Reserved with a release date on or before the required start (previously a separate `isFreeBy` check).
  - **Bookings**: cranes with an overlapping ACTIVE reservation for the hire window are excluded from the eligible set (the shared service filters these in its own query; the inbox uses the ACTIVE reservations `loadVendorFleetForInbox` already loaded, so there are still no extra queries per RFQ).
  - `fit` = the offerable, not-double-booked set; `freeForPeriod` = its Available subset. `nextFreeDate` is preserved: when nothing is free for the whole period it still shows the earliest day a fitting but currently booked crane could start.
- The `matchingCranes` response shape (`fit`, `freeForPeriod`, `nextFreeDate`) is unchanged, so the frontend needed no changes.

## 14. Find cranes search uses the shared ±50 t capacity band

- `backend/src/services/discovery.service.ts` — the Find cranes browse/search capacity filter now uses the shared `bestFitCapacityRange()` (±50 t around the required tonnage) instead of a minimum ("300T or more"). This matches the RFQ Vendors tab, the Find cranes recommendation, and the vendor My RFQs counts, which already used the band whenever a capacity is set (both `candidatesForRfq` callers pass `availableOnly: true`).
- Consequence: searching for "300T" now returns cranes from 250T to 350T (previously 300T and above).

## 15. Matching selection extracted as a shared service (behavior-neutral)

- `backend/src/services/candidate.service.ts` — the "which cranes match" selection inside `candidatesForRfq()` was extracted into an exported `selectMatchingCraneRows()` (exact type, shared capacity rule, approved vendors, optional `vendorId` scope, minus overlapping ACTIVE reservations). `candidatesForRfq()` now calls it and produces the **identical** set as before — this is a behavior-neutral refactor that centralizes the matching rule as one reusable service. The enquiry list/detail fit-count badges were left on their intentional snapshot-based behaviour (the "list sales acted on"); see the note below.

## Note: enquiry fit-count badges are intentionally snapshot-based

The enquiry **list** badge and the enquiry **detail** recommendation panel both read the stored recommendation snapshot ("the list sales actually acted on"), and intentionally agree with each other. They go stale only when crane availability or bookings change without the enquiry line itself being edited. Making these badges live would remove that frozen-record behaviour (and, for the list, make it disagree with the detail panel). Resolving that is a product decision: either keep snapshots fresh by re-evaluating when a crane's status or a booking changes, or switch the badges to live counts everywhere.

## 16. One "last confirmed" field, wording and date format on every screen

- `frontend/src/lib/discovery.ts` — `updatedLabel()` (Find cranes recommendation panel and the send-RFQ dialog) took the **date** from `lastUpdatedAt` (the record-edit time, `updatedAt`) but the **age** from `daysSinceUpdate` (the "last confirmed" time, `statusUpdatedAt`). That made the date contradict its own age and differ from every other screen (e.g. "Updated 11 Dec 2026 · 97 days ago" while Choose vendors / profile / fleet all showed 13 Sept 2026). It now takes **both** the date and the age from the single "last confirmed" field (`locationUpdatedAt` = `statusUpdatedAt`). Added `locationUpdatedAt` to the `RecommendationCrane` type (the recommendation payload already carried it via the `CandidateCrane` spread, in both fresh and stored-snapshot paths).
- `frontend/src/lib/format.ts` — new shared helpers `agoLabel()` (today / yesterday / N days ago), `lastConfirmedLabel()` ("Last confirmed <date> · <age>") and `lastConfirmedDateAge()` ("<date> · <age> ago"). Every screen now uses them, so the label, the age wording and the date format (`formatDate`) are identical everywhere.
- Screens unified to **"Last confirmed \<date\> · \<age\> ago"**, all from `statusUpdatedAt`: Find cranes (`discovery.ts updatedLabel`), Choose vendors (`rfq-detail/crane-table.tsx`, which also now shows the age it was missing), crane profile (`crane-detail.tsx`, fact relabelled from "Data confirmed"), vendor detail (`vendor-detail.tsx`), the vendor fleet column and card (`fleet.tsx` header/cell — the "Check due"/Confirm workflow is unchanged) and the SML crane list (`cranes.tsx` header and cell). Compact table cells show the date + age under a "Last confirmed" header; inline and detail screens show the full "Last confirmed \<date\> · \<age\> ago" text.

## 17. Enquiry line capacityT returned as a number, not a string

- `backend/src/services/enquiry.service.ts` — `toEnquiryView()` spreads the enquiry with its embedded `lines` but never converted the lines' `Decimal` fields, so `GET /api/enquiries` returned `lines[].capacityT` as a string (`"300"`). The detail and single-line endpoints already used `toLineView()` (which converts), and the crane APIs use `Number(...)`, so they returned numbers — the list was the outlier. `toEnquiryView()` now converts `capacityT`, `liftLoadT`, `liftHeightM` and `durationValue` on each embedded line to numbers, keeping `rfqs` inline (the list reads them). This also aligns the API with the frontend `EnquiryLine.capacityT: number | null` type and makes any client-side sorting/comparison on capacity numeric.

## 18. Day counts use the IST calendar day on the enquiry detail

- `frontend/src/lib/enquiryDetail.ts` — `todayDay()` returned `now.toISOString().slice(0, 10)`, i.e. the **UTC** date. For an IST user near midnight, UTC and IST fall on different dates, so the detail's "starts in / started N days" was off by one versus the enquiries list (which counts in the browser's local — IST — calendar). `todayDay()` now returns the **IST** calendar date, so the detail and list agree (e.g. start 28 Dec on 21 Dec → "in 7 days" on both). The list's own `daysUntil` still uses local time (= IST for an IST browser); making it explicitly IST too is a follow-up if you want it robust for non-IST browsers.

## 19. Analytics URL `compare` no longer stored as quoted text

- `frontend/src/lib/analytics.ts` — TanStack Router's default URL serializer JSON-quotes any string value that looks like JSON, so `compare: "0"` appeared in the URL as `compare=%220%22` (`compare="0"`). `analyticsSearchParams()` now writes `compare` as a **number** (`1`/`0`), which serializes as plain `compare=1` / `compare=0`, and `parseAnalyticsSearch()` accepts numbers as well as the old `"1"`/`"0"` strings and `true`. Route-scoped to the analytics search params; no router-wide change.

## 20. Enquiry header: "Raised" is the record creation time, "Enquiry date" shown separately

- `frontend/src/routes/app/enquiry-detail.tsx` — the enquiry header showed "Raised" from `enquiry.enquiryDate` (the customer's enquiry date) alongside "Updated" from `updatedAt`, so "Updated" could appear earlier than "Raised". It now shows **"Raised"** from `enquiry.createdAt` (the record creation time), **"Enquiry date"** from `enquiry.enquiryDate` (the customer's date) as its own item, and **"Updated"** from `updatedAt`.

## 21. Enquiry line: YOM (year) replaced by UOM (unit of measure)

The enquiry line's **YOM** field stored the customer's preferred crane **year of manufacture** (a 4-digit year, 1950 → current year). It is now a **UOM** field — a unit of measure chosen from **Days / Months / Hours** (blank = not stated). The crane's own `yom` (year of manufacture on fleet, crane form, profiles, Find cranes) is a separate field and is untouched.

- `backend/prisma/schema.prisma` — `EnquiryLineItem.yom Int?` → `uom String?`; new migration `20261222090000_enquiry_line_uom` **drops the `yom` column** (existing preferred-year values are removed) and adds `uom`. Applied with `prisma migrate deploy`; client regenerated.
- `backend/src/validation/enquiryFields.ts` — new exported `ENQUIRY_UOM_UNITS = ["Days", "Months", "Hours"]`; the line schema validates `uom` against it ("Choose Days, Months or Hours"), blank/absent → `null`. The old `yom` key is ignored by the schema.
- `backend/src/services/enquiry.service.ts` — `LINE_SELECT` reads `uom` instead of `yom`.
- `backend/src/services/bulkEnquiry.service.ts` — bulk-upload rows map the `uom` column as text.
- `backend/src/lib/enquirySheet.ts` — bulk-enquiry Excel column is now **UOM** (aliases `uom`, `unitofmeasure`, `unit`), help text lists the three units.
- `backend/src/lib/enquiryTemplate.ts` — the downloadable template gained a **UOM** dropdown (Lists sheet column D, Days/Months/Hours) and the example row uses `uom: "Months"`.
- `backend/src/lib/seed.ts` — demo enquiry lines use `uom` ("Months"/"Days") instead of `yom` years. Re-run `npm run seed` if you want existing demo rows refreshed.
- `frontend/src/lib/enquiries.ts` — `EnquiryLine.uom: string | null`, form field `uom: string`, payload mapping via `blankToNull`; new exported `ENQUIRY_UOM_UNITS` (mirrors the backend list).
- `frontend/src/routes/app/enquiry-form.tsx` — the line field is now a **UOM dropdown** ("Not stated" / Days / Months / Hours) in place of the numeric year box; the review step row reads "UOM"; the year-range validation was replaced by a unit-membership check.
- `frontend/src/lib/enquiryDetail.ts` — the enquiry detail requirement list shows **UOM** with the chosen unit.

Impact notes:

- **Data:** the migration drops `enquiry_line_items.yom`; any previously stored preferred years are gone (demo data only). RFQs never carried this field, so no RFQ/quote impact.
- **Unaffected:** every crane-screen "Year of manufacture" (`crane.yom`) — crane form, fleet, profiles, Find cranes, candidate/discovery services.
- **Tooling gotcha:** with Prisma 7, `prisma generate` into an existing `src/generated/prisma` produced suffixed `internal 2`/`models 2` folders and broke all imports. Always `rm -rf src/generated/prisma` before `npm run prisma:generate`.

## 22. Enquiry terms and scopes moved from lines to the enquiry header

All of the enquiry's terms and scopes are now captured **once on the enquiry header**, shared by every line, instead of being repeated per line. A new optional **Special remarks** field was added at the header. Ship-to city and state were already header fields.

- `backend/prisma/schema.prisma` — the 14 terms fields (`workingDaysPerMonth`, `otCharges`, `breakdownTerms`, `dieselScope`, `workingHoursPerDay`, `shift`, `workingHoursShift`, `supportCraneScope`, `steelMatsGroundPrepScope`, `ehsHrCompliance`, `insuranceTerms`, `craneAgeCriteriaYears`, `additionalManpowerScope`, `rowScope`) moved from `EnquiryLineItem` to `Enquiry`, plus new `specialRemarks`. Migration `20261222100000_enquiry_header_terms` adds the header columns, **copies each value from the first line that has one** (per enquiry), then drops the line columns. Applied and verified against the dev DB.
- `backend/src/validation/enquiryFields.ts` — terms fields moved from `baseLineFields` to a new `termsFields` group on the header schema (create and update). `workingDaysPerMonth` is now optional at header level (whole number 1–31 when given). `RFQ_LINE_FIELD_KEYS` gained `specialRemarks`.
- `backend/src/services/enquiry.service.ts` — `ENQUIRY_SELECT` carries the header terms; `LINE_SELECT` no longer selects them. `normaliseLine` became `normaliseTerms` (the working-hours/shift combining now runs on the header input, via `termsData`, in create and update). `createRfqFromLine` reads the terms from the enquiry and merges line + header into one source row for the RFQ field picker.
- `backend/src/lib/rfq-line-fields.ts` — `RFQ_LINE_FIELD_SELECT` now covers only the line's own fields; new `RFQ_HEADER_TERMS_SELECT` for the header terms; `specialRemarks` added to the extra-terms pairs (lands in the RFQ's `commercialTermsExtra`). Draft editing (`rfq.service.ts`) uses the same merged row.
- `backend/src/services/recommendation.service.ts`, `comparison.service.ts` — `workingDaysPerMonth` / `craneAgeCriteriaYears` are read from the enquiry header.
- `backend/src/services/bulkEnquiry.service.ts` — sheet rows now build terms into the **header** payload (first row of an enquiry-ref group wins; drifting terms across rows of one enquiry raise a warning, like the site does). The append-lines path ignores header columns as before.
- `backend/src/lib/enquirySheet.ts`, `enquiryTemplate.ts` — new **Special remarks** column (aliases `specialremarks`, `remarks`) in the bulk sheet and downloadable template.
- `backend/src/lib/seed.ts` — demo enquiry terms moved to the enquiry level.
- `frontend/src/lib/enquiries.ts` — terms fields moved from `EnquiryLine`/`EnquiryLineForm` to `Enquiry`/`EnquiryForm`; header payload and form mapping include them.
- `frontend/src/routes/app/enquiry-form.tsx` — the **Scope & terms** step is now enquiry-level (no line chips), with a new `HeaderTermsFields` component including Special remarks; working days moved out of the per-line Schedule step; the single-line editor lost its terms tab; the review step shows the header terms once with its own Edit link.
- `frontend/src/lib/enquiryDetail.ts`, `enquiry-detail.tsx` — each line card shows only its own requirement facts; a new **Scope & terms** card above the lines renders the header's terms once (`headerTermGroups`).
- `frontend/src/lib/rfqLineFields.ts`, `rfq-line-field-picker.tsx`, `rfq-fields-screen.tsx` — the RFQ field picker reads line fields from the line and terms from the enquiry (the hook fetches the enquiry, cached on the detail screen); `specialRemarks` added as a pickable field.

Also fixed: a missing `formatCraneTypeLabel` import in `enquiryTemplate.ts` (pre-existing, broke the backend typecheck).

## 23. Enquiry site: PIN and map coordinates removed

The enquiry no longer captures a site PIN or latitude/longitude. The site is the **city and state** (city still chosen from the state's listed towns). Migration `20261222110000_enquiry_drop_site_pin` drops the four columns from `enquiries`.

- `backend/prisma/schema.prisma` — `Enquiry.sitePincode/siteLatitude/siteLongitude/siteCoordinateSource` removed. The **RFQ's own site fields are untouched**.
- `backend/src/validation/enquiryFields.ts` — header schema drops the PIN field and the paired-pin fields; the `requirePairedPin` refinement is gone from create/update. Old pin keys in a payload are ignored, not rejected.
- `backend/src/services/enquiry.service.ts` — pin select columns, the `SitePin`/`manualPinOf`/`listedPinOf` helpers and the `siteLocationUnverified` view flag removed; create/update no longer store or audit a pin; the booked-crane conflict message now reads "site city and state".
- `backend/src/services/rfq.service.ts` — `createRfq` copies only city and state from the enquiry. The RFQ resolves its own site point from the city through the existing geocoder / city-centre fallbacks (`site-anchor.service.ts`), or a pin the caller supplied, so distance features keep working. `createRfqFromLine` still sends `sitePincode: null` for the RFQ.
- `frontend/src/lib/enquiries.ts` — pin/coordinate fields and `siteLocationUnverified` removed from the `Enquiry` type, form shape, payload and form mapping.
- `frontend/src/routes/app/enquiry-form.tsx` — the "Where the crane is needed" step keeps only Enquiry date, State and City; the PIN, latitude and longitude inputs, their validation and the review-step PIN row are gone.

Impact notes:

- **Unaffected:** every RFQ/discovery screen and API keeps its own site pin fields; distance calculation, route cards and site anchoring work as before via the RFQ pin and the city fallbacks.
- **Unaffected:** the bulk enquiry sheet never had pin columns.
- Existing enquiries keep their city/state; their stored pins are discarded with the columns.

## 24. UOM is free text; date fields no longer wipe on blur

- **UOM is now a free-text field** (was a Days/Months/Hours dropdown). The enquiry line's `uom` validates as optional text (max 50 chars) on the server; the form uses a plain text input; the bulk-enquiry template's UOM dropdown validation was removed (the column stays, free text). `ENQUIRY_UOM_UNITS` lists removed from both packages.
- **Required start date no longer empties when you type.** Two fixes in the shared date field (`frontend/src/components/ui/form.tsx` + `frontend/src/lib/format.ts`):
  - `parseDateInput` now also accepts the numeric dash form `DD-MM-YYYY` (e.g. `28-12-2026`), alongside `DD-MMM-YYYY`, `DD/MM/YYYY` and ISO. Verified: all four forms parse to the same day; impossible dates still return null.
  - `DateInput.commit()` (on blur) no longer clears the field when the typed text does not parse — it keeps the previous value, as its own documentation always claimed. Only an emptied draft clears the field.

## 25. Date fields get a calendar picker

The shared `DateInput` (`frontend/src/components/ui/form.tsx`) now has a **calendar button** beside the text input, powered by `react-day-picker` (already a dependency, previously unused). Every date field in the app gets it automatically: enquiry required start, crane available-from, RFQ dates, reports filters, booking/vendor calendars.

- Click the calendar icon to open a month popup; picking a day sets the field and closes the popup. Outside click and Escape close it too.
- The popup is styled for the dark theme via DayPicker `classNames` (no default stylesheet import, so no light-theme conflicts); weeks start Monday, the selected day is accent-filled, today is highlighted.
- Typing still works exactly as before (all accepted formats, blur keeps unparseable text instead of wiping). Values keep the same `YYYY-MM-DD` contract, so no caller changes were needed.
- Calendar dates convert through local-noon `Date` objects to avoid timezone day shifts.

Verified: frontend typecheck and `npm run build` pass. Browser check was not possible in this session (sign-in blocked: internal users are OTP-only, vendor test accounts locked) — please click the calendar icon on the New enquiry required-start field to confirm the popup look and feel.

## 26. Enquiry form restructured: header fields first, then line items

The New/Edit enquiry form flow is now **header first, lines second** (`frontend/src/routes/app/enquiry-form.tsx`). The user enters every enquiry-level field before touching any line item:

1. **Site** — enquiry date, state, city (header)
2. **Scope & terms** — working days, OT charges, scopes, special remarks (header, shared by all lines)
3. **Crane & lift** — per line, with the line chips
4. **Schedule** — per line, with the line chips
5. **Review**

An earlier scope-banner approach (pills saying "Whole enquiry" vs "Line N") was rejected in favour of this structural reorder and has been removed. Step references (review Edit links, add-line navigation) now derive from `ENQUIRY_STEPS.indexOf(...)` so the order cannot drift again. No data or API behaviour changed — display flow only.

## 27. Crane type taxonomy replaced: TMC, CC, Telehandler, Forklift, Hydra, Farana, Palfinger, JCB

The crane type list is now **TMC, CC, Telehandler, Forklift, Hydra, Farana, Palfinger, JCB** everywhere (enquiry form, crane form, Find cranes, RFQs, matching).

- `backend/src/lib/referenceData.ts` — `CRANE_TYPES` replaced with the eight new codes/names.
- Migration `20261222120000_crane_type_taxonomy` — inserts the new reference rows, remaps existing references (`enquiry_line_items`, `cranes`, `rfqs`: CRAWLER/MINI_CRAWLER → CC; TRUCK_MOUNTED/TYRE_MOUNTED/ALL_TERRAIN/ROUGH_TERRAIN/TRACTOR_MOUNTED → TMC), deletes old-type mobilisation-rate rows and the old reference rows. Applied and verified.
- `backend/src/lib/mobilisationRates.ts` — seed rates now per new type. **These are placeholder values — please review them in Settings → Mobilisation rates.** Old-type rate rows were deleted by the migration (rates are per type, so they could not transfer).
- `backend/src/lib/seed.ts` — demo cranes and enquiry lines use the new codes; re-seeded successfully.
- `frontend/src/lib/format.ts` — `craneTypeLabel()` returns the stored name as-is (the new names are already display-ready) instead of sentence-casing and appending "crane".

Assumptions to confirm:

- **TOWER had no equivalent** in the new list and was mapped to **CC**; **TRACTOR_MOUNTED → TMC**. Tell me if either should map elsewhere and I'll correct the mapping.
- New dropdown options for **Shift** (Single Shift (12 Hrs) / Double Shift (24Hrs) / 8·9·10 Hours Shift), **Additional manpower** and **Support crane** (SML / Client / SMME) are in the enquiry header form; older stored values remain selectable.

## 28. Stale cranes: visible warning, lower ranking, reconfirmation before RFQ send

Cranes whose location/status has not been confirmed for `staleFlagDays` (default 60) or more no longer look freely available:

- **Card warning** (`frontend/src/routes/app/rfq-detail/crane-cells.tsx`) — the availability cell of a stale crane now reads **"Not confirmed for N days"** in amber instead of claiming "Free now"; the flags icon tooltip uses the same wording. Applies to the Choose vendors table, Find cranes cards and every other candidate surface that shares these cells.
- **Ranking** (`backend/src/services/candidate.service.ts`) — stale cranes always sort below fresh ones, ahead of capacity/distance considerations, in the located list, the unverified list and the vendor-group order. `daysSince` is now exported for reuse.
- **Send gate** (`backend/src/services/rfq.service.ts` `sendRfq`) — sending an RFQ that tags a stale crane is **blocked** with a clear message naming each crane and its days unconfirmed, asking SML to have the vendor reconfirm it first. The vendor's existing Confirm workflow updates `statusUpdatedAt`, which clears the stale flag and unblocks the send. Untagged "all vendors" sends are unaffected (no specific crane is promised).

Verified: both typechecks and the frontend build pass; the gate's data path checked against the dev DB (4 seeded cranes are stale at the 60-day threshold).

## 29. Fully finalised enquiries are locked against editing

Once every line of an enquiry has reached an outcome (award, closure or fulfilment — status **Fully finalised**), the enquiry is a settled record and can no longer be edited. (Chose "locked after award" over a change-request workflow.)

- `backend/src/services/enquiry.service.ts` — `updateEnquiry` now refuses **Fully finalised** enquiries (previously only Lost was refused), and `addLine` refuses to add lines to one. Line edits were already refused for settled lines (`isBookedLine` + cancelled).
- `backend/src/services/bulkEnquiry.service.ts` — the append-lines bulk import refuses Lost and Fully finalised enquiries too.
- `frontend/src/routes/app/enquiry-detail.tsx` — the **Edit enquiry** button is hidden for Fully finalised as well as Lost enquiries.
- `frontend/src/routes/app/enquiry-form.tsx` — opening the edit form for a finalised enquiry shows an info notice instead of the form.

Verified live against the dev DB: settling an enquiry's lines flips it to Fully finalised, after which both `updateEnquiry` and `addLine` throw the new conflict messages (test data restored afterwards). Both typechecks and the frontend build pass.

Note: on a **partially** finalised enquiry (some lines awarded, others still sourcing) header terms remain editable — they only affect future RFQs, since awarded RFQs are snapshots. Say the word if you want terms locked from the first award instead.

## 30. RFQs expire when the job start date passes

An RFQ whose required start date has passed can no longer be raised, kept open or quoted — the job has already started. (Chose start-date expiry; there is no quote-deadline field in the data model.)

- **New `EXPIRED` RFQ status** — `RfqStatus` enum + migration `20261222130000_rfq_expired_status` (applied). Shown as **Expired** in the SML RFQ list (new filter tab) and the vendor My RFQs list (new status pill + filter).
- **Raise blocked** — `createRfqFromLine` (`backend/src/services/enquiry.service.ts`) refuses with "This line's start date has passed — move it to today or later before raising an RFQ"; the Raise RFQ button on the enquiry line is disabled upfront with the same explanation (`frontend/src/routes/app/enquiries.tsx`).
- **Nightly expiry job** — `backend/src/services/rfqExpiry.service.ts` + `rfq-expiry` cron (02:41 UTC, `registerJobs.ts`): open RFQs with a past start date become **Expired**, their live quote threads are **closed** with the new `RFQ_EXPIRED` close reason (migration `20261222143000_rfq_expired_thread_reason`), and every recipient is emailed the new `rfq_expired` template (seeded). Idempotent — only OPEN rows are moved.
- **Quotes blocked** — `assertOpen` (`quotation.service.ts`) already refuses EXPIRED RFQs; closed threads return no `allowedActions`, so no quote/counter buttons remain.
- SML detail page hides Cancel and the vendor picker on expired RFQs; the thread timeline shows "RFQ expired — start date passed".

Verified live against the dev DB with a ts-node script (since removed): an overdue RFQ flipped to EXPIRED, its test quote thread closed with `RFQ_EXPIRED`, the expiry email rendered and logged (console transport), a second run changed nothing, and the test data was restored afterwards. Both typechecks and the frontend build pass.

Note: **RFQ-2026-0001** in the dev DB has a start date of 21 Dec 2026, which has now passed — the nightly job will expire it on the next run unless you move the start date forward.

## 31. Quote totals honour the RFQ's own working-days basis, and the breakdown states it

A quote total no longer falls back to a 30-day month when the RFQ states its own working days per month. The RFQ's figure always wins — it is a requirement term the customer stated — and the admin setting (Settings → Quotations → day basis) is now the fallback for RFQs that carry no figure.

- `backend/src/validation/quotationFields.ts` — `daysPerMonthFor` prefers the RFQ's captured `workingDaysPerMonth`; new `usesWorkingDaysFor` names the basis. The breakdown note states the conversion wherever a month becomes days: **"₹4,50,000.00 per month ÷ 26 working days = ₹17,307.69 per day × 30 days = ₹5,19,230.77"** (per-day rates over monthly durations show "× 2 months × 26 working days = 52 days").
- The note's amounts now always show paise, so the printed working reproduces by hand (₹17,307.69 × 30 really adds up); whole-rupee rounding made it visibly disagree with the total. Also fixed a pre-existing formatting bug: with no mobilisation/demobilisation the note ended "…, = ₹X." with a doubled equals.
- `backend/src/services/fleetOverview.service.ts` — `dailyEquivalent` (daily-rate display in fleet overview and vendor crane quotes) now delegates to the same `daysPerMonthFor`, so the two surfaces cannot drift.
- `frontend/src/lib/quotationBasis.ts` + `frontend/src/components/settings/quotations-section.tsx` — the Settings page mirror and its option explanations updated to the same rule: the RFQ's own figure wins; the setting is the fallback (30 calendar days or 26 working days when the RFQ states none).

Verified with a ts-node calculation script (since removed): the audit scenario (RFQ 26 working days, calendar setting, ₹4,50,000/month for 30 days) now totals ₹5,19,230.77 with the basis named in the note; calendar and working fallbacks unchanged when the RFQ carries no figure; 14/14 checks pass. Both typechecks and the frontend build pass.

## 32. Logged vendor offers require provenance: channel, received time, quote document

SML's **Log vendor offer** no longer saves an unverifiable offer. It now requires how the offer was received, when it arrived, and the vendor's quote document — and both sides see it as **"Logged by SML"**.

- **Form** (`frontend/src/components/threads/thread-offer-form.tsx`) — the Log vendor offer form gains a provenance section: **Received via** (Email / Phone / WhatsApp), **Received at** (date-time, defaults to now), and **Vendor's quote document** (PDF/JPG/PNG, required). The document uploads to a new endpoint first; the offer then carries its reference. The hardcoded `source: "MANUAL"` is gone — the server derives the source from the channel (email → EMAIL, WhatsApp → WHATSAPP, phone → MANUAL).
- **Server enforcement** (`backend/src/services/thread.service.ts` `appendOffer`) — `log_vendor_offer` refuses without channel, received time or document, and refuses a document reference that was not uploaded through that thread (scope-checked fileRef).
- **Storage** — new migration `20261223010000_logged_offer_provenance`: `PHONE` added to `MessageChannel`, `VENDOR_QUOTE` added to `AttachmentKind`, `receivedAt` added to `Quotation`. New endpoints: `POST /api/threads/:id/quote-document` (upload, SML-only) and `GET /api/threads/:id/attachments/:attachmentId` (download to whoever can read the thread).
- **Vendor view** — a logged offer reads **"Logged by SML · via phone · received …"** in the current-offer header, the history list and the comparison table, with the quote document downloadable from the offer.
- **Audit** — the `log_vendor_offer` audit entry now records the channel, received time and document file name.

Verified with a ts-node script against the dev DB (since removed): all four refusal cases return their messages; a full phone-channel log stores channel/receivedAt/source=MANUAL, creates the VENDOR_QUOTE attachment, and writes the provenance into the audit entry; test data cleaned up. Both typechecks and the frontend build pass.

## 33. Counters cannot repeat or silently exceed the vendor's price

A counter-offer equal to the vendor's standing offer is now **refused** ("Same as current offer"), and a counter **above** it requires a reason in its message. (Previously both sailed through — the higher one only carried an advisory note.)

- **Server** (`backend/src/services/thread.service.ts` `appendOffer`) — for `counter`/`edit_counter`, the total is compared against the vendor's standing offer (the latest vendor offer, not SML's own earlier counter): equal → refused with `COUNTER_SAME_AS_OFFER`; higher without a message → refused with `COUNTER_ABOVE_REASON_REQUIRED`. Lower counters are untouched.
- **Form** (`frontend/src/components/threads/thread-offer-form.tsx`, `offer-fields.tsx`) — the live preview total drives both checks: an equal counter shows a "Same as current offer" alert and disables the Counter button; an above-offer counter turns the Message field into a required "why this counter is above the vendor's offer" field (the reason is shown to the vendor with the offer).
- The existing `COUNTER_ABOVE_VENDOR_PRICE` advisory note remains, so both sides still see the comparison.

Verified with a ts-node script against the dev DB (since removed): equal counter refused, higher-without-reason refused, lower allowed, higher-with-reason allowed; test threads and crane/load-chart/trail side effects cleaned up and restored. Both typechecks and the frontend build pass.

## 34. All displayed dates read in IST (Asia/Kolkata)

Timestamps were displayed in UTC (the committed formatter pinned `timeZone: "UTC"` for dates while date-times followed the browser zone), so a record created at 12:50 am IST on 21 Dec showed as "20 Dec" in the RFQ header and vendor history while the audit trail read 21 Dec. Every displayed instant is now converted to India time before its parts are taken.

- `frontend/src/lib/format.ts` — one `dateParts` helper shifts every instant by UTC+05:30 and reads the parts from it; `formatDate`, `formatDateShort`, `formatDateWeekday`, `formatDateTime`, `formatIstDate`, `formatIstDayMonth` all share it. Calendar dates (stored at UTC midnight) keep the day they name. Month names come from a fixed list, so no browser locale can reorder or respell them.
- This covers the RFQ header "Created …", vendor My analytics RFQ history, the crane profile ranges, the audit trail and every list/table date.
- Backend verified already correct: `emailFormat.formatDate` is used only for calendar dates (UTC-midnight safe) and `formatDateTime` reads instants in Asia/Kolkata — emails need no change.
- Verified with a bundled script (since removed): the audit scenario (20 Dec 19:20 UTC) renders "21-Dec" / "21-Dec-2026 00:50"; calendar dates and noontime UTC stay on their day; 9/9 checks pass. Frontend typecheck and build pass.

- `frontend/src/lib/availability.ts` — `todayKey` now returns the **IST** calendar day (UTC+05:30 shift), so the availability presets ("This week", "Next month"…) and the crane-location fix start from the actual India today between 00:00–05:30 IST instead of the UTC day. Day keys themselves stay UTC-format calendar dates, matching the backend; day arithmetic is unchanged.

**Important:** the IST formatter (and the other audit fixes in this file) are **uncommitted working-tree changes** — UAT deploys from git tags, so UAT still shows the old UTC behaviour until these changes are committed, pushed and deployed. Please commit and deploy when ready.

## 35. Vendors can decline a crane quote — the button was hidden and the reason optional

A vendor opening a crane they have not quoted got the quote form auto-opened, which hid the **Decline** button (it lives with the close actions, visible only when no form is open). The API already allowed `decline`; the button was unreachable. Decline also emailed the vendor their own decline instead of telling SML.

- **Decline reachable** (`frontend/src/components/threads/thread-comparison.tsx`) — while a vendor's offer form is open and `decline` is in `allowedActions`, a **"Can't quote this crane? Decline it"** link sits under the form and opens the decline form. The existing Quote actions section still offers it when no form is open.
- **Reason required** — the decline form now demands a reason (like reject/withdraw/close), and the server enforces it too: `closeThread` refuses `decline`/`withdraw`/`close` without one (`REASON_REQUIRED`).
- **Correct notification** (`backend/src/services/thread.service.ts`) — a vendor's decline or withdrawal now emails the **RFQ creator (SML)** with the new `thread_vendor_closed` template ("vendorone has declined the crane quote for CC · 50 T…"), instead of emailing the vendor their own action. SML-initiated closes still email the vendor as before. Template seeded (26 templates).
- Result: the thread closes as **Declined by vendor**, the audit trail records it, SML sees it in the portal and by email, and the vendor no longer counts as awaiting a reply.

Verified with a ts-node script against the dev DB (since removed): decline without reason refused, decline with reason closes the thread with `DECLINED_BY_VENDOR`, audit entry written, and the console-transport email addressed to the SML creator. Both typechecks and the frontend build pass.

## 36. Awarding one crane no longer records "another vendor was awarded" for the same vendor's other crane

When SML awarded a crane, every other live quote thread on the RFQ was closed with `OTHER_VENDOR_AWARDED` — even the **same vendor's** other crane, so the audit trail read "Another vendor was awarded" for Ruth's RUT-000070 when Ruth's own RUT-000074 had just won.

- **New close reason `OTHER_CRANE_AWARDED`** (migration `20261223020000_other_crane_awarded`, applied) — `closeThreadsForAward` now compares the winning thread's vendor: the same vendor's other threads close as **OTHER_CRANE_AWARDED** ("Another crane on this RFQ was awarded"), other vendors' threads keep **OTHER_VENDOR_AWARDED**.
- **Quotation outcome reason** — the award now also stamps the losing quotations with `statusReasonCode`/`statusReasonText` ("Another crane on this RFQ was awarded" / "Another vendor was awarded"), but only on quotes still SUBMITTED — a quote SML already marked keeps its own reason.
- **Displays** — the RFQ audit trail reads **"Crane quote with Ruth not awarded · Another crane on this RFQ was awarded"** (award-losses read "not awarded", cancellations still "closed"); the thread closed-reason label and the fleet/crane-decision Status cell show **Not awarded** with the reason instead of the harsher "Rejected".

Verified with a ts-node script against the dev DB (since removed): awarded thread → AWARDED, same vendor's other crane → CLOSED/OTHER_CRANE_AWARDED, other vendor's crane → CLOSED/OTHER_VENDOR_AWARDED; test data cleaned up. Both typechecks and the frontend build pass.

## 37. Enquiries "Last activity" includes counters and acceptances; next free date is never in the past

Two activity-display fixes:

**1. Last activity on the Enquiries list** — the derivation only looked at audit events on the enquiry, its lines, RFQs and quotations. Counters, acceptances, declines and closes are audited on the **quote thread**, so a fresh "SML countered" never became the enquiry's last activity (the list kept showing an older "Vendor viewed RFQ"). The list query now loads quote-thread ids and the audit lookup includes the `quote_thread` entity; the list labels quote-thread actions ("SML countered" / "Vendor countered" by actor role, "Counter accepted", "Quote declined", …).

**2. Crane "Next free date" never in the past** — a crane whose status keeps an `availableFrom` date that has already passed (status not yet confirmed by the vendor) showed that past date as its next free date. The profile now clamps a passed free-from date to today — a crane whose date has passed is free now — while genuinely future dates are still honoured.

Verified with a ts-node script against the dev DB (since removed): a counter audit event on a quote thread becomes the enquiry's last activity; a passed available-from clamps to today; a future date is returned unchanged; test data restored. Both typechecks and the frontend build pass.

## 38. Fleet tiles stay unfiltered; RFQ response rate counts real quotes

Two fixes:

**1. Vendor "My fleet" tiles and caption no longer shrink with filters** — the count tiles, the caption's total and the attention counts (needs load chart / needs status check / location unverified) were computed from the **server-filtered** crane list, so filtering by Gujarat turned "All cranes 5" into "All cranes 0" and the caption into "0 of 0". They now read the unfiltered fleet (the existing whole-fleet query): the tiles stay at fleet totals and the caption reads "filtered of total" (e.g. "0 of 5 cranes"). The visible list still comes from the server-filtered query and still hides deactivated cranes unless requested.

**2. Reports "RFQs answered" no longer reads 100% with no quotes** — the metric counted RFQs that have **quote threads**, and threads are created when the RFQ is dispatched, so every sent RFQ counted as answered. It now counts RFQs with at least one **vendor quotation** (the KPI's own definition), so it reads 0% until a quote arrives. Applies to both Reports and the sales dashboard, which share these metrics.

Verified with a ts-node script against the dev DB (since removed): with 1 sent RFQ and no vendor quotations the rate is 0; after one vendor quote it reflects the quote; test data cleaned up. Frontend tiles/caption change verified by code inspection (SML › Fleet already computed from the unfiltered list). Both typechecks and the frontend build pass.

## 39. Audit trail names the right actor; vendor pages keep filters and sort in the URL

Two fixes:

**1. Audit trail names the right actor** — two wrong labels on the RFQ audit trail:

- A vendor's **own** quote was suffixed "· on behalf of the vendor". The flag now means exactly what it says: `onBehalfOfVendor` is set only for `log_vendor_offer` (SML typing an offer in for the vendor) in `thread.service.ts`, and the trail suffix renders only for that action — so a vendor's own quote reads "Ruth sent an offer" with no suffix, while a logged offer keeps "· on behalf of the vendor" (the renderer keys off the action, so old wrongly-flagged rows also render correctly).
- An **SML counter** was recorded as "Ruth's offer was updated · Portal Administrator". The `quote_thread` audit renderer now distinguishes the actions: `counter` reads "SML sent a counter-offer" or "Ruth sent a counter-offer" by the audit's `offeredBy` (falling back to the actor's role for older rows), `update_offer` reads "Ruth's offer was updated", and `edit_counter` reads "SML updated the counter-offer".

**2. Filters and sort live in the URL on vendor pages** — Calendar, My fleet and My RFQs lost their state on refresh and could not be shared. Copied the SML Enquiries/RFQs pattern: every filter, sort and tab is now a search param, validated in `router.tsx` (`validateSearch`), with invalid values (e.g. `?sort=xyz`) dropped:

- **My RFQs** — `?sort=` (newest/turn; defaults omitted).
- **My fleet** — `?status=&type=&state=&q=&todo=&quotes=&sort=&dir=&deactivated=`.
- **Calendar** — `?from=&to=&available=&group=&type=&min=`; the range and filters sync to the URL with `replace` so changing them does not fill the back stack.

Verified with a ts-node script against the dev DB (since removed, all test rows cleaned up): vendor `send_quote` → audit `onBehalfOfVendor=false`, `actorRole=vendor_user`, `offeredBy=VENDOR`; SML `log_vendor_offer` → `onBehalfOfVendor=true` with channel recorded; SML `counter` → `onBehalfOfVendor=false`, `offeredBy=SML` (10/10 checks pass). Both typechecks and the frontend build pass. Browser check of the URL sync still needed (sign-in blocked in session).

## 40. Calendar filters explain their automatic corrections instead of hiding them

On both crane availability calendars (Vendor › Calendar and SML › Crane availability), two filters corrected the user's input silently:

- **Minimum/maximum capacity** stripped non-digits as you typed, so `-300` became `300` with no explanation.
- **Reversed period** — setting To earlier than From silently moved From back (and setting From after To silently pushed To out).

Both now keep the correction (the period must stay valid, the filters stay numeric) but explain it in an inline `role="status"` line under the toolbar — and inside the Filters dialog on the SML screen, where the capacity fields live:

- "Capacity can't be negative — showing 300 T instead." (Vendor) / "A negative value isn't allowed — showing 300 instead." (SML min/max/available-days)
- "Only digits are allowed in the minimum capacity filter." / "Only digits are allowed in this filter."
- "To can't be before From — From was moved to 25 Dec 2026 to keep the period valid." (and the mirror message when From moves To)

The message clears on the next valid edit, a preset, or Clear filters.

Verified by typecheck (only the 7 known pre-existing frontend errors) and the frontend build. Browser check needed (sign-in blocked in session): type `-300` in Min capacity and set To before From on both calendars.

## 41. Escape closes the bulk-upload dialogs

The three hand-rolled modals — Vendor › My fleet › **Bulk upload cranes**, SML › Enquiries › **Bulk upload enquiries**, and **Add lines in bulk** — rendered their own fixed-position overlay with `role="dialog"` and no keyboard handling, so Escape did nothing (every other dialog in the app either uses the shared Base UI `Dialog` or handles Escape itself).

A small shared hook, `useEscapeKey(open, onEscape)` (`components/ui/use-escape-key.ts`), now closes each of the three on Escape, running the same `close()` as the X button (state reset included). Verified by audit of every `role="dialog"` in the frontend: the remaining hand-rolled overlays (settings correction, RFQ draft preview, discovery line sheet, enquiries/analytics/discovery popovers) already close on Escape. Typecheck shows only the 7 known pre-existing frontend errors; the build passes. Browser check needed (sign-in blocked in session): open Bulk upload on My fleet and press Esc.

## 42. A crane reads Reserved from the hire start, not from award day

Awarding an RFQ wrote `currentStatus = RESERVED` on the crane immediately, so a crane booked for 28 Dec – 26 Jan read **Reserved** from award day (21 Dec) and the availability calendars painted **Reserved 21–27 Dec** — the days before the hire even started. This contradicted the codebase's own rule (brief 6.1): *the commitment is the reservation, never a status write — a live booking reads Reserved, derived from the reservations.*

- **The award no longer writes the crane status** (`award.service.ts`). The reservation row carries the window; the crane's own status stays the vendor's word underneath.
- **One shared derivation, `effectiveCraneStatus`** (`reservations.service.ts`): a booking covering today reads **Reserved** (a manual hold reads Under maintenance); a stored Reserved whose booking starts later reads **Available** until the day before that booking; every other stored status stands. Applied to the crane list and detail (`crane.service.ts` — the view's `currentStatus` is now derived and a new `storedStatus` field keeps the stored word for the forms that edit it), Find cranes (`discovery.service.ts`), Choose vendors (`candidate.service.ts`), the vendor dashboard counts, and the calendar rows.
- **Calendar day states** (`dayState`): days before a future booking no longer read Reserved when the stored Reserved only exists because of an award — the crane is free until the reservation starts. The calendar now loads all active reservations of its cranes, not only those overlapping the visible range, so a booking starting after the range still frees the days before it.
- **The fleet status filter** (`listCranes`) matches the derived status, so the tiles, counts and filtered list agree with what the cards show.
- **Forms keep editing the stored status**: the edit crane form, the quick location update and the Change-status dialog now read `storedStatus`, so a derived "Available" can never overwrite a stored "Reserved".

Verified with a ts-node script against the dev DB (since removed, all test rows cleaned up): 7/7 derivation unit rules; a real award with a hire starting 7 days out left the crane status untouched and created the reservation on the right window; list/detail/calendar reads derive Available before the booking, Reserved across it, Available after; the status filter includes/excludes the crane accordingly (18/18 checks pass). Both typechecks and the frontend build pass. Browser check needed (sign-in blocked in session): award an RFQ with a future start and watch the crane profile, fleet lists and calendars.

## 43. One RFQ vocabulary and one quote vocabulary on both sides

Two parts of the same review item.

**1. RFQ status — same words on both sides.** The SML tracking screen already named the RFQ status Draft / Open / Awarded / Expired / Cancelled, but the vendor's My RFQs inbox and detail header used a separate per-vendor rollup ("Awaiting your response", "Awaiting SML", "Closed"). The vendor screens now name **the RFQ's own status** with the shared `RFQ_STATUS_LABELS` and one shared pill-tone map (`rfqStatusPillTone`, which also fixed Expired reading blue on the SML list and muted on the detail). The backend now sends the RFQ's `status` on the vendor detail payload, and the vendor inbox's URL `?status=` filter takes RFQ statuses (an old `?status=YOUR_TURN` bookmark is dropped). The response rollup still drives only the default sort ("Needs your response first") and the row's action button — actions, not status names. The old vendor-only label maps were removed from `vendor-rfq-display.ts`.

**2. Quote status — one vocabulary everywhere.** `thread-display.ts` now defines the shared lifecycle **Awaiting quote → Quoted → Countered → Accepted → Awarded / Not awarded / Declined** (plus Withdrawn, RFQ cancelled, RFQ expired for the remaining closed reasons), resolved by one function `threadStatusLabel(status, offeredBy, closedReason)`: a waiting thread whose standing offer is SML's counter reads **Countered** for *both* sides (previously only the vendor saw that word, SML saw "Awaiting vendor"), and a closed thread's reason names the outcome instead of a bare "Closed". Applied at every quote-status surface: the quote drawer chip, the comparison table (SML and vendor), the invited-vendors list (which had its own asked/quoted/closed labels and now also reads "Countered"), the RFQ preview, the vendor crane-page comparison, and the landing page's decorative preview. The backend adds each RFQ thread's `latestOfferedBy` so "Countered" resolves on the SML detail too.

**3. Crane status vs schedule (the second half of the item).** Verified against the dev DB after #42: the reviewed cranes (ELD-000060, MKHD-000011) read Available identically on the fleet list, crane detail and calendar, with no busy days — the stored status, the derived status and the schedule no longer disagree, and the fleet tiles count the same derived statuses the filtered list returns.

Verified by typechecks (backend clean; frontend only the 7 known pre-existing errors) and the frontend build. Browser check needed (sign-in blocked in session): compare an RFQ's tabs/pills on both sides and a countered quote's badge on both sides.

## 44. Navigation, page titles and screen labels match their pages

Three parts of the same review item.

**1. Navigation and page titles name the page you land on.** The top navigation and each page's own title now use the same words:

| Screen | Was | Now |
| --- | --- | --- |
| SML crane matching (`/app/discovery`) | Find cranes | **Match cranes** (nav, page title, line-panel header, wizard/landing copy) |
| SML fleet (`/app/cranes`) | Fleet | **All cranes** (nav + title — it holds every vendor's crane and will also hold SML's own once that exists) |
| SML schedule (`/app/bookings`) | Crane availability | **Crane schedule** |
| Vendor schedule (`/app/calendar`) | Calendar → page "Fleet schedule" | **Crane schedule** on both sides |
| Vendor approvals (`/app/approvals`) | page "Vendor approvals" | **Vendors** |
| RFQ list (`/app/rfqs`) | page "RFQ tracking" | **RFQs** |
| Vendor analytics (`/app/vendor-analytics`) | My analytics → page "Analytics" | **My performance** |

The account chip in the top bar now shows the **user's name and role** (previously only a first name, or an email fragment for email-only accounts); the dropdown and mobile drawer already showed the full identity.

**2. One label per concept on the matching and fleet screens:**

- **Fit counts** split the shortlist: the line panel's badge now reads **"3 meet 300 T · 4 below"** instead of a single "7 fit" that silently included below-capacity cranes. The backend's `latestMatchCounts` returns the meet/below split from the latest stored recommendation.
- **Map indicator** reads **"70 of 73 cranes on map · Legend"** instead of "22 states live · 70/73 placed · Key".
- **Below capacity** is one label everywhere — **"Below capacity (−50 T)"**, naming the gap — replacing "Below capacity", "50 T short", "Lighter" and "Lighter than the required capacity" across Find cranes, the recommendation panel, the send-RFQ dialog/wizard and the RFQ crane picker. The backend now carries each candidate's `requiredCapacityT` so the gap is computed, not guessed.
- **Fleet tiles**: "Stale data" → **"Not confirmed in 30 days"** (the threshold comes from the server's settings, sent with the fleet overview), and "With live quotes" → **"On open RFQs"** — and the count now matches the label: it counts cranes **tagged on an open RFQ, quoted or not** (the commitment is the RFQ recipient's crane snapshot), not cranes merely holding a quote.

Verified with ts-node scripts against the dev DB (since removed, all test rows cleaned up): the `onOpenRfq` flag flips false→true when a crane is tagged on a new open RFQ; `requiredCapacityT` rides every candidate (300 T required); the meet/below split returns 1/1 for a synthetic snapshot with one crane above and one below the requirement; `staleAfterDays` comes from settings (60 in the dev DB). Both typechecks and the frontend build pass. Browser check needed (sign-in blocked in session): click every nav item and compare the page title, and read the Fleet tiles and Find cranes badges.

## 45. Action and system texts that say what actually happens

Three fixes:

**1. The award dialog's button says "Confirm award"** (was "Confirm acceptance"). The SML accept form accepts **and awards** the offer — the checkbox already read "I confirm this offer should be accepted and awarded", so the button now matches. The vendor's own "Accept" / "Accept counter" buttons are unchanged.

**2. "Save day basis" is enabled only after a real change.** The Quotations settings section followed the server value with an effect that never adopted it on first load: the hardcoded initial state ("Calendar days") survived whenever the saved value differed, so the section opened as *dirty* and Save was enabled with nothing changed. The effect now adopts the served value on first serve, and still protects an admin's unsaved choice from later server updates.

**3. One description of staff sign-in on the Users page.** Every spot now tells the same story — the account email carries a link to the sign-in page, and sign-in uses a one-time code sent to their email, with no password: the page description, the Add user dialog, the added-user toast and the reactivate dialog all say so (previously the page said "one-time code sent to their email" while the dialog said "email with the sign-in link").

Verified by typecheck (only the 7 known pre-existing frontend errors) and the frontend build; the Settings dirty-state fix verified by tracing the first-serve, unsaved-choice and post-save paths. Browser check needed (sign-in blocked in session): open Settings › Quotations with a saved non-default day basis and confirm Save starts disabled; open the award dialog and read the button; open Users and Add user and compare the sign-in wording.

## 46. Vendor company profile page: registration status, documents, tax, bank

The vendor profile page at `/app/profile` already existed (vendor-only route) but had no navigation entry and only showed basic registration, masked bank details and contacts. It now shows the full company profile the E2E review asked for.

- `frontend/src/routes/app/vendor-profile.tsx` — rewritten:
  - **Navigation**: added "Company profile" nav item (`Building2` icon) for `vendor_user` role in `frontend/src/routes/app/layout.tsx` `NAV_ITEMS`, between "My fleet" and "My performance".
  - **Header**: vendor name + vendor code badge + onboarding status pill (same tone map as the SML vendor-detail page) + "N documents outstanding" amber badge when required docs are missing.
  - **Registration status panel**: vendor code, status label, fleet size, documents summary.
  - **Rejection / correction alerts**: shows `rejectionRemarks` when rejected, and the list of `correctionFields` labels when SML has requested corrections.
  - **Documents panel**: lists all document types (Cancelled cheque, GST certificate, PAN copy, Signed declaration, TDS certificate, MSME certificate, Other). Required docs marked with `*` (base: cancelled cheque + PAN; GST certificate required only when GST-registered; MSME certificate only when MSME-registered — conditional rows hidden until uploaded). Each row shows uploaded file name, date and size, with Upload/Replace and Download buttons. Upload uses the existing `uploadDocument` mutation with query invalidation; download uses the authenticated `downloadDocument` helper (blob → object URL → anchor click).
  - **Tax details panel**: PAN, TAN, GST (with registration type), CIN, MSME registration (number + exemption validity date), TDS lower-deduction details (certificate number, rate, exemption amount, validity from/to) — all read from the onboarding draft.
  - **Company details panel**: legal name, nature of company, address, telephone, email (from `/api/vendors/me`).
  - **Bank details panel**: unchanged — account holder, bank, branch, type, masked account number and IFSC (backend already masks these).
  - **Contacts panel**: unchanged.

No backend changes needed — `GET /api/onboarding` already returns documents, missingDocuments, full tax draft fields and decrypted bank details for the vendor's own form; `GET /api/vendors/me` returns the masked vendor record.

Verified by frontend typecheck (only the 7 known pre-existing errors) and `npm run build` (success). Browser check needed (sign-in blocked in session): sign in as an approved vendor, open "Company profile" from the nav, confirm all panels render, upload a document, download it.

## 47. Quote-another-crane picker: wrong types disabled; dead tagged marking removed

Two fixes in the vendor's "Quote another crane" picker (`AddCraneDialog`):

**1. Wrong-type cranes are now disabled.** The picker listed every active fleet crane; ones whose type differs from the RFQ requirement showed " · different type, can't be quoted" in the label but were still selectable — the backend deliberately creates the thread and only rejects at send time, so the vendor found out late. The `Select` component (`frontend/src/components/ui/form.tsx`) now supports a `disabled` flag per option, and the picker disables any crane whose blockers include `CRANE_TYPE_DIFFERS`. Cranes with availability blockers (status/date problems) stay selectable — the vendor can fix the status in-flow, which is the intended path.

**2. Dead "Tagged by SML" marking removed (Option A).** The dialog description claimed "Those SML tagged for this RFQ are marked", and `craneOptionLabel` had a "Tagged by SML · " prefix — but tagged cranes already have a quote thread auto-created by the backend (`ensureThreadsForRfq`) when the RFQ is sent, so they appear as rows in the quotations table above and are filtered out of the picker. The marking code could never fire. Removed: the `taggedCraneIds` prop from `ThreadComparisonSection` and `AddCraneDialog`, the tagged-first ordering, the `addTagged` copy, and the prop usage in `vendor-rfq-detail.tsx`. The dialog description now reads "Pick a crane from your fleet to start a new quote. Cranes of a different type than the RFQ require are disabled."

Verified by frontend typecheck (only the 7 known pre-existing errors) and `npm run build`. Browser check needed: open an RFQ as vendor › Quotations › Quote another crane — wrong-type cranes should appear greyed out and unselectable.

## 48. Vendors tab shows "Not delivered" when the invitation email failed

When an RFQ invitation email bounced (SMTP rejection or timeout), the Vendors tab still read "Not opened yet · Awaiting quote" — the failure existed only in the audit trail's raw EmailLog rows. Delivery outcomes were never surfaced on the recipient row.

- `backend/src/services/rfq.service.ts` — `getRfqDetail` now reads the RFQ's `rfq_invitation` OUTBOUND `EmailLog` rows and computes per-recipient `inviteDelivery` (`"delivered"` when any of the vendor's addresses got a SENT invitation, `"failed"` when invitations were attempted but none sent, `"unknown"` when there was no email attempt e.g. WhatsApp-only) plus `inviteError` (the latest SMTP error). Addresses are matched lowercased in JS because the column comparison is case-sensitive.
- `frontend/src/lib/rfqs.ts` — `RfqRecipient` gains `inviteDelivery` and `inviteError`.
- `frontend/src/routes/app/rfq-detail/invited-vendors.tsx` — a vendor whose invitation failed shows a red **"Not delivered"** badge next to its name (SMTP error in the badge tooltip) and the subtitle reads "Invitation email could not be delivered" instead of the misleading "Not opened yet".
- `frontend/src/components/ui/badge.tsx` — `Badge` now accepts an optional `title` attribute.

The E2E also noted failed counter-acceptance emails have no retry queue; that is a separate gap (no retry mechanism exists yet) and is not covered here — this change covers the invitation-delivery badge on the vendor row.

Verified by backend typecheck (clean), frontend typecheck (only the 7 known pre-existing errors) and `npm run build`. Browser check needed: open an RFQ whose invitation emails bounced (e.g. RFQ-2026-0002 in the dev DB) › Vendors tab — failed vendors should show the "Not delivered" badge.

## 49. Removed the computed quote-deadline countdown from vendor analytics

The vendor analytics "Needs attention" list showed a countdown ("2 days left", "Overdue by …") computed as `sent time + ALERT_RFQ_SLA_HOURS` (default 48 h). No quote-deadline field exists on the RFQ, SML cannot set one, and no other screen shows a quote-by date — so the countdown was a hidden, unexplained number. Removed end to end:

- `backend/src/services/vendorAnalytics.service.ts` — dropped `dueAt` and `hoursLeft` from `VendorAttentionItem`, `PendingRow`, the `pendingRows` SQL (the `CASE … + make_interval` and `EXTRACT(EPOCH …)` columns), and `attentionItems`. The `slaHours` parameter, the `getSettings()` calls in `vendorAnalyticsSummary`/`vendorAnalyticsAttention`, and the `getSettings` import are gone. The list now orders by the real `COALESCE(sentAt, invitedAt)` (oldest first). The `pendingAction` KPI still works — it only needed row counts.
- `frontend/src/lib/vendorAnalytics.ts` — removed `dueAt`/`hoursLeft` from `VendorAttentionItem` and deleted the `formatCountdown` helper.
- `frontend/src/routes/app/vendor-analytics.tsx` — removed the countdown span (and its red/amber styling) from `AttentionRow`; rows now show RFQ number, crane type · site, Quote/Counter badge, and counter round info only.

**Kept intentionally:** the `alertRfqSlaHours` setting itself (`ALERT_RFQ_SLA_HOURS`) — it is still used by the SML-side dashboard alerts, alert service, admin settings, and the SML analytics turnaround-time (TAT) SLA, none of which were in scope.

Verified by backend typecheck (clean), frontend typecheck (only the 7 known pre-existing errors) and `npm run build`. Browser check: vendor › My performance › Needs attention — rows should show no countdown; the list still loads and orders oldest-first.

## 50. Removed the response-SLA setting and every SLA-dependent feature (end to end)

The `alertRfqSlaHours` setting (`ALERT_RFQ_SLA_HOURS`) and everything computed from it are gone. Two scoping decisions were made with the user: the vendor score formula was rebalanced proportionally, and both SLA-gated sales alerts were removed rather than kept with a hardcoded threshold.

**Setting removal:** `backend/src/config/env.ts`, `backend/src/utils/settings.ts` (SETTING_KEYS, `PortalSettings`, FALLBACK, parsing), `backend/src/controllers/settings.controller.ts` (validation + PATCH handler), and the Settings UI field in `frontend/src/components/settings/alerts-section.tsx` (now only the booking-lead field remains). Types cleaned in `frontend/src/lib/settings.ts`, `admin.ts`, `analytics.ts`, `internalDashboard.ts`.

**Sales alerts** (`backend/src/services/alert.service.ts`): removed the `RFQ_SLA` alert (quote thread waiting beyond SLA) and the `NO_VENDOR_RESPONSE` alert (both were gated by the SLA threshold). Sales alerts now contain only `BOOKING_UNCONFIRMED`. The now-unused `hoursAgo` helper and `formatItemReference` import were removed, and `RFQ_SLA`/`NO_VENDOR_RESPONSE` were dropped from `AlertKind`.

**Sales dashboard** (`backend/src/services/dashboard.service.ts`): removed the `overdueRfqs` count (SLA-based), the `thresholds` block, and `needsAction` (it was `overdueRfqs + silentLines`, and `silentLines` counted the removed NO_VENDOR_RESPONSE alerts). Counts are now purely stage-based. The `/dashboard` frontend route already redirects to `/app/rfqs`, so no UI depended on these.

**Admin service** (`backend/src/services/admin.service.ts`): removed `alertRfqSlaHours` from the thresholds echo (no frontend consumer).

**SML analytics** (`backend/src/services/analytics.service.ts` + `frontend/src/routes/app/analytics.tsx`, `src/lib/analytics.ts`):
- Removed `onTimePct` everywhere (the % of quotes within the SLA) — from the vendor score rows, the TAT by-vendor rows, and the CSV exports.
- Removed the `speed` and `onTime` score components. The composite vendor score is now rebalanced proportionally: **win rate 6/13 (~46%), response rate 4/13 (~31%), price competitiveness 3/13 (~23%)** — the original 30/20/15 weights over their 65% remaining share. `scoreFormula` text updated.
- Removed the TAT "SLA X" labels, the over-SLA red/kpi-alert styling, and the `slaHours` field from the TAT API response. The raw TAT metrics (avg/median hours, distribution, heatmap) are unchanged — they are real measurements, not SLA-relative.

**Kept:** `alertBookingLeadDays`, `alertEmailsEnabled`, `staleFlagDays` and the other settings — none were SLA-dependent. The raw turnaround-time metrics (avg response hours) are also kept; only the SLA-relative layers were removed.

Note: an `ALERT_RFQ_SLA_HOURS` row may still exist in the dev DB `app_settings` table. It is now unread and unwriteable (the key is no longer in `SETTING_KEYS`); it can be deleted with SQL if desired.

Verified by backend typecheck (clean), frontend typecheck (only the 7 known pre-existing errors) and `npm run build`. Browser check: SML › Settings › Alerts shows only the booking-lead field; SML › Analytics vendor score and TAT sections render without SLA labels; the sales alert digest contains only booking-unconfirmed items.

## 51. Vendor bank details masked by default; Reveal behind permission + audit

The SML vendor detail page returned the full decrypted bank account number and IFSC in the initial page load for anyone with `vendor:view_bank` (both admin and sales hold it). The page even said "Decrypted for your review." This change masks them by default and gates the clear values behind an audited reveal.

- `backend/src/controllers/approval.controller.ts` — `vendorDetail` now selects `bankAccountNoLast4` and returns **masked** values: account number as `XXXXXXXX{last4}` (built from the clear-text last4, no decryption) and IFSC as `"hidden"`. The encrypted columns are still stripped from the payload for callers without the capability. New `revealBank` endpoint: re-checks `vendor:view_bank`, decrypts the two fields, returns them, and writes an audit entry (`entity: "vendor"`, `action: "bank_revealed"`) recording the field names — never the decrypted values.
- `backend/src/routes/vendor.routes.ts` — new `POST /api/vendors/:vendorId/bank/reveal` behind `requireCapability("vendor:view_bank")`.
- `frontend/src/lib/onboarding.ts` — new `revealVendorBank(vendorId)` API call; `VendorDetail` type comments updated to describe the masked-by-default contract.
- `frontend/src/routes/app/vendor-detail.tsx` — Bank details panel now shows the masked values on load ("XXXXXXXX1234", "•••••••••") with a **Reveal** button (Eye icon) in the panel header. Clicking Reveal calls the endpoint and swaps in the clear values; the description changes to note the reveal is audit-logged. The Reveal button disappears after revealing. MICR/IBAN/SWIFT are stored in clear text and pass through unchanged (they were never encrypted).

Verified by backend typecheck (clean), frontend typecheck (only the 7 known pre-existing errors) and `npm run build`. Browser check needed: SML › Vendors › any vendor detail — bank account number should show masked on load; clicking Reveal should show the full values; the audit trail on the vendor should gain a "bank_revealed" entry.

## 52. Salesforce outbound integration: crane events pushed via OAuth client credentials

When a crane is created or updated, an event is queued and a background job
POSTs it to Salesforce with an OAuth 2.0 access token (client-credentials
flow). The integration is inert unless `SALESFORCE_ENABLED=true` and the
client id, secret and events URL are all set.

- `backend/prisma/schema.prisma` — new `OutboundEvent` model (eventId unique,
  type, craneId, payload JSON, status PENDING/SENT/FAILED, attempts, lastError,
  nextRetryAt) + `OutboundEventStatus` enum. Migration
  `20261223114837_outbound_events` applied to the dev DB; client regenerated.
- `backend/src/config/env.ts` + `.env.example` — new `salesforce` config
  block: `SALESFORCE_ENABLED`, `SALESFORCE_CLIENT_ID`,
  `SALESFORCE_CLIENT_SECRET`, `SALESFORCE_LOGIN_URL` (default login.salesforce.com),
  `SALESFORCE_INSTANCE_URL`, `SALESFORCE_EVENTS_URL`.
- `backend/src/services/salesforce.service.ts` (new) — token service
  (client-credentials flow, in-process cache refreshed ~5 min before expiry,
  cache cleared on a 401); `dispatchCraneEvent` (queues a PENDING row,
  no-ops when unconfigured, never breaks the crane write); `sendEventPayload`
  (POSTs the payload with the Bearer token); `processOutboundQueue` (sends due
  events, exponential backoff 1/5/15/60/240 min, max 5 attempts then FAILED).
  Payload shape: `{ eventId, occurredAt, vendor: {vendorCode, vendorName},
  cranes: [{ id, craneCode, typeOfCraneCode, capacityT, make, model, yom,
  currentLocation, state, mainBoomM, fixedJibM, luffingJibM, availableFrom,
  status, uniqueKey }] }`. `uniqueKey` is the crane code — use it as the
  Salesforce external ID so retries upsert instead of duplicate.
- **Audit trail** (per user decision): every event lifecycle step is written
  to `AuditLog` under entity `salesforce_event` with summary metadata only
  (event type, crane code, attempts, error — never the full payload):
  `queued` (actor = the user who created/updated the crane), `sent` and
  `failed` (actor = null/system, written by the background job). Token
  fetches and intermediate retries are not audited — only final outcomes.
- `backend/src/services/crane.service.ts` — `createCrane` and `updateCrane`
  now select `vendor.vendorCode` and call `dispatchCraneEvent` after the audit
  entry.
- `backend/src/job/registerJobs.ts` — new `salesforce-outbound-queue` cron job
  every 2 minutes calling `processOutboundQueue`.
- `backend/verify-salesforce.ts` (new) — run
  `npx ts-node --compiler-options '{"module":"commonjs"}' verify-salesforce.ts`
  to test the token flow with the credentials in `backend/.env`. Prints a
  masked token and the instance URL; never the secret.

To activate: put the client id, secret, instance URL and events URL in
`backend/.env`, set `SALESFORCE_ENABLED=true`, then run the verify script.
The events URL must be the Salesforce endpoint that accepts the crane event
JSON (a custom Apex REST endpoint, Platform Event, or REST API resource) —
confirm this with whoever owns the Salesforce side.

Verified by backend typecheck (clean). The OneDrive conflict copies inside
`src/generated/prisma` (`internal 2`, `models 2`) were removed and the client
regenerated cleanly — the same OneDrive issue noted in §4.

## 53. Inbound Salesforce enquiries: POST /api/integrations/enquiries

Salesforce pushes enquiries (Opportunities with OpportunityLineItems) to the
portal. Authenticated with the portal's existing API-key system
(`authenticateApiKey` — an admin creates a key in Settings and gives it to
Salesforce, which sends it in the `X-API-Key` header; no new env var needed).

- `backend/prisma/schema.prisma` — new columns, migration
  `20261223120000_salesforce_inbound` applied:
  - `Enquiry`: `salesforceOpportunityId` (String? @unique — idempotency),
    `groundPreparationScope` (String?), `craneAgeCriteria` (String? — SF sends
    a range like "5- 10 Years", the Int years column can't hold it)
  - `EnquiryLineItem`: `salesforceLineItemId` (String?), `requiredEndDate`
    (DateTime?), `shift` (String?), `workingHoursPerDay` (Decimal?),
    `dieselScope` (String?) — SF sends shift/hours/diesel per line with
    different values per line; the header copies are for manual entry only
- `backend/src/services/salesforceInbound.service.ts` (new) — payload parsing
  and field mapping (full SF API name → column map in the file header),
  state name → code resolution (`toStateCode`), listed-city validation
  (`findListedCity`), crane-type validation against the CraneType table,
  duration derived from start + end + UoM (inclusive calendar months/days),
  idempotency via the unique `salesforceOpportunityId` (a retried push returns
  the existing enquiry), per-opportunity errors collected in the response
  instead of failing the batch. `SM_HLS_Remarks__c` is ignored per decision.
- `backend/src/controllers/integration.controller.ts` +
  `src/routes/integration.routes.ts` — new `POST /api/integrations/enquiries`
  alongside the existing vendor-invitations endpoint, same API-key auth.
- Audit: enquiry creation records `source: "salesforce"`, the Opportunity Id,
  and the API key name, with the key owner's actor.

Verified by running the real ingestion service against your exact sample
payload: enquiry created with every header and line field mapped (Pune/MH
resolved, CC + TMC validated, duration 3 MONTHS derived from the dates),
second identical push returned the existing enquiry (no duplicate), and a bad
API key was rejected with 401. Test data cleaned up afterwards.

To activate: an admin creates an API key in Settings › API keys and shares the
secret with Salesforce; Salesforce POSTs the Opportunities JSON to
`/api/integrations/enquiries` with the `X-API-Key` header.

## 54. Dedicated developer login for API/integration configuration

A separate internal user for managing API keys and integration configuration,
with its email supplied through the environment.

- `backend/src/config/env.ts` + `.env.example` — new `DEVELOPER_EMAIL` variable
  (lowercased/trimmed; empty disables the account).
- `backend/src/lib/seed.ts` — `seedInternalUsers()` now upserts a **Developer**
  user when `DEVELOPER_EMAIL` is set: `fullName: "Developer"`,
  `role: "admin_user"` (the role holding `vendor:approve`, which gates
  Settings › API keys), `isActive: true`, no password hash. Like every internal
  user it signs in with an **OTP only** (`/api/auth/otp/request` →
  `/api/auth/otp/verify`); the existing OTP flow needed no changes.

Verified by seeding with a test email: the user was created with the admin
role and OTP sign-in issued a code by email. The test user was removed after
verification — to activate, set `DEVELOPER_EMAIL=you@company.com` in
`backend/.env` and run `npm run seed`.

## 55. Removed the region filter from Match cranes / Find cranes

The discovery search accepted a `region` query parameter (crane state code) that
the UI never sent — `toQuery` in discovery.tsx had no region field and no
region dropdown existed. It was dead backend code plus an unused type field.

- `backend/src/validation/discoveryFields.ts` — removed `region` from
  `discoveryQuerySchema` and updated the header comment.
- `backend/src/services/discovery.service.ts` — removed the
  `stateCode: query.region` filter from `discoveryWhere`.
- `frontend/src/lib/discovery.ts` — removed the unused `region?: string` from
  `DiscoveryFilters`.

The `discoveryFacets` `states` list stays (it feeds the location/state
reference data, not a region filter). The State model's separate `region`
sales-region column is untouched — unrelated concept.

Verified by backend and frontend typechecks (only the 7 known pre-existing
frontend errors).

## 56. Removed the sales region concept end to end

The `State.region` column (sales region mapping like "West Zone") and every
feature built on it were removed. This is distinct from two concepts that stay:
the calendar/reservations region filter (state-code filter on bookings) and the
Google Maps geocoding region bias (`GOOGLE_MAPS_REGION`).

**Backend:**
- `prisma/schema.prisma` — removed `State.region String?` + its comment.
  Migration `20261221_remove_state_region` created and deployed.
- `src/services/configuration.service.ts` — removed `StateRegionRow`,
  `listStateRegions()`, `updateStateRegion()`; updated header comment.
- `src/controllers/settings.controller.ts` — removed `stateRegionSchema`,
  `showStateRegions`, `updateState`; removed related imports.
- `src/routes/settings.routes.ts` — removed `GET /states` and
  `PATCH /states/:code`; updated comment.
- `src/services/dashboard.service.ts` — removed `region` from
  `ManagementFilters`/`ManagementDashboard`, the `byRegion` aggregation
  (groupBy siteStateCode + state region fold), `options.regions`, and the
  `filters.region` where-clause. The `byStateCode`/`states` queries were only
  used for region computation and are gone.
- `src/services/report.service.ts` — removed `region` from the enquiry
  select, the "Region" column, and the row mapping.

**Frontend:**
- `src/lib/settings.ts` — removed `StateRegionRow`, `loadStateRegions`,
  `updateStateRegion` (dead code — no consumers).
- `src/lib/reports.ts` — removed `region` from `Report.filters` and
  `regions` from `Report.options`.
- `src/lib/reportView.ts` — renamed `regionSentence` → `topStateSentence`
  (now uses only `siteState`, no region fallback); removed `suppressRegion`
  option from `buildInsights`; removed `region` from `KNOWN_COLUMNS`;
  removed `supportsRegion` and `filterByRegion`; removed `region` from
  `ReportSearchState`, `parseReportSearch`, `reportSearchParams`.
- `src/routes/app/reports.tsx` — removed the region filter dropdown, the
  region warning text, `regionFiltered` prop, `setRegion`, `regionOptions`,
  `regionSupported`, and all `state.region` references. The Reports screen
  now has only the category filter (where applicable) and search.

Verified by backend typecheck (clean) and frontend typecheck (only the 7
known pre-existing errors).

## 57. Unified crane matching logic across all screens

Every screen that matches cranes to a line item/RFQ now uses the same three
rules: exact crane type, capacity within the ±50 t best-fit band, and free for
the whole hire window. Previously the capacity band was already shared, but the
**availability** rule differed — Find cranes admitted dated-status cranes
(RESERVED, On hire, etc.) that free up by the start date, while Choose vendors
and Recommendations only admitted cranes currently `AVAILABLE`. This caused
different crane counts for the same line on different screens.

**The unified rule** (now in one place per surface):
1. Same crane type (`typeOfCraneCode`)
2. Capacity within ±50 t of required (`bestFitCapacityRange`)
3. Available in the hiring period: `AVAILABLE` now, **or** a dated status
   (`RESERVED`/`ON_RENT`/`UNDER_MAINTENANCE`/`NOT_AVAILABLE`) with
   `availableFrom <= start`, **and** no overlapping ACTIVE reservation

**Backend changes:**
- `src/services/candidate.service.ts` — `candidateWhere` status filter now
  matches discovery: AVAILABLE + all `AVAILABLE_FROM_STATUSES` with
  `availableFrom <= requiredStartDate` (was AVAILABLE-only when
  `availableOnly=true`). Removed the `capacityT >= required` fallback — the
  ±50 t band applies whenever a capacity is present. `availableInTime` now
  checks all dated statuses, not just RESERVED. Removed the unused
  `bestFitRange` from `CandidateQuery`. Simplified the TBC notice.
- `src/services/recommendation.service.ts` — removed `RECOMMENDED_STATUSES`
  (AVAILABLE-only); `applyBestFitRule` now relies on `availableInTime` +
  `withinBestFitCapacity`, matching the live query. Removed unused
  `CraneStatus` import.
- `src/services/quotation.service.ts` — "Quote another crane" `statusAllowed`
  now uses the shared `isFreeBy()` helper (was AVAILABLE + RESERVED only).

**Unchanged (already correct):**
- `src/services/discovery.service.ts` — Find cranes already used the unified
  rule (AVAILABLE + dated statuses free by window, ±50 t band).

Verified by backend typecheck (clean) and frontend typecheck (only the 7
known pre-existing errors).

## 58. Fixed Admin navbar dropdown not opening

The Admin dropdown in the top navigation never appeared when clicked. Root
cause: the `<nav>` element had `overflow-x-auto`, which in CSS also computes
`overflow-y: auto` — clipping the absolutely-positioned dropdown vertically.

**Fix** (`frontend/src/routes/app/layout.tsx`):
- The Admin dropdown menu is now rendered via `createPortal` to
  `document.body` with `position: fixed`, escaping the nav's overflow
  clipping entirely.
- The button captures its bounding rect on click to position the portal
  menu directly below it.
- The menu also closes on route change and on Escape key (previously only
  the drawer and account menu did).

Verified by frontend typecheck (only the 7 known pre-existing errors).

## 59. Salesforce inbound enquiries: detailed errors + correct HTTP statuses

The inbound Salesforce enquiry endpoint previously returned HTTP 200 even when
all opportunities failed validation, so Salesforce had no signal to retry. It
also returned only a flat error string with no field-level detail.

**Backend changes:**
- `src/services/salesforceInbound.service.ts` — `IngestResult` now carries a
  structured `errors[]` array (`{ field, message }`) alongside the summary
  `error` string. Validation collects **all** field errors before returning
  (state, city, crane types, required line fields: crane type, capacity, start
  date, end date), not just the first one. The catch block also wraps the
  error in the structured shape.
- `src/controllers/integration.controller.ts` — HTTP status now reflects the
  overall outcome so Salesforce knows whether to retry:
  - `201` — all opportunities created
  - `200` — all already existed (idempotent retry, no action needed)
  - `207 Multi-Status` — mixed: some created/existing, some failed
  - `400` — all failed validation
  The response body also includes a `summary: { total, created, existing,
  errors }` count block.

**Response shape:**
```json
{
  "results": [
    {
      "opportunityId": "006T100000y1drBIAQ",
      "status": "error",
      "errors": [
        { "field": "SM_ShippingState__c", "message": "Unknown state: XYZ" },
        { "field": "OpportunityLineItems[0].SM_Capacity_MT__c", "message": "Capacity is required" }
      ],
      "error": "SM_ShippingState__c: Unknown state: XYZ; ..."
    }
  ],
  "summary": { "total": 1, "created": 0, "existing": 0, "errors": 1 }
}
```

Verified by backend typecheck (clean).

## 60. Integration audit log: fill the gaps

Added audit coverage and a UI for the Salesforce/API integrations.

**Backend — audit entries for all inbound outcomes** (`salesforceInbound.service.ts`):
- `salesforce_ingestion` entity now records every outcome: `created`,
  `existing` (idempotent retry), `failed` (validation errors with the full
  `errors[]` array), and `error` (unexpected server errors).
- Previously only successful creations were audited; failures and retries
  were invisible.

**Backend — new query endpoint** (`settings.controller.ts` +
`settings.routes.ts`):
- `GET /api/settings/integration-audit?entity=...` — returns the latest 200
  audit entries for `salesforce_event`, `salesforce_ingestion`, and `api_key`
  entities (optionally filtered by one entity). Gated by `vendor:approve`.

**Frontend — audit log viewer** (in Settings → Integrations):
- New `IntegrationAuditLog` component (`integration-audit-log.tsx`) renders a
  table of audit entries: when, type, action (colour-coded badge), details,
  and actor. Auto-refreshes on demand.
- Added below the API keys table in the existing Integrations section.
- New `loadIntegrationAudit()` API function in `settings.ts`.

**Not changed:** per-call API key usage auditing. The DB already tracks
`lastUsedAt` and `requestCount` on each key — per-call audit entries would
flood the log. Key management actions (create/update/revoke) are audited.

Verified by backend and frontend typechecks (only the 7 known pre-existing
frontend errors).

## 61. Salesforce outbound: payload format matched to API spec + .env configured

Configured the outbound Salesforce integration with the client's Connected App
credentials and fixed the event payload to match their Apex REST API spec.

**`.env`** — added Salesforce config (enabled, client id/secret, login URL,
instance URL, events URL pointing to `/services/apexrest/cranes/v1/`).

**Payload mapping fixes** (`salesforce.service.ts`):
- `uniqueKey` — was just the crane code; now `{vendorCode}_{craneCode}`
  (e.g. `SGA_SGA-000002`), the external ID Salesforce uses for upserts.
- `state` — was the state code (`MH`); now the full state name (`Maharashtra`).
- `status` — kept as the internal status code (confirmed correct by client).
- `id` — kept as the database UUID (confirmed correct by client).

**Call sites** (`crane.service.ts`) — both `dispatchCraneEvent` calls now pass
`stateName` from the crane's state relation.

Verified by backend typecheck (clean).

## 62. Salesforce outbound: event-driven send instead of 2-minute interval

Changed the Salesforce crane event delivery from interval-based (background
job every 2 minutes) to event-driven (send immediately on crane
create/update). The background job remains as a fallback for retries when
Salesforce is unreachable.

**`salesforce.service.ts`:**
- Extracted `sendAndRecordEvent(event)` — sends one queued event and records
  the outcome (SENT / rescheduled / FAILED) with audit entries. Shared by
  both the immediate dispatch path and the background retry job.
- `dispatchCraneEvent` now calls `sendAndRecordEvent` right after queuing,
  so the event reaches Salesforce within milliseconds of the crane write.
  If the send fails, the event stays PENDING and the background job retries
  it with exponential backoff (1, 5, 15, 60, 240 min, max 5 attempts).
- `processOutboundQueue` (the 2-minute background job) now uses the same
  helper — it only picks up events still in PENDING status.

**Flow now:**
```
Crane created/updated
  → queue event in OutboundEvent table (audit: "queued")
  → send immediately to Salesforce (audit: "sent" or rescheduled)
  → background job retries only if the immediate send failed
```

Verified by backend typecheck (clean).

## 63. Salesforce outbound: batched event for bulk crane uploads

Bulk crane uploads previously dispatched one Salesforce event per crane
(50 cranes = 50 HTTP calls). Now all cranes from a bulk upload are sent in
**one batched event** with the vendor object at the top level and all cranes
in the `cranes` array — matching the Salesforce API spec.

**`salesforce.service.ts`:**
- Added `SalesforceCraneInput` interface (shared crane payload shape).
- Added `dispatchCraneBatch()` — queues and sends one event containing
  multiple cranes from the same vendor. The `craneId` on the OutboundEvent
  row is `null` for batches (the payload carries all crane IDs).

**`crane.service.ts`:**
- `createCrane()` accepts an optional `options?: { skipSalesforce?: boolean }`
  to suppress the individual Salesforce dispatch (used by bulk import).

**`bulkCrane.service.ts`:**
- Collects created crane IDs during the import loop, calling `createCrane`
  with `skipSalesforce: true`.
- After the loop, fetches the vendor and crane rows, then dispatches one
  `dispatchCraneBatch` with all imported cranes.

**Flow now:**
```
Bulk upload (N cranes)
  → createCrane() per row (skipSalesforce: true) — no individual events
  → after loop: fetch vendor + crane rows
  → dispatchCraneBatch() — ONE event with N cranes → Salesforce
```

Single crane create/update still dispatches individually as before.

Verified by backend typecheck (clean).

## 64. UAT deployment: added Salesforce + developer env vars to docker-compose

The UAT deployment uses Docker Compose with a single root `.env` file on the
server. Variables reach containers via the `environment:` section in
`docker-compose.yml`. Salesforce and developer variables were missing from
that section, so they would not have reached the backend container in UAT.

**`docker-compose.yml`** — added to the backend `environment:` section:
- `SALESFORCE_ENABLED`, `SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET`,
  `SALESFORCE_LOGIN_URL`, `SALESFORCE_INSTANCE_URL`, `SALESFORCE_EVENTS_URL`
- `DEVELOPER_EMAIL` (for the OTP-only developer account seeding)

**UAT `.env` setup on the server** (root `.env`, untracked by git):

```env
# Required (already in place from previous deploys)
DATABASE_URL=postgresql://...
JWT_SECRET=...
FIELD_ENCRYPTION_KEY=...
SMTP_HOST=...
SMTP_USER=...
SMTP_PASS=...

# Salesforce outbound integration
SALESFORCE_ENABLED=true
SALESFORCE_CLIENT_ID=...
SALESFORCE_CLIENT_SECRET=...
SALESFORCE_LOGIN_URL=https://sanghviglobal--uat.sandbox.my.salesforce.com
SALESFORCE_INSTANCE_URL=https://sanghviglobal--uat.sandbox.my.salesforce.com
SALESFORCE_EVENTS_URL=https://sanghviglobal--uat.sandbox.my.salesforce.com/services/apexrest/cranes/v1/

# Developer account (optional)
DEVELOPER_EMAIL=developer@yourcompany.com
```

**Frontend env**: only `VITE_GOOGLE_MAPS_BROWSER_KEY` and `VITE_GOOGLE_MAP_ID`
are needed (passed as build args). No frontend `.env` file is used in UAT.

## 65. Salesforce outbound: numeric eventId in JSON payload

The Salesforce Apex REST endpoint rejected our payload with
`Invalid JSON: For input string` because it expects `eventId` as a **number**,
not a UUID string. Changed eventId generation from `randomUUID()` to
`Date.now()` (numeric timestamp).

**`salesforce.service.ts`:**
- `SalesforceCraneEvent.eventId` changed from `string` to `number`.
- Event generation: `Date.now()` instead of `randomUUID()` (both single and
  batch dispatch paths).
- DB `eventId` column and audit `entityId` use `String(payload.eventId)`
  since those columns are String type. The JSON payload sent to Salesforce
  carries `eventId` as a number.

Verified by backend typecheck (clean).

## 66. Salesforce outbound: serial `id` from craneCode + vendorCode fallback

The Salesforce Apex endpoint rejected the payload because the crane `id`
field was a UUID string — it expects a **numeric serial number**. Also, the
top-level `vendor.vendorCode` was empty for vendors without a vendorCode,
producing a malformed `uniqueKey`.

**`salesforce.service.ts`:**
- `craneEventFields` now extracts the serial number from `craneCode`
  (`VCD-000022` → `id: 22`) instead of sending the database UUID.
- The crane code tag (`VCD`) is used as a fallback for `vendorCode` when the
  vendor has no vendorCode set — both in the top-level vendor object and in
  each crane's `uniqueKey`.
- No schema change needed: the serial number already exists in `craneCode`.

**Payload now:**
```json
{
  "id": 22,
  "craneCode": "VCD-000022",
  "uniqueKey": "VCD_VCD-000022",
  ...
}
```

Verified by backend typecheck (clean) and payload generation test.

## 67. Frontend base path: `/crossrental/` prefix for all routes

The UAT environment serves the app under `https://sandbox.sanghvimovers.com/crossrental/`.
All frontend routes, static assets, and API calls use the `/crossrental/` prefix.

**`vite.config.ts`** — `base: "/crossrental/"` (was already set). Added dev
proxy for `/crossrental/api` → backend `/api` (with rewrite).

**`src/router.tsx`** — added `basepath: "/crossrental"` to `createRouter`.
Changed raw `<a href>` tags to TanStack Router `<Link>` (which handles
basepath automatically).

**`src/lib/api.ts`** — default `BASE_URL` changed from `/api` to
`/crossrental/api`. `.env` and `.env.example` updated.

**`frontend/nginx.conf`** — rewritten for the base path:
- `/crossrental/api/*` → backend `/api/*` (prefix stripped via proxy_pass)
- `/crossrental/*` → rewrite strips `/crossrental` prefix, then `try_files`
  serves actual files (`/crossrental/assets/x.js` → `/assets/x.js`,
  `/crossrental/favicon.svg` → `/favicon.svg`) or falls back to `index.html`
  for SPA routes
- `/assets/*` and `/` → kept for root-level access
- No nginx redirects — the router handles basepath internally (prevents
  `ERR_TOO_MANY_REDIRECTS`)

**Hardcoded links fixed** (raw `<a>` tags don't get basepath):
- `router.tsx` — 2× `homeOf` links → `Link`, `/auth/login` → `/crossrental/auth/login`
- `guards.tsx` — `homeOf` link → `Link`
- `sign-in-card.tsx` — `homeOf` link → `Link`
- `sso.tsx` — `/auth/otp` → `/crossrental/auth/otp`
- `onboarding/start.tsx` — `/app` → `/crossrental/app`

**`src/lib/navigationHistory.ts`** — strips `/crossrental` prefix before
storing hrefs, so `Link` doesn't double-prefix on back navigation.

**Assets:** hardcoded image paths (`/images/...`, `/favicon.svg`) in
`brand-logo.tsx`, `crane-drive.tsx`, `landing.tsx`, `index.html` work because
the `location /` fallback serves them from the dist root. The
`/crossrental/` rewrite in nginx handles Vite-generated asset URLs.

Verified by frontend typecheck (only the 7 known pre-existing errors).

**`vite.config.ts`** — `base: "/crossrental/"` (was already set). Added dev
proxy for `/crossrental/api` → backend `/api` (with rewrite).

**`src/router.tsx`** — added `basepath: "/crossrental"` to `createRouter`.
Changed raw `<a href>` tags to TanStack Router `<Link>` (which handles
basepath automatically).

**`src/lib/api.ts`** — default `BASE_URL` changed from `/api` to
`/crossrental/api`. `.env` and `.env.example` updated.

**`frontend/nginx.conf`** — rewritten for the base path:
- `/crossrental/api/*` → backend `/api/*` (prefix stripped)
- `/crossrental/assets/*` → static assets
- `/crossrental/*` → SPA fallback (index.html)
- `/` → redirect to `/crossrental/`
- `/api/*` → kept for direct backend access

**Hardcoded links fixed** (raw `<a>` tags don't get basepath):
- `router.tsx` — 2× `homeOf` links → `Link`, `/auth/login` → `/crossrental/auth/login`
- `guards.tsx` — `homeOf` link → `Link`
- `sign-in-card.tsx` — `homeOf` link → `Link`
- `sso.tsx` — `/auth/otp` → `/crossrental/auth/otp`
- `onboarding/start.tsx` — `/app` → `/crossrental/app`

**`src/lib/navigationHistory.ts`** — strips `/crossrental` prefix before
storing hrefs, so `Link` doesn't double-prefix on back navigation.

**Redirect loop fix** — the initial nginx config had `location = /` returning
`302 /crossrental/`, which conflicted with the router's basepath redirects and
caused `ERR_TOO_MANY_REDIRECTS`. Removed the nginx redirect; the SPA is now
served at both `/` and `/crossrental/` via `try_files ... /index.html`, and
the router handles the basepath internally.

Verified by frontend typecheck (only the 7 known pre-existing errors).

## 68. Crane `availableFrom` now required for all statuses (Salesforce fix)

Salesforce was rejecting crane events with `"Required: availableFrom"` because
the payload sent `availableFrom: null` for cranes whose status didn't carry a
date (e.g. `AVAILABLE`, `MOBILIZATION_IN_PROGRESS`).

**Rule implemented:** every crane now has an `availableFrom` date.
- `AVAILABLE` → auto-set to today (UTC midnight) by the server; the frontend
  shows the field readonly with today's date.
- All other statuses (`NOT_AVAILABLE`, `RESERVED`, `UNDER_MAINTENANCE`,
  `ON_RENT`, `MOBILIZATION_IN_PROGRESS`, `DEMOBILIZATION_IN_PROGRESS`) →
  vendor must enter the date the crane becomes available (today or later).

**Backend changes:**
- `prisma/schema.prisma` — `Crane.availableFrom` changed from `DateTime?`
  to `DateTime` (required). Migration
  `20261228_require_available_from` backfills NULL → CURRENT_DATE then sets
  NOT NULL (deployed; all 65 existing cranes were AVAILABLE with null).
- `lib/craneStatus.ts` — `AVAILABLE_FROM_REQUIRED_STATUSES` now contains all
  statuses except `AVAILABLE`; `AVAILABLE_FROM_STATUSES` contains all 7.
  `craneFreeFrom` no longer returns `"unknown"`; `isFreeBy` and
  `statusReminder` take non-null `Date`.
- `services/crane.service.ts` — `resolveAvailableFrom` returns `Date`
  (non-null): auto-sets today for `AVAILABLE`, throws if missing for others.
  `CraneView.availableFrom` changed from `string | null` to `string`.
- `validation/craneFields.ts` — `statusDateRules` skips the required-check
  for `AVAILABLE` (auto-set), enforces it for all other statuses.
- `services/salesforce.service.ts` — `craneEventFields` and
  `SalesforceCraneInput` now take non-null `Date`; payload always includes
  `availableFrom` as `YYYY-MM-DD`.
- `services/craneProfile.service.ts`, `services/quotation.service.ts` —
  removed `"unknown"` free-from handling (no longer possible).
- `lib/seed.ts`, `services/reservations.service.ts` — pass a date instead of
  `null`.
- `lib/craneSheet.ts` — bulk-upload column help text updated.

**Frontend changes:**
- `lib/craneStatus.ts` — same status list updates as backend.
- `routes/app/crane-form.tsx` — "Available from" field always shown;
  readonly + auto-filled with today for `AVAILABLE`; required date picker
  for all other statuses. Form auto-fills today on create/duplicate when
  the default status is `AVAILABLE`.

**Verification:**
- `cd backend && npx tsc --noEmit -p .` — clean.
- `cd frontend && npx tsc --noEmit` — only the 7 known pre-existing errors.

## Verification

- `cd backend && npx tsc --noEmit -p .` — clean (¶68 availableFrom required).
- `cd frontend && npx tsc --noEmit` — clean apart from the known pre-existing errors in `reportView.ts`, `reports.tsx`, `access-section.tsx`, `retention-section.tsx`.

## 69. Salesforce inbound: re-push adds new line items to existing enquiry

Previously, a re-push of the same Salesforce Opportunity Id was treated as a
pure idempotent retry — the existing enquiry was returned and any new line
items in the payload were silently ignored.

**New behaviour:** when the same Opportunity Id arrives again, line items are
matched by their Salesforce line `Id` (`salesforceLineItemId`):
- Lines whose Id is already on the enquiry are **skipped**.
- Lines with a new Id are **created** on the existing enquiry with the next
  sequential `lineNo`.
- A pure retry (no new lines) returns `"existing"`; one with new lines
  returns `"updated"` with `added` / `skipped` counts.

**Files changed:**
- `services/salesforceInbound.service.ts` — `ingestOne` restructured: fetch
  existing enquiry with lines up front, validate + map lines once, then
  branch — add-new-lines (update) vs create-enquiry. `IngestResult` gains
  `"updated"` status and `added`/`skipped` fields. Audit action `"updated"`
  records added/skipped counts and added line Ids. `recomputeRollup` runs
  after lines are added.
- `controllers/integration.controller.ts` — HTTP status logic updated:
  201 = all created, 200 = all known (existing or updated), 207 = mixed,
  400 = all failed. Summary now includes `updated` count.

**Verification:** `cd backend && npx tsc --noEmit -p .` — clean.

## 70. Salesforce inbound: `Crane_Action__c` line-level create/delete directive

Salesforce can now send a `Crane_Action__c` field on each line item
(`"Create"` / `"create"` / `"Delete"` / `"delete"`, case-insensitive):

- **`delete` on an existing line** → the line is cancelled
  (`trailStatus: CANCELLED`, `cancelledAt` set, reason: *"Salesforce requested
  deletion (Crane_Action__c = delete)"*) via `advanceLine`.
- **`delete` on a new line** (enquiry doesn't have it yet) → skipped, nothing
  to delete.
- **`delete` on a brand-new enquiry** → the line is not created; if every line
  is marked delete, the opportunity returns an error.
- **`create` / absent** → current behaviour: add if new, skip if already
  present.

**Files changed:**
- `services/salesforceInbound.service.ts` — added `Crane_Action__c` to the
  line interface, `craneActionOf()` parser, delete handling in both the
  update path (cancels via `advanceLine`) and create path (filters out
  delete-flagged lines). `IngestResult` gains a `cancelled` count.

**Verification:** `cd backend && npx tsc --noEmit -p .` — clean.

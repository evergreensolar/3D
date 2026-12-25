# Answers to "PVERP x Evergreen Design Portal – Integration Guide" v1.0 (13 December 2026)

From the Evergreen design portal team, for PVERP's developers. Section numbers follow your guide.

## What the portal now calls on your side

| Your API | What the portal does |
|---|---|
| API 1 `GET /requests/{ref}` | Called with your design id each time a designer opens the request (kept in memory for 2 minutes, never stored). |
| API 1 `GET /requests?limit=1` | Called by the **Test connection** button on our ERP page. |
| API 2 `POST /webhook` | One event per step, in order, JSON, `Authorization: Bearer <your key>`, `Idempotency-Key: <eventId>`. Mapping in DESIGN-REQUEST-API.md A.8. |
| API 3 `POST /requests/{ref}/design` | Sent once the customer approves and the final files are made: multipart, `data` + `designFiles`. Details in DESIGN-REQUEST-API.md A.7. |

All four use the base URL entered on our ERP page (it can be changed there when your production host is live). Retries: 1 min, 5 min, 30 min, 2 h, 12 h, 24 h with the same `eventId`; `400`, `404` and `422` are not retried. Signing: by default only your key is sent; when "Also send our X-Signature" is ticked we sign JSON bodies over `"<ts>.<raw body>"` and multipart uploads and GETs over `"<ts>."`, as your section 2 asks.

## Section 8

1. **Event names.** Confirmed. We send `design.received`, `design.in_progress`, `design.sent_to_customer`, `design.customer_approved`, `design.customer_rejected` and `design.cancelled`. The final design goes by API 3, so we do not send `design.final_submitted`. Every event also carries `status` and `customerStatus`.

2. **Full status list.**
   - `status`: `RECEIVED`, `ROUTED_TO_HUMAN` (waiting for a designer), `AI_DRAFTING`, `WAITING_ENGINEER`, `AI_DRAFT_READY`, `DESIGN_IN_PROGRESS`, `DESIGN_HEAD_REVIEW`, `SENT_TO_CUSTOMER`, `REVISION` (customer asked for changes), `APPROVED`, `FINAL_READY` (final; files made and sent by API 3), `CANCELLED`.
   - `customerStatus`: `NOT_SENT`, `SENT`, `COMMENTS_PENDING`, `MEETING_BOOKED`, `APPROVED`.

3. **Customer link.** Sent as `customerLink` with every `design.sent_to_customer` (again for each new `designVersion`). `GET /api/erp/v1/design-requests/{id}` now also returns `customerLink` once the design has been sent. The link asks the customer for an OTP on their own mobile before it shows anything. It stays valid until our design team issues a new one.

4. **Duplicate protection on create.** Confirmed. Creating a request with an `erpSurveyId` we already have returns the existing request (`200`, same `designId`) instead of making a second one. A timeout followed by a retry is safe.

5. **Final design contents.** `eventId`, `designVersion`, `designTitle`, `remarks`, `summary` (capacity, panel count and model, inverter, structure, structure tables with their tiers, yearly generation, approval time, approver, approval record), `bom [{ name, quantity, unit }]`, and these links:
   - `designLink`: the approved-design page, with the 3D design, the approval video, the BOM and the survey details. It opens without sign-in or OTP.
   - `proposalPdfUrl`: the package PDF.
   - `approvalVideoUrl`: the approval video on that page.

   Uploaded as `designFiles`: the approved-design package PDF (approval, design, BOM, the site survey's written details), the design report PDF, the single-line diagram (SVG) and the BOM (CSV). The links do not expire; the page stops working if the request is cancelled.

6. **File hosts.** None needed for API 3, since the files are uploaded. The only links we send are on `design.evergreensolar.co.in` (`designLink`, `customerLink`). For API 1 we need from you: every host your photo, video and document links use (today `pverp.s3.ap-south-1.amazonaws.com` and your Cloudflare R2 host), and links valid for **at least 1 hour**. Today's 15-minute links break while a designer is still working on the page.

7. **Optional project id.** Confirmed. `erpProjectId` is optional and can be null.

8. **Open questions.** Designers do not ask you questions through the API today, so `openQuestions` is always `0`. If we add questions later, we will tell you before the field changes.

9. **Cancel and update.**
   - Cancel: `POST /api/erp/v1/design-requests/{id}/cancel` with `{ "reason": "…" }`.
   - Correct capacity, address, note or roof: send `POST /api/erp/v1/design-requests` again with the same `erpSurveyId` and the corrected body. Before the customer approves, the request is updated in place and keeps its `designId`. After approval it answers `409`.
   - A cancelled request can be re-opened the same way.

10. **Test environment.** We can issue a sandbox connection whose key starts with `evg_test_…`. Requests made with it are listed under that connection's name, separately from the live one, and can be cancelled at any time. DR-2026-000001 will be cancelled on our side.

11. **Key rotation.** After we issue a new signing secret, the previous one keeps working on your calls for 24 hours, so both sides can switch without downtime. We will tell you before changing a secret or the signature scheme. About 13 December: we have not yet confirmed the cause. The connection was being set up and tested on our side that day (test mode switched on and off, settings changed), and a newly issued secret replaced the old one at once. Either would explain it. Every refused call, with its reason, is now kept in our API log, so we can check any future rejection exactly. Please send us the times if it happens again.

## A second design request for a survey that already has one (December 2026)

Thank you for the clear write-up. Short answers; the details are in DESIGN-REQUEST-API.md A.9–A.13.

1. **DR-2026-000005 (survey D9B2F1CB).** A plain `POST /design-requests` for D9B2F1CB answers DR-2026-000005 on purpose: that is the retry protection, and it stays. To see where it stands, call `GET /api/erp/v1/design-requests/DR-2026-000005?include=history` (`status`, `currentOwner`, `history`). Then:
   - to keep working on it under the same id: `POST /api/erp/v1/design-requests/DR-2026-000005/reopen` with `{ "reason": "…" }`;
   - to get a new design id for the site instead: send your create body with `"replaces": "DR-2026-000005"`.
   If you would rather we reopen it from our side, tell us which of the two you want and we will do it.

2. **Reopen / new revision.** Both now exist:
   - `POST /design-requests/{designId}/reopen`, body `{ "reason": "…", "note": "…" }`: the same design id goes back to the designer. From `SENT_TO_CUSTOMER`, `APPROVED` or `FINAL_READY` it goes to `REVISION` and a new design version is made; the approved version and its approval record stay locked and unchanged. A cancelled one opens again where it stood. One that is open already is answered unchanged (`"reopened": false`).
   - `"replaces": "DR-…"` on `POST /design-requests`: a **new** design id for the same survey. The old one is closed (`CANCELLED`, reason "Replaced by DR-…", `design.cancelled` webhook with `replacedBy`), unless the customer had approved it, in which case it keeps its status and its approval. `GET` shows `replaces` / `replacedBy` on both. The design id must be one of yours and for the same `erpSurveyId`, else `422`.
   We did not add `"newRequest": true`: it cannot tell a retry from a second request, so a timed-out create could make two. `replaces` names the request it replaces, which keeps every retry safe.

3. **Suffixed survey ids (`D9B2F1CB-R1`).** Please do not send them. We would store `D9B2F1CB-R1` as a separate survey, and the portal would ask your site-survey endpoint for `D9B2F1CB-R1` wherever its URL uses `{erpSurveyId}`. Use `replaces` instead.

4. **Cancel, then create.** Cancel works as before (`POST /design-requests/{designId}/cancel`), but a create after it still answers the cancelled request and opens it again (same design id). For a new design id, use `replaces`.

5. **Retry protection.** Kept everywhere:
   - the same create sent twice answers the existing request (`200`), as today, also when two arrive at the same moment;
   - a `replaces` create sent twice answers the request it already made (`200`, same new design id);
   - `Idempotency-Key` is now accepted on create, reopen and cancel: the same key and body within 24 hours gets the first answer again (same status and body, header `Idempotent-Replayed: true`); the same key with another body gets `422 "Idempotency-Key reused with a different body"`. It is optional.

6. **Your site-survey endpoint.** A request made with `replaces` has a **new design id**, and the portal reads the survey with it: `GET {base URL}/api/external/evergreen-design/requests/{new designId}`. Please make sure your endpoint answers the survey for the new design id too (save every design id we answer against the survey). If you would rather look surveys up by your own id, give our admin a Site-survey URL with `{erpSurveyId}` in it; every request of the survey then reads the same address.

7. **Webhook events.** No new event names. A reopen sends the event of the new status (`design.customer_rejected` for `REVISION`, `design.received` or `design.in_progress` for a reopened cancelled one) with `"reopened": true` and your `reason`. Events of a replaced or replacing request carry `replacedBy` / `replaces`.

## Many requests for one survey: which one to make the project from (December 2026)

You told us that one survey now has five design requests (the original and four re-applies with `replaces`), and that project creation in PVERP stops because it cannot tell which one counts. Short answer: **the newest one counts, and every answer and webhook now says which it is.** Details in DESIGN-REQUEST-API.md A.13.

1. **Two new fields, everywhere.** `GET /design-requests/{designId}`, the lists (`GET /design-requests`, `GET /surveys?updatedSince=`), the answers of create / reopen / cancel (their `409` refusals too), `GET …/deliverables`, and every webhook (progress events, the approved design's `data`, `survey.status_changed`, `design.final_ready`) now carry:
   - `"current": { "designId", "status", "customerStatus", "designVersion" }`: the request that counts for the survey (the newest in the `replaces` chain);
   - `"superseded": true | false`: `true` when this request was replaced.
   Nothing else changed; no field was renamed or removed.

2. **The rule.** For one survey / enquiry, use the request whose `superseded` is `false` (`current.designId`). Ignore superseded ones; never create a project from them. Create the project when `current.status` is `APPROVED` or `FINAL_READY`.

3. **Your survey with five requests.** `GET` on any of the four older design ids (or on your survey id) now answers `current.designId` = the newest request, `current.status` = `APPROVED`. The four older ones stay `CANCELLED` ("Replaced by …"), each with `"superseded": true`.

4. **Why we do not mark the older requests approved.** The customer approved one design, on one request, with an OTP and a video. Marking the other four approved would put an approval on record that the customer never gave, and would still leave PVERP with five "approved" requests to choose from. `current` / `superseded` answer the question directly instead.

5. **If an event went missing.** Our admin can now press **Send the current status to the ERP again** on any request of the survey: the current request's event (`design.customer_approved` for an approved one) is sent again, built the same way, with a new `eventId` and `"resent": true`. Tell us the survey id and we will do it. You can also call `GET /design-requests/{your survey id}` at any time.

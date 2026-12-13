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

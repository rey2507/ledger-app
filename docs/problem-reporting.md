# Problem reporting

Stage 1 is the backend only. There is no reporting UI, no list, and no status
change.

## Endpoint

`POST /api/support/reports` creates one report.

Body: `screen`, `category`, `message`, optional `appVersion` and `locale`.

Success is `201 { ok: true, reportId }` and is sent only after the report and its
audit row are committed. Failure is one short code: `401`, `403`, `413`, `422`,
`429`, `500`. Every response is `no-store`.

Identity is taken from the session cookie. `businessId`, `userId`, `reportId` and
`status` in the body are ignored.

## Daily limit — decision

**The limit is five reports per user in a fixed 24-hour window, counted from the
first attempt.** It is not a calendar day in the business timezone. The window
is stored in `auth_throttle` and moved by one atomic upsert.

Reasons:

- Every other limit in the product is a fixed window in seconds (OTP sends,
  Truecaller start, SMS register, login attempts). None resets at midnight.
- A midnight reset lets a user send five reports at 23:59 and five more at
  00:01. A fixed window cannot be gamed by the clock.
- A user can belong to more than one business, each with its own timezone. A
  per-user calendar day has no single correct midnight.
- A calendar day needs a timezone lookup on every submission, and a daylight
  saving rule that no other limiter has.
- `retry-after` gives the exact wait, so the behaviour is visible to the client.

A rejected request still spends its slot only if the insert is attempted. A
validation error is rejected before the counter moves.

Do not change this to a calendar day without:

1. stating which timezone applies to a user with two businesses;
2. defining the daylight saving boundary;
3. accepting that a user can report ten times in two minutes across midnight;
4. updating `qa/problem-report-tests.cjs` and this note.

## Audit

Each report writes one `audit_events` row: `entity_type = 'problem_report'`,
`entity_id = report_id`, and a detail of screen, category and status only. The
message is never copied into the audit trail.

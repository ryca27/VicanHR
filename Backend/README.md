# VicanHR backend

Django serves the API, Gunicorn runs Django, and PostgreSQL 17 stores local development data. The API handles attendance, payroll drafts, finalization, and employee ledgers. Angular renders payroll review and payslips.

## Source layout

- `attendance/api.py` and `attendance/importer.py` handle attendance inputs and cutoff snapshots.
- `attendance/workbooks/api.py` exposes payroll workbook upload and preview. `attendance/workbooks/service.py` parses, matches, and merges saved expense and allowance items.
- `attendance/payroll_api.py` handles drafts and reconciliation. `native_staff.py`, `staff_payroll.py`, and `statutory.py` contain the calculation rules.
- `attendance/payroll_ledger.py` posts and reverses payroll entries. `payroll_ledger_api.py` handles the corresponding HTTP endpoints.

Run `python manage.py test attendance todo` from `Backend/` with the backend dependencies installed.

## First run on macOS

Run the commands below in the **Backend** directory. From the repository root, enter it with `cd Backend`. The Docker image supplies Python and the packages in `requirements.txt`.

1. On a new Mac, install [Homebrew](https://brew.sh/) and follow its shell setup instructions. Then install the local container tools. This step is already complete on the Mac used to set up this repository.

   ```sh
   brew install colima docker docker-compose
   ```

2. Start Colima, which runs Docker on the Mac, then build and start both services.

   ```sh
   colima start
   docker-compose up --build -d
   ```

   The first run downloads a Linux VM and container images. Compose waits for PostgreSQL to become healthy, applies the Django migrations, and starts the API on port 8080.

3. Check the services and query the API.

   ```sh
   docker-compose ps
   curl -fsS -H 'Accept: application/json' http://localhost:8080/api/tasks/
   ```

   A fresh database returns `[]`. You can also open the [tasks API](http://localhost:8080/api/tasks/) in a browser.

## Shared development access

Compose publishes Django on the host's loopback interface. A teammate running Angular on a separate machine can reach the same Django instance and PostgreSQL records through the [SSH tunnel setup](../Frontend/README.md#use-a-shared-development-backend). For a separate development database, start this Compose stack on each machine.

## Everyday commands

| Task | Command from Backend |
| --- | --- |
| Start after a reboot | Run `colima start`, then `docker-compose up -d` |
| Apply source or dependency changes | `docker-compose up --build -d` |
| Follow API and database logs | `docker-compose logs -f api db` (Ctrl-C exits the log view) |
| Check Django configuration | `docker-compose exec api python manage.py check` |
| Run the backend tests | `docker-compose exec api python manage.py test` |
| Check applied migrations | `docker-compose exec api python manage.py showmigrations` |
| Open a PostgreSQL session | `docker-compose exec db psql -U vican -d vican` |
| Stop the services | `docker-compose stop` |
| Shut down the local Docker VM | `colima stop` |

The API image contains a copy of the source. Rebuild after edits and include any new Django app directories in the Dockerfile. Compose stores PostgreSQL data in the named volume `payroll_db`. Stopping services preserves data. Removing the volume with `down -v` deletes the local database. The repository's SQLite file belongs to a separate development configuration.

If Docker reports it cannot connect to the daemon, run `colima status` and start Colima. If port 8080 is already occupied, change the host side of the port mapping in `compose.yaml`, run `docker-compose up -d`, and use the new port in the verification URL.

## Planned Google Cloud test environment

Local development incurs no Google Cloud charges. Cloud deployment requires access to a client-owned, billing-enabled project. The following steps describe the proposed deployment. The local setup has been verified and the cloud deployment is pending.

1. Obtain the project ID and deployment permissions from the client administrator. Agree on a region, monthly test budget, and alert recipients. Singapore (`asia-southeast1`) is the proposed region. Include database compute, storage, and backups in the estimate.
2. Build the backend container for Linux AMD64 using the Backend directory as the build context and push it to Artifact Registry. Use a private Cloud Run service for testing.
3. Provision Cloud SQL for PostgreSQL in the chosen region. Create the application database and database user. Grant the Cloud Run service account Cloud SQL Client access and access to its required secrets.
4. Attach the Cloud SQL instance to the Cloud Run service. Configure the variables below for the service and its migration job.
5. Run `python manage.py migrate` in a Cloud Run job using the same image, database connection, credentials, and service account. Verify the job succeeds before sending traffic to the new revision. Local Compose runs migrations automatically. The production image starts Gunicorn directly.
6. Verify the tasks endpoint with authenticated access. Before using real payroll records, configure and test database recovery, restrict payroll access, and use private object storage for uploads. Test payroll generation against a de-identified approved cutoff once that feature is implemented.

| Variable | Cloud setting |
| --- | --- |
| DJANGO_DEBUG | `false` |
| DJANGO_SECRET_KEY | A generated secret supplied through Secret Manager |
| DJANGO_ALLOWED_HOSTS | Approved API hostnames, comma-separated without spaces or URL schemes |
| POSTGRES_DB, POSTGRES_USER | Application database name and database user |
| POSTGRES_PASSWORD | Database user's password supplied through Secret Manager |
| POSTGRES_HOST | For the attached Cloud SQL Unix socket, `/cloudsql/PROJECT:REGION:INSTANCE` |
| POSTGRES_PORT | Defaults to `5432` |

For deployment details, see [Cloud Run connections to PostgreSQL](https://cloud.google.com/sql/docs/postgres/connect-run) and [Cloud SQL pricing](https://cloud.google.com/sql/pricing).

## Upload an attendance summary

Rebuild with `docker-compose up --build -d` to install the workbook reader and apply the attendance migration. For first-time local access, create an administrator with `docker-compose exec api python manage.py createsuperuser`. Open [Import attendance](http://localhost:8080/attendance/upload/), assign the admin or finance application role before signing in, and select the Excel workbook containing the SUMMARY worksheet. The uploader requires the admin or finance application role.

Each import saves the evaluated worksheet values and employee rows together. Reuploading the identical file returns the existing import. A revised workbook for the same branch and period updates matching employee rows and adds new employees. Omitted employees retain their saved hours. Name matching ignores case and extra spaces, with employee numbers distinguishing namesakes. Each distinct workbook is retained as an import record. Repeating an older identical file leaves the current cutoff intact. Save the workbook in Excel after recalculation so formula results are available.

### Multipart attendance uploads

Both upload types use `POST /api/attendance/` with an admin or finance session and a CSRF token. Send the original Summary CSV or XLSX file in `FormData`.

| Upload type | Multipart fields |
| --- | --- |
| Base attendance | `file` |
| Attendance adjustment | `file`, `type=attendance_adjustment`, `cutoffId` (the saved cutoff receiving the adjustment) |

A base upload uses the detachment and period from the file. An adjustment file must use the destination cutoff’s detachment and a different source period. A corrected adjustment for the same source period replaces its previous contribution. Both uploads return `cutoffId`, `status`, `employeeCount`, and `warnings`. A new save returns 201. An update or identical retry returns 200.

### Frontend JSON upload

POST JSON to `/api/attendance/` with `period`, `detachment`, and an `employees` array. Send the parsed summary branch as the top-level detachment. Each row requires employeeName, detachment (string or null), and the nine camelCase hour fields from the attendance record. employeeNo is an optional string. A null row detachment uses the cutoff scope. A supplied row detachment must match that scope. Null hours are stored as unknown. A revision replaces the complete matching employee row.

Authenticate with an admin or finance account. Session-authenticated browser requests require the session cookie and CSRF token. The response contains cutoffId, status, and employeeCount. New cutoffs return 201, updates and exact retries return 200, and invalid submissions return 400.

## Sample accounts and login API

From Backend, run `docker-compose exec api python manage.py setup_demo_users` to create the local sample users and roles. New accounts require a password. Set each password interactively:

```sh
docker-compose exec api python manage.py changepassword rctabernilla
docker-compose exec api python manage.py changepassword kteruel
docker-compose exec api python manage.py changepassword leviernes
```

The initial assignments are rctabernilla (finance), kteruel (admin), and leviernes (hr). Only admin and finance may submit attendance. The admin application role grants no Django superuser privileges.

For a browser session, GET `/api/auth/csrf/`, then POST `{"username":"kteruel","password":"…","rememberMe":false}` to `/api/auth/login/` with the returned token in `X-CSRFToken`. Send cookies on both requests (Angular `withCredentials: true`). A successful login returns username, roles, and a refreshed csrfToken. Send that token and the session cookie when posting to `/api/attendance/`. Use the same hostname for Angular and Django during local testing.

## SMCO payroll draft

Admin and finance can POST multipart form data to `/api/payroll/drafts/` with two Excel files in the fields `register` and `deductions`. Use the same login and CSRF flow as attendance uploads. GET `/api/payroll/drafts/<draftId>/` retrieves the saved results. Retrying with the same files returns the existing draft.

The calculator reproduces the register's formulas using its hours, rates, manual earnings and deductions. It matches external deductions by normalized employee name within the submitted workbook pair. It returns calculated gross pay, deductions, and net pay with the reference register amounts and differences. Values are calculated with decimals and reported to cents. The SSS amounts come from saved Excel values because the rate table is external. This draft is for reconciliation and uses the payroll register's roster and cutoff. It requires a verified employee mapping before it can use hours from a saved attendance cutoff.

Both draft responses include a `summary` with `employeeCount`, `rowsWithDifferences`, and `rowsWithoutDeductionMatch`. The `calculatedTotals`, `registerTotals`, and `totalDifferences` objects each contain `grossPay`, `totalDeductions`, and `netPay` as two-decimal strings. Totals sum displayed row amounts. Row and total differences subtract the register amount from the calculated amount. Offsetting differences can leave a zero total while individual rows still need review.

Use `employees[].differences` for row comparisons, `employees[].deductionsMatched` to identify missing deductions overrides, and `warnings` for workbook-wide review notes. Older drafts receive the same summary and cent-rounded comparisons when retrieved. See the [frontend handoff](../vicanhr-frontend-handoff.html) for integration and sample acceptance checks.

Each draft employee also has an `issues` array. Each issue has a `code`, `reason`, and recommended `action`. The `register_difference` issue includes a `fields` array naming the affected amounts. A `deductions_match_missing` issue asks the reviewer to verify the workbook match and confirm the deduction source.


### Staff payroll draft

Choose **Staff payroll** in the Payroll draft uploader and select five Excel workbooks. The same
`POST /api/payroll/drafts/` endpoint takes `register`, `deductions`, `staffDtr`, `staffAllowances`,
and `employeeProfiles` as multipart file fields. It detects the staff register from its headers.
The draft is available at `GET /api/payroll/drafts/<draftId>/` and in Payroll drafts. A draft linked to a saved cutoff also appears in that cutoff’s Gross Pay, Total Deductions, and Net Pay columns. Correction rows are combined by matched employee. The cutoff displays the two source periods and flags unavailable amounts.

The staff engine recalculates basic pay, overtime, night differential, the register's PhilHealth
formula, lateness, gross pay, both groups of deductions, and net pay. It preserves explicit
register overrides and uses saved SSS, Pag-IBIG, withholding, and special holiday premium inputs.
The DTR SUMMARY matches register names to employee IDs. Deductions and allowance tabs match by ID,
and effective employee profiles supply the employee type, site, pay basis, tax treatment and rate
for review. The register stays the calculation basis for this reconciliation draft.

The response adds `payrollLayout: "staff"`, `dtrPeriod`, source review issues and named pay
components. When an SSS lookup is unavailable, the affected deduction and net pay totals are
`null` and `summary.rowsWithoutComparableAmounts` reports the affected counts. Confirm the cutoff,
profile overrides and source discrepancies before using the draft for payment.

For an employee-type calculation on either register, attach **Approved statutory inputs** as
a JSON file in the uploader. Use the statutory input format below. For the staff layout, use
one statutory entry per matched employee. The entry's register row receives that employee's
combined contributions and withholding, including earnings from any correction rows.
The employee type must match the effective daily profile. Earnings and expense rules still
follow the selected workbook layout. A mechanic profile can use the shared statutory rules;
a separate mechanic earnings formula requires its own approved workbook or rules.

### Payroll testing

Open **Payroll testing** at `/payroll/testing` to run the demo cutoff and payslips, view the
fictional ledger and 13th-month report, or open the same upload modal as live payroll.
Attendance and adjustment uploads in testing preview the selected files without saving attendance. It uses the same workbook
calculations as regular payroll. Test uploads use multipart `isTest=true` and have separate
draft IDs. They stay available for review and cannot post to the live payroll ledger.

The dashboard requests `GET /api/payroll/drafts/?scope=live` and lists generated live payroll across draft and finalized statuses. Saved cutoffs without a generated run appear as Inputs saved or Attendance saved. **Payroll drafts** opens the review list. The live dashboard links each period to one cutoff view across detachments. The attendance index returns `attendanceRows` per source, counting saved base DTR rows before attendance adjustments.
The testing dashboard requests `?scope=testing`, which includes entries previously labeled
`(fictional ledger test)`. If an older sample upload lacks that label, it remains a regular
draft. Use the testing uploader for future samples.

### Upload formats and worksheet preview

| Document type | Workbook format |
| --- | --- |
| Attendance | Summary CSV or Excel workbook with a `SUMMARY` sheet and the standard DTR columns |
| Attendance Adjustment | Same Summary format, with a different source period and a matching cutoff branch |
| Expense | Staff Excel deductions by worksheet, or the original six-tab SMCO deductions workbook |
| Allowance | Staff Excel allowances, refunds and adjustments by worksheet |

Each staff expense or allowance worksheet uses the same headers in row 1: `Employee ID`,
`Employee Name`, and `Amount`. The worksheet title becomes the item label. Titles containing
Refund or Adjustment are classified as adjustments. Signed amounts are allowed. The SMCO
workbook keeps its original sheet-specific headers and loan columns.

The document picker sends a multipart file and `documentType` (`expenses` or `allowances`)
to `POST /api/payroll/workbooks/preview/`. It validates the same sheets as draft creation, shows
every worksheet with its category and number of nonzero amounts, and detects the register
layout used by the expense workbook. Validate reports results for every selected file. Upload checks whether the files can be saved together and opens an upload preview. Choose Calculate payroll to open the draft with the validated workbooks attached, or return to the dashboard. A staff draft can carry one Excel DTR alongside its expense and allowance workbooks.

To save expenses or allowances separately, select the workbook, click Validate and Upload,
choose a saved payroll cutoff, and click **Save to cutoff**. Open **Expenses and allowances** from the saved cutoff on the Payroll dashboard to see each matched employee and amount. IDs take priority. A unique name can match when an ID is missing. Conflicting IDs and ambiguous names stay in Needs review. A live batch can also include a matching DTR or attendance adjustments. Save files to cutoff applies the batch together. Testing saves only test expense and allowance files, and previews attendance. Multiple uploads of the same file type merge by employee and item. New rows are added, rows omitted from a later file are retained, and a later value replaces the same employee/item combination. Exact retries do not create duplicate records. Testing uses separate
workbook records.

The upload preview saves files through `POST /api/payroll/cutoffs/<id>/workbooks/` with
`expenses` and/or `allowances` multipart file fields. The attendance list includes current
`payrollWorkbooks` metadata. Read matched and unmatched items with `GET /api/payroll/cutoffs/<id>/workbooks/`. Choose **Use saved cutoff workbooks** in Payroll draft to
reuse the deductions or staff allowances. Uploaded replacements take precedence for the
calculation. Existing calculated drafts retain their saved results.

The cutoff roster comes from base DTR uploads and attendance adjustments. A new staff member
in an adjustment appears in the cutoff even without a base DTR row. Deductions, allowances,
and monetary adjustments match employees by ID or by a unique name where the ID is missing.
Ambiguous and conflicting matches go to Needs review.

Use the cutoff's **Set payroll status** control to protect selected rows. Payroll Ready freezes
effective attendance and matched items. New uploads are still kept as source records. Moving the
employee to **For Approval** or **Needs Attention** makes those updates available again. This
status is separate from the payroll ledger's finalization and payslip workflow.
`PATCH /api/attendance/<cutoffId>/` takes `status` and `employees` with `employeeNo` and `employeeName`.

### Payroll item breakdown

Open Payroll drafts from the dashboard to select a draft and view its breakdown. The draft detail shows calculated
earnings, allowances, refunds, expenses, statutory deductions, and applicable loan lines in
both register layouts. New staff drafts capture the individual deductions and allowances/refunds
worksheet amounts, including amounts pending an employee match. Re-upload older staff workbooks
to capture these source amounts.

Any payroll draft can also accept a multipart `payrollItems` Excel file with one worksheet
and the following headers. Use the Excel row number from the payroll register to attach each
item to the intended row, including when the same employee appears at multiple sites.

| Register Row | Category | Description | Amount |
| --- | --- | --- | --- |
| 11 | Expense | Safety equipment | 100.00 |
| 11 | Allowance | Transport allowance | 75.00 |
| 11 | Adjustment | Prior cutoff correction | -12.50 |

Use Expense, Allowance or Adjustment and enter any applicable description. Signed amounts are
supported. The draft retains these amounts in Workbook items for review. Calculated pay continues
to use the draft's register and applicable payroll rules.

### Compare a payroll draft with a saved cutoff

Call `GET /api/payroll/drafts/<draftId>/attendance/<cutoffId>/` using an admin or finance session. Send no body. The response includes both periods, the cutoff detachment, register rows in `rows`, and saved attendance rows in `attendanceRows`. Check that both periods refer to the intended cutoff.

- The preview matches employee ID to attendance employee number when available. When an ID is missing, it compares names after trimming, collapsing whitespace, and ignoring case. Multiple candidates or competing claims are `ambiguous`. Rows with a known different assignment are `different_detachment`. Candidate numbers are one-based positions in `attendanceRows`.
- Matched rows show effective attendance regular hours, including saved adjustments, and the register’s column E hours. `regularHoursDifference` is attendance minus register as a decimal string. A missing value makes the difference null. Drafts saved before this feature may have no stored register hours. An identical upload keeps returning the existing draft.
- The preview leaves attendance, drafts, and finalization untouched. Verify unmatched or ambiguous rows before using the comparison for review.

### Attendance source checks

Send a DTR workbook with a Summary tab or a comma-delimited Summary CSV as multipart `file` to `POST /api/attendance/preview/`. The response contains parsed employee rows and warnings. Send the same file to `POST /api/attendance/` to repeat the checks and save.

Missing employee numbers and unavailable source totals are warnings. For each available source total, discrepancies up to 0.01 hours are warnings and larger discrepancies block the upload. Rows with all zero hours are skipped. Unnamed rows with nonzero hours are skipped with a worksheet-row warning. A total that reconciles when those skipped hours are included produces a warning and reports the imported total. Invalid or missing hours on employee rows, duplicate or ambiguous rows, and unexplained total discrepancies block the upload. Excel imports use the workbook’s saved formula results. Recalculate and save the workbook before importing if formulas are stale or missing results.

Numeric attendance and payroll cells use a decimal point. Grouped commas or spaces and a single `₱` or `PHP` marker are accepted. Payroll accounting parentheses preserve the negative sign. Attendance hours must be nonnegative. Ambiguous separators, percentage text, and other currency markers are rejected. Employee IDs are kept as identifiers.

For an attendance adjustment, include multipart fields `type=attendance_adjustment` and `cutoffId`. The Summary must use the target cutoff’s branch and a different source period. All employees must match existing rows uniquely. One adjustment per source period contributes to a cutoff at a time. A corrected file for that period replaces the previous adjustment.

### Philippine statutory payroll drafts

For a draft that calculates government deductions, add the optional multipart text field `statutoryInputs` to `POST /api/payroll/drafts/`. Send a JSON object alongside the `register` and `deductions` workbooks. Requests with just the two workbooks continue using the register reconciliation mode. The new mode covers regular Philippine private-sector employees on semi-monthly and monthly payrolls using the verified 2025–2026 contribution schedules. Special coverage arrangements and older backpay periods require their own verified schedules.

Example with fictional inputs:

```json
{
  "payDate": "2026-11-30",
  "contributionMonth": "2026-11-01",
  "payFrequency": "semi_monthly",
  "contributionShareThroughCutoff": "1",
  "taxExemptEmployeeTypes": ["security_guard"],
  "employees": [{
    "registerRow": 8,
    "employeeName": "Fictional, Employee",
    "employeeType": "staff",
    "minimumDailyWage": "755.00",
    "wageOrder": "NCR-28",
    "minimumWageEarnerConfirmed": false,
    "sssMonthlyRemuneration": "34400.00",
    "philhealthMonthlyBasicSalary": "30000.00",
    "pagibigMonthlyFundSalary": "30000.00",
    "alreadyDeducted": {"sss": "0", "philhealth": "0", "pagibig": "0"},
    "otherTaxableRegularPay": "0",
    "otherTaxableSupplementaryPay": "0",
    "withholdingMethod": "periodic"
  }]
}
```

Supply a matching register row and employee name for every employee. Choose `security_guard`, `staff`, `driver`, `mechanic`, or `other`. The draft applies zero withholding first for any employee type listed in `taxExemptEmployeeTypes`, even if pay or overtime would result in BIR withholding. The list defaults to `["security_guard"]`. Pass `[]` to use BIR treatment for all types. The response records applied treatment and withholding separately from `birComparison`. A conflicting or unavailable comparison raises a draft review issue. The override records the client's draft policy and does not establish a statutory exemption.

For employees outside the exempt list, supply the wage order and daily minimum applicable to the employee's site, sector, and date. Payroll must confirm minimum-wage eligibility where applicable. Above-minimum employees use standard withholding. For the `other` type, supply `otherTaxTreatment` as `standard` or `minimum_wage` for the BIR calculation. The same inputs can be used to generate an informational BIR comparison for exempt types.

Use independently approved monthly bases for SSS, PhilHealth and Pag-IBIG. The contribution share through the cutoff is `0`, `0.5`, or `1`. Subtract contributions already withheld in the same month from the amount due through this cutoff. The monthly schedule requires `1`. The result separates employee deductions and monthly employer liabilities, including employer-only EC.

For a staff register, set `contributionsOnly` to `true` to recalculate SSS, PhilHealth, and Pag-IBIG while retaining the register withholding on each row. Supply one matching statutory profile per employee, including all three approved monthly bases and amounts already withheld that month. Omit the wage order, tax treatment, other taxable pay, and withholding method and history in this mode.

For standard withholding, the register supplies basic pay and regular overtime. Include any other approved taxable regular and supplementary items in their own fields, or explicitly send zero. Provide the BIR method appropriate to the employee's history. `cumulative` requires `withholdingHistory` with `taxablePay`, `taxWithheld`, and `periodsIncludingCurrent`. `annual` requires the first two fields and is for year-end or final-pay review. Prior totals exclude the current pay period and include applicable previous-employer amounts. Where ordinary period payroll requires the cumulative method because of the amounts involved, the endpoint asks for the approved history. When employee-type exemption takes precedence, it instead marks the BIR comparison as unavailable until the history is supplied. Use the same cumulative method for the remainder of the year where required. The API returns a signed negative withholding amount when annual reconciliation produces a refund.

See [BIR rules on compensation withholding](https://bir-cdn.bir.gov.ph/local/pdf/RR%20No.%2011-2018.pdf), [BIR Annex E withholding tables](https://bir-cdn.bir.gov.ph/local/pdf/Annex%20E%20RR%2011-2018.pdf), [BIR annual income tax rates](https://www.bir.gov.ph/income-tax), [SSS Circular 2024-006](https://www.sss.gov.ph/wp-content/uploads/2024/12/CI-2024-006-Publication.pdf), [PhilHealth premium guidance](https://www.philhealth.gov.ph/advisories/2025/PA2025-0002.pdf), [Pag-IBIG Circular 460](https://dmw.gov.ph/archives/v1/resources/dsms/DMW/ISN-EXT/2025/DMW-ADVISORY-37-2025.pdf), and [NWPC regional wage orders](https://nwpc.dole.gov.ph/summary-of-current-regional-daily-minimum-wage-rates-non-agriculture-agriculture-and-other-wage-categories/).

### Calculate staff payroll from a saved cutoff

In Payroll draft, choose **Calculate staff payroll from saved cutoff**, select a cutoff, and attach the approved staff inputs JSON. The same multipart POST to `/api/payroll/drafts/` takes `sourceCutoffId` and `staffCalculationInputs`. The [example](../Frontend/public/staff-payroll-inputs.example.json) uses fictional data. Include one profile per saved DTR employee with matching ID and name. This mode uses the staff daily-rate policy with an eight-hour day. Use the detachment workflow for employees covered by a different pay policy.

Supply the employee's approved daily rate, wage order and tax treatment, monthly bases for each contribution, and employee shares already withheld in that month. Set the applicable pay frequency, contribution share through the cutoff, and withholding method. For cumulative or annual withholding, include the required prior taxable pay and withholding history. The two other-taxable-pay fields cover the taxable portions of uploaded allowances and any additional premiums outside automatically calculated overtime, night differential, and holiday premiums. Use explicit zero when none applies.

The calculation uses saved DTR and attendance adjustments, plus the effective expense and allowance items saved to that cutoff. For worked-day-off or breaktime hours, enter the approved amount as `approvedPremiums.workedDayOffPay` or `breaktimePay` respectively. An approved zero is supported. Resolve unmatched items and employee IDs before calculation. The completed payroll register and its formula results are optional sources used only by the separate workbook workflow.

For holiday attendance, supply a `holidayWork` record per employee and date with `date`, `classification`, `approvalReference`, `restDay`, `regularHours`, `overtimeHours`, and `regularHoursIncludedInBasic`. Supported classifications are `regular`, `special_non_working`, `special_working`, and `company_working`. Confirm the classification against the applicable declaration or company approval. The total hours must reconcile to the saved DTR. Use `attendanceBucket` with `legal` or `special` when the approved classification differs from the source column. Optional approved multipliers must meet the minimum for the day. Payroll credits only the regular wage already included in basic pay and calculates overtime separately. [DOLE 2026 holiday pay rules](https://www.dole.gov.ph/php_assets/uploads/2025/09/Labor-Advisory-No.-12-25-Payment-of-Wages-for-the-Regular-Holidays-Special-Non-Working-Days-and-Special-Working-Day-for-the-Year-2026.pdf)

The worksheet formulas used for staff payroll convert daily rate to hourly rate by dividing by eight. Ordinary overtime uses 1.25 times hourly rate, legal holiday overtime 2.60, special holiday overtime 1.69, and night differential 0.10 for the differential alone. For an approved manual register exception, supply `approvedPayOverrides.basicPay`, `regularOvertimeRate`, or `nightDifferentialRate`. Enter `lateOrUndertimeMinutes` for approved minutes that are not already reflected in attendance or saved deductions. Payroll uses daily rate divided by eight and by 60, multiplied by the approved minutes.

### Multiple detachments and expense allocation

For one or more employee assignments, add the optional multipart JSON text field `detachmentInputs` to `POST /api/payroll/drafts/`. Supply an entry in `rows` for every register row. The register must have a separate row for each employee, detachment, and applicable rate segment. Entries use:

| Field | Meaning |
|---|---|
| `registerRow`, `employeeName` | Row number and matching name from the register. |
| `employeeId`, `detachment` | Stable employee ID and site name. The same employee ID can repeat for additional sites or rate periods. |
| `workedHours` | Approved actual worked hours used to rank detachments. Leave overlapping premium hours out of this figure. |
| `workFrom`, `workThrough` | Actual work dates covered by this row, inclusive. |
| `basicPayEffectiveFrom`, `basicPayEffectiveThrough` | Approved rate dates, inclusive. Use null or omit the end date for a current rate. |
| `approvedDailyRate` | Approved PHP daily rate for this row. Must match the register's daily rate. |
| `wageOrder`, `minimumDailyWage` | Required on each row when combining multiple rows with statutory mode. They must match the statutory profile for the employee. |
| `sssRemuneration`, `pagibigFundSalary` | Required on each assignment row in grouped statutory mode. Supply that row’s approved eligible earnings for this cutoff, using the actual site hours and rates. These specify the site split, while the employee's approved monthly bases determine the contributions due. |

Blank or null expense amounts count as zero. The highest-hours detachment receives expenses first. Ties use register order. The draft uses available take-home pay after other deductions, then moves any excess to the next detachment. It splits an expense if necessary, keeps any uncovered balance visible for review, and leaves single-detachment expense handling intact. Approved deductions-workbook overrides replace the group's matching expense once. Enter register-only expenses once or distribute them across rows without duplicating the same charge.

With both input fields present, supply one `statutoryInputs` employee profile per employee ID, keyed to that employee's first register row at the highest-hours detachment. Contributions and withholding are calculated once from the approved bases and combined basic pay and regular overtime. The draft splits SSS and Pag-IBIG across assignment rows using their respective site earnings, with rounding that preserves the employee total. Fixed monthly PhilHealth and employee-level withholding are booked on the primary row. The draft applies each row’s allocated contributions before calculating its available pay for expenses. Each grouped row returns `statutoryAllocation`. Mixed wage orders across a grouped employee's rows need a separate payroll review. Without statutory mode, use the approved contribution inputs on each register row.

The saved draft includes `employeeId`, `detachment`, `workedHours`, and `allocatedExpenses` for each row, plus `expenseAllocations` identifying the primary site and any balance. The simple Employee Profile workbook is a client intake file. Its dated assignments can be used to prepare draft inputs.

### Finalized payroll, 13th-month pay, and loans

- For a finalizable draft, send multipart `payrollPeriodDates` as JSON with ISO dates `start` and `end`, along with `detachmentInputs`. Stable employee IDs, work dates, and approved rates must be present for every register row. Split work segments crossing October 31 or December 31 so earnings are assigned to the correct period.
- After reviewing the draft, call `POST /api/payroll/drafts/<draftId>/finalize/`. This saves the draft's earnings, deductions, adjustments, and approval metadata together with each matched loan payment. Only active users in the `admin` or `finance` group can finalize. The finalization response and finalized draft list/detail include `finalizedPayrollId`, `finalizedAt`, and `finalizedBy` with the original approver’s stable `userId` and current `username`. Repeating the request returns the original approval without posting payments again. The endpoint rejects overlapping or out-of-order payroll for the same employee, negative take-home amounts, and drafts whose loan calculation became stale. Review any unmatched or uncovered expenses before approval.
- Selected-employee posting uses `POST /api/payroll/employee-postings/`. Send `action` as `finalize` or `reverse`, and `employees` as objects with `draftId` and `employeeId`. Undo also requires the current `postingId`. One transaction includes all selected employees and their assignments. Undo retains the posting, its original approver, the reversing user, and reversal time. Earnings and loan payments from reversed records are excluded from active ledger totals. Reverse later postings for any affected employee first.
- Staff employee postings use the selected cutoff as the assignment coverage period when its DTR agrees and the dated daily rate is verified. The staff register's loan deductions are preserved in the snapshot. Any scheduled loan tracked in the payroll ledger must be reconciled before a staff employee can be posted.
- Call `GET /api/payroll/thirteenth-month/<year>/` for finalized basic-pay totals grouped by employee ID across detachments. It shows the **October 31 working estimate**, recorded calendar-year accrual, and the November–December difference. The amount is eligible basic salary earned divided by 12. Overtime, premiums, and deductions are excluded. Payroll should confirm applicable eligibility, any amounts already released, and any earnings not yet recorded in this system. The endpoint does not release payment or generate a government filing. [DOLE 13th-month guidance](https://dole.gov.ph/news/dole-clarifies-13th-month-pay-rules-ensures-workers-receive-rightful-benefits/)
- Create or list loans at `/api/payroll/loans/`. POST JSON with `employeeId`, unique `reference` per employee, `label`, `principal`, `monthlyInstallment`, and ISO `startsOn`. A loan may have an optional `registerColumn` of `AJ` or `AK` to replace the corresponding register amount with the tracked deduction. Once enrolled, that legacy column remains suppressed for the employee after payoff. For other loan types, omit the column and keep the same charge out of the register to avoid double-counting. Multiple loans can have independent principals, installments, and payment histories.
- Each dated draft plans the remaining installment for each loan in the cutoff-end month, capped at the outstanding balance. Expense placement and available-pay limits determine how much can actually be deducted. Finalization records only what the draft deducted against each unique loan. A cleared loan drops out of future automatic deductions, and a partial payment can leave a balance for the next eligible cutoff. For off-payroll payments, POST `reference`, `paymentDate`, and `amount` to `/api/payroll/loans/<loanId>/payments/`. A payment reference can be retried without posting it twice.


The Payroll dashboard links to read-only pages at `/payroll/loans`, `/payroll/thirteenth-month`, and `/payroll/drafts`. The draft list uses `GET /api/payroll/drafts/` for period and status. Draft details use `GET /api/payroll/drafts/<id>/`. Loans and the 13th-month report accept an optional `employeeId` filter.

The **Expenses and Payments** tab opens `/expay`. Its employee overview uses `GET /api/payroll/expense-employees/` with optional `employeeId`, `employeeName`, and `page`. Each ledger employee appears once with their loan types and outstanding balance. A name link opens `/expay/employee?employeeId=...`. Its detail endpoint uses the same employee ID to return matched loan payments and allocated expenses from finalized payroll. Latest finalized payroll supplies the employee name. When recording a loan before the first finalization, send the optional `employeeName` with the stable ID. Existing unnamed accounts remain searchable by ID.

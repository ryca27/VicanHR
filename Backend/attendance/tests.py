from pathlib import Path

from django.contrib.auth.models import Group, User
from django.test import TestCase
from rest_framework.test import APIClient

from .models import FinalizedPayroll, PayrollDraft

SAMPLES = Path(__file__).resolve().parents[2] / "Files"
ZERO_TOTALS = {"grossPay": "0.00", "totalDeductions": "0.00", "netPay": "0.00"}


class PayrollReconciliationTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="finance-reviewer")
        self.user.groups.add(Group.objects.create(name="finance"))
        self.client = APIClient()
        self.client.force_login(self.user)

    def test_amount_override_records_actor_and_resolves_unavailable_staff_sss(self):
        row = {
            "registerRow": 8, "employeeName": "Example Employee", "employeeId": "001",
            "grossPay": "1000.00", "totalDeductions": None, "netPay": None,
            "registerAmounts": {"grossPay": "1000.00", "totalDeductions": None, "netPay": None},
            "earnings": {"Basic pay": "1000.00"},
            "deductions": {"SSS contribution": None, "Cash bond": "10.00"},
            "deductionsMatched": True, "staffIssues": [{"code": "staff_sss_unavailable"}],
        }
        draft = PayrollDraft.objects.create(
            fingerprint="staff-amount-override", period="September 1–15, 2026",
            results={"employees": [row, {**row, "registerRow": 9}]}, created_by=self.user,
        )
        detail = f"/api/payroll/drafts/{draft.pk}/"
        url = f"{detail}amount-overrides/"
        edit = {
            "registerRow": 8, "revision": 0, "group": "deductions", "key": "SSS contribution",
            "amount": "50.00", "note": "Confirmed employee share against the approved schedule.",
            "username": "untrusted",
        }
        self.assertEqual(APIClient().post(url, edit, format="json").status_code, 403)
        self.assertEqual(self.client.post(url, {**edit, "note": " "}, format="json").status_code, 400)
        response = self.client.post(url, edit, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["employee"]["netPay"], "940.00")
        focused = self.client.get(detail, {"registerRow": 8}).json()
        self.assertEqual([row["registerRow"] for row in focused["employees"]], [8])
        self.assertEqual(self.client.post(url, edit, format="json").status_code, 409)
        corrected, untouched = self.client.get(detail).json()["employees"]
        self.assertEqual((corrected["totalDeductions"], corrected["netPay"]), ("60.00", "940.00"))
        self.assertEqual(corrected["issues"], [])
        self.assertIsNone(untouched["netPay"])
        event, = corrected["amountOverrides"]
        self.assertIsNone(event["previousAmount"])
        self.assertEqual((event["amount"], event["note"]), ("50.00", edit["note"]))
        self.assertEqual((event["userId"], event["username"]), (self.user.pk, self.user.username))
        self.assertTrue(event["recordedAt"])
        from datetime import date

        FinalizedPayroll.objects.create(
            draft=draft, period_start=date(2026, 9, 1), period_end=date(2026, 9, 15),
            snapshot=draft.results, finalized_by=self.user,
        )
        self.assertEqual(self.client.post(url, {
            **edit, "revision": 1, "amount": "60.00",
        }, format="json").status_code, 409)


    def test_attendance_comparison_matches_unique_rows_and_preserves_ambiguity(self):
        from .importer import HOURS

        cutoff = self.client.post("/api/attendance/", {
            "period": "Example period",
            "detachment": "Test site",
            "employees": [
                {**dict.fromkeys(HOURS, 0), "regularHours": 80,
                 "employeeName": name, "employeeNo": employee_no, "detachment": None}
                for name, employee_no in [("Jordan Reyes", "1"), ("Sam Bautista", "2"), ("Sam Bautista", "3")]
            ],
        }, format="json")
        self.assertEqual(cutoff.status_code, 201)
        draft = PayrollDraft.objects.create(
            fingerprint="attendance-comparison",
            period="Example period",
            results={"employees": [
                {"registerRow": 10, "employeeName": " jordan   reyes ", "registerRegularHours": "78"},
                {"registerRow": 11, "employeeName": "Sam Bautista"},
                {"registerRow": 12, "employeeName": "Alex Santos"},
            ]},
            created_by=self.user,
        )

        url = f"/api/payroll/drafts/{draft.pk}/attendance/{cutoff.json()['cutoffId']}/"
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        matched, ambiguous, unmatched = response.json()["rows"]
        self.assertEqual(matched["status"], "matched")
        self.assertEqual(float(matched["regularHoursDifference"]), 2)
        self.assertEqual(ambiguous["status"], "ambiguous")
        self.assertEqual(ambiguous["candidateAttendanceRows"], [2, 3])
        self.assertEqual(unmatched["status"], "unmatched")
        self.assertEqual(APIClient().get(url).status_code, 403)

    def test_saved_draft_reports_offsetting_differences_and_missing_deductions(self):
        employees = [
            {
                **ZERO_TOTALS,
                "grossPay": gross,
                "registerAmounts": {**ZERO_TOTALS, "grossPay": "1.00"},
                "differences": ZERO_TOTALS,
                "deductionsMatched": matched,
            }
            for gross, matched in [
                ("1.01", True),
                ("0.99", False),
            ]
        ]
        draft = PayrollDraft.objects.create(
            fingerprint="saved-before-summary",
            period="Example period",
            results={"employees": employees, "warnings": ["Review workbook inputs."]},
            created_by=self.user,
        )

        response = self.client.get(f"/api/payroll/drafts/{draft.pk}/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [row["differences"]["grossPay"] for row in response.json()["employees"]],
            ["0.01", "-0.01"],
        )
        issues = response.json()["employees"][1]["issues"]
        self.assertEqual([issue["code"] for issue in issues], [
            "register_difference", "deductions_match_missing",
        ])
        self.assertEqual(issues[0]["fields"], ["grossPay"])
        self.assertTrue(all(issue["reason"] and issue["action"] for issue in issues))
        self.assertEqual(response.json()["summary"], {
            "employeeCount": 2,
            "rowsWithDifferences": 2,
            "rowsWithoutDeductionMatch": 1,
            "calculatedTotals": {**ZERO_TOTALS, "grossPay": "2.00"},
            "registerTotals": {**ZERO_TOTALS, "grossPay": "2.00"},
            "totalDifferences": ZERO_TOTALS,
        })

    def test_negative_net_pay_is_flagged_even_when_register_matches(self):
        amounts = {"grossPay": "695.00", "totalDeductions": "950.00", "netPay": "-255.00"}
        draft = PayrollDraft.objects.create(
            fingerprint="negative-net-pay-demo",
            period="Example period",
            results={"employees": [
                {**amounts, "registerAmounts": amounts, "deductionsMatched": True},
                {**ZERO_TOTALS, "registerAmounts": ZERO_TOTALS, "deductionsMatched": True},
            ]},
            created_by=self.user,
        )
        response = self.client.get(f"/api/payroll/drafts/{draft.pk}/")
        self.assertEqual(response.status_code, 200)
        negative, zero = response.json()["employees"]
        self.assertEqual([issue["code"] for issue in negative["issues"]], ["negative_net_pay"])
        self.assertEqual(zero["issues"], [])

    def test_cutoff_workbooks_are_persisted_and_reused_by_the_same_payroll_scope(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from .models import AttendanceCutoff, AttendanceSummary, PayrollCutoffWorkbook

        upload = AttendanceSummary.objects.create(
            fingerprint="example-attendance", filename="attendance.xlsx", agency="Example",
            branch="HQ", period="September 1–15, 2026", address="", cells=[], employees=[],
        )
        cutoff = AttendanceCutoff.objects.create(scope="example-cutoff", latest_upload=upload, employees=[])
        path = f"/api/payroll/cutoffs/{cutoff.pk}/workbooks/"
        deductions = (SAMPLES / "DEDUCTIONS 0901152026.xlsx").read_bytes()

        def save(is_test=False):
            return self.client.post(path, {
                "expenses": SimpleUploadedFile("expenses.xlsx", deductions),
                **({"isTest": "true"} if is_test else {}),
            }, format="multipart")

        self.assertEqual(save().status_code, 201)
        self.assertEqual(save().status_code, 200)
        self.assertEqual(PayrollCutoffWorkbook.objects.count(), 1)
        self.assertEqual(self.client.get("/api/attendance/").json()[0]["payrollWorkbooks"][0]["filename"],
                         "expenses.xlsx")
        self.assertEqual(self.client.get("/api/attendance/?scope=testing").json()[0]["payrollWorkbooks"], [])

        def draft(is_test=False):
            with (SAMPLES / "SMCO NOVA 1 PAYROLL 0901152026.xlsx").open("rb") as register:
                return self.client.post("/api/payroll/drafts/", {
                    "register": register, "sourceCutoffId": cutoff.pk,
                    **({"isTest": "true"} if is_test else {}),
                }, format="multipart")

        live = draft()
        self.assertEqual(live.status_code, 201, live.json())
        self.assertEqual(live.json()["deductionsFilename"], "expenses.xlsx")
        self.assertEqual(live.json()["period"], cutoff.latest_upload.period)
        self.assertIn("registerPeriod", live.json())
        self.assertEqual(self.client.get("/api/payroll/drafts/?scope=live").json()[0]["sourceCutoffId"], cutoff.pk)
        self.assertEqual(draft(is_test=True).status_code, 400)
        self.assertEqual(save(is_test=True).status_code, 201)
        self.assertEqual(draft(is_test=True).status_code, 201)

    def test_holiday_pay_uses_classification_and_excludes_basic_pay_already_counted(self):
        from datetime import date
        from decimal import Decimal

        from .holiday_pay import holiday_pay

        period = (date(2026, 11, 1), date(2026, 11, 30))
        for classification, regular, overtime, bucket in (
            ("regular", "800", "520", "legal"),
            ("special_non_working", "240", "338", "special"),
            ("special_working", "0", "250", "special"),
        ):
            with self.subTest(classification=classification):
                dtr = {"regularHours": 80, f"{bucket}HolidayHours": 8, f"{bucket}HolidayOtHours": 2}
                worked = [{
                    "date": date(2026, 11, 2), "classification": classification, "restDay": False,
                    "regularHours": Decimal(8), "overtimeHours": Decimal(2), "regularHoursIncludedInBasic": Decimal(8),
                }]
                amounts = holiday_pay(worked, lambda key: Decimal(dtr.get(key, 0)), Decimal(100), period)
                self.assertEqual(list(amounts.values()), [Decimal(regular), Decimal(overtime)])

        dtr = {"regularHours": 80, "specialHolidayHours": 8, "specialHolidayOtHours": 2}
        worked = [{
            "date": date(2026, 11, 30), "classification": "regular", "attendanceBucket": "special", "restDay": True,
            "regularHours": Decimal(8), "overtimeHours": Decimal(2), "regularHoursIncludedInBasic": Decimal(0),
            "approvedRegularMultiplier": Decimal("3.0"), "approvedOvertimeMultiplier": Decimal("4.0"),
        }]
        self.assertEqual(holiday_pay(worked, lambda key: Decimal(dtr.get(key, 0)), Decimal(100), period), {
            "Legal Holiday Pay": Decimal("2400"), "Legal Holiday Overtime": Decimal("800"),
        })
        worked[0]["approvedRegularMultiplier"] = Decimal("2.0")
        with self.assertRaisesMessage(ValueError, "below the applicable minimum"):
            holiday_pay(worked, lambda key: Decimal(dtr.get(key, 0)), Decimal(100), period)

    def test_staff_payroll_calculates_without_a_payroll_register(self):
        import json
        from io import BytesIO

        from openpyxl import Workbook

        from django.core.files.uploadedfile import SimpleUploadedFile
        from .importer import HOURS
        from .models import AttendanceCutoff, AttendanceSummary

        employee = {
            "EMPLOYEE NO.": "001", "EMPLOYEE NAME": "Example, Employee",
            **dict.fromkeys(HOURS.values(), 0),
            HOURS["regularHours"]: 80, HOURS["overtimeHours"]: 10,
            HOURS["nightDifferentialHours"]: 8, HOURS["specialHolidayOtHours"]: 2,
        }
        attendance = AttendanceSummary.objects.create(
            fingerprint="native-staff", filename="saved-attendance.csv", agency="", branch="HQ",
            period="November 16–30, 2026", address="", cells=[], employees=[employee],
        )
        cutoff = AttendanceCutoff.objects.create(scope="native-staff", latest_upload=attendance, employees=[employee])
        def items_file(name, total):
            workbook = Workbook()
            workbook.active.title = name
            workbook.active.append(["EMPLOYEE ID", "EMPLOYEE NAME", "AMOUNT"])
            workbook.active.append(["001", employee["EMPLOYEE NAME"], total])
            data = BytesIO()
            workbook.save(data)
            return SimpleUploadedFile(f"{name}.xlsx", data.getvalue())

        saved = self.client.post(f"/api/payroll/cutoffs/{cutoff.pk}/workbooks/", {
            "expenses": items_file("Cash bond", 125), "allowances": items_file("Meal allowance", 250),
        }, format="multipart")
        self.assertEqual(saved.status_code, 201, saved.json())
        profile = {
            "employeeId": "001", "employeeName": employee["EMPLOYEE NAME"], "employeeType": "staff",
            "dailyRate": "1200", "minimumDailyWage": "750", "wageOrder": "Test Wage Order",
            "minimumWageEarnerConfirmed": False, "sssMonthlyRemuneration": "20000",
            "philhealthMonthlyBasicSalary": "20000", "pagibigMonthlyFundSalary": "20000",
            "alreadyDeducted": {"sss": "500", "philhealth": "250", "pagibig": "100"},
            "otherTaxableRegularPay": "0", "otherTaxableSupplementaryPay": "0",
            "withholdingMethod": "periodic", "lateOrUndertimeMinutes": "6",
            "holidayWork": [{
                "date": "2026-11-16", "classification": "special_non_working",
                "approvalReference": "Synthetic classification for test", "restDay": False,
                "regularHours": "0", "overtimeHours": "2", "regularHoursIncludedInBasic": "0",
            }],
        }

        def calculate():
            inputs = {
                "payDate": "2026-11-30", "contributionMonth": "2026-11-01", "payFrequency": "semi_monthly",
                "contributionShareThroughCutoff": "1", "employees": [profile],
            }
            return self.client.post("/api/payroll/drafts/", {
                "sourceCutoffId": cutoff.pk,
                "staffCalculationInputs": SimpleUploadedFile("inputs.json", json.dumps(inputs).encode()),
            }, format="multipart")

        generated = calculate()
        self.assertEqual(generated.status_code, 201, generated.json())
        body = generated.json()
        self.assertEqual(body["calculationSource"], "saved_cutoff")
        pay = body["employees"][0]
        self.assertEqual(pay["grossPay"], "14752.00")
        self.assertEqual(pay["deductions"], {
            "SSS contribution": "500.00", "PhilHealth contribution": "250.00",
            "Pag-IBIG contribution": "100.00", "Withholding tax": "485.25", "CASH BOND": "125.00", "Lateness and undertime": "15.00",
        })
        self.assertEqual(pay["netPay"], "13276.75")
        self.assertEqual(calculate().status_code, 200)
        profile["approvedPayOverrides"] = {"regularOvertimeRate": "190.00", "nightDifferentialRate": "0"}
        adjusted = calculate()
        self.assertEqual(adjusted.status_code, 201, adjusted.json())
        self.assertEqual(adjusted.json()["employees"][0]["earnings"]["Regular overtime"], "1900.00")
        self.assertEqual(adjusted.json()["employees"][0]["earnings"]["Night differential"], "0.00")

        draft_id = adjusted.json()["draftId"]
        draft_url = f"/api/payroll/drafts/{draft_id}/"
        self.assertNotIn("approvedStaffInputs", adjusted.json())
        added = self.client.post(f"{draft_url}amount-overrides/", {
            "registerRow": 8, "revision": 0, "group": "deductions", "key": "SSS Salary Loan",
            "amount": "30.00", "addLine": True, "note": "Approved salary loan deduction.",
        }, format="json")
        self.assertEqual(added.status_code, 200, added.json())
        self.assertEqual(added.json()["employee"]["deductions"]["SSS Salary Loan"], "30.00")
        correction = self.client.patch(f"/api/attendance/{cutoff.pk}/employee-hours/", {
            "draftId": draft_id, "employeeNo": "001", "employeeName": employee["EMPLOYEE NAME"],
            "note": "Corrected regular hours from attendance review.",
            "hours": {"regularHours": {"before": 80, "after": 82}},
        }, format="json")
        self.assertEqual(correction.status_code, 200, correction.json())
        self.assertFalse(correction.json()["attendanceNeedsRecalculation"])
        corrected = self.client.get(draft_url).json()["employees"][0]
        self.assertEqual(corrected["earnings"]["Basic pay"], "12300.00")
        self.assertEqual(corrected["deductions"]["SSS Salary Loan"], "30.00")
        self.assertEqual(corrected["attendanceCorrections"][0]["username"], self.user.username)

        profile.pop("holidayWork")
        missing_holiday = calculate()
        self.assertEqual(missing_holiday.status_code, 400)
        self.assertIn("classifications for all special holiday overtime hours", missing_holiday.json()["detail"])

        profile.pop("sssMonthlyRemuneration")
        invalid = calculate()
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("sssMonthlyRemuneration", invalid.json()["detail"])

    def test_linked_payroll_rolls_up_correction_rows_and_preserves_unavailable_net(self):
        from .models import AttendanceCutoff, AttendanceSummary

        employee = {"EMPLOYEE NO.": "001", "EMPLOYEE NAME": "Employee, Example", "TOTAL REG HRS": 8}
        attendance = AttendanceSummary.objects.create(
            fingerprint="calculation-attendance", filename="attendance.xlsx", agency="", branch="HQ",
            period="November 16–30, 2026", address="", cells=[], employees=[employee],
        )
        cutoff = AttendanceCutoff.objects.create(scope="calculation", latest_upload=attendance, employees=[employee])
        draft = PayrollDraft.objects.create(
            fingerprint="calculation-draft", period="November 13–26, 2026", created_by=self.user,
            register_filename="register.xlsx", deductions_filename="expenses.xlsx",
            results={"sourceCutoffId": cutoff.pk, "dtrPeriod": attendance.period, "payrollLayout": "staff", "employees": [
                {"employeeName": "Employee, Example", "employeeId": "001",
                 "grossPay": "800.00", "totalDeductions": "100.00", "netPay": "700.00",
                 "registerRegularHours": "8", "earnings": {"Basic pay": "800.00"},
                 "deductions": {"Withholding tax": "100.00", "Cash bond": "0.00"}},
                {"employeeName": "Employee, Example", "employeeId": "001",
                 "grossPay": "20.00", "totalDeductions": None, "netPay": None,
                 "registerRow": 57, "staffIssues": [{"code": "staff_sss_unavailable"}],
                 "registerRegularHours": "0", "earnings": {"Basic pay": "0.00", "Meal allowance": "20.00"},
                 "deductions": {"Withholding tax": "5.00", "Cash bond": "1.00"}},
            ]},
        )
        response = self.client.get(f"/api/attendance/{cutoff.pk}/")
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["calculatedPayroll"]["draftId"], draft.pk)
        self.assertEqual(result["calculatedPayroll"]["period"], attendance.period)
        self.assertEqual(result["calculatedPayroll"]["employeesWithUnavailableNetPay"], 1)
        self.assertEqual(result["employees"][0]["calculatedPay"],
                         {"grossPay": "820.00", "totalDeductions": None, "netPay": None,
                          "knownDeductions": "106.00", "sss": None, "sssEmployerShare": None,
                          "philhealth": None, "pagibig": None, "withholdingTax": "105.00",
                          "unavailableSssRegisterRows": [57], "draftRegisterRows": [57],
                          "employeePosting": {"draftId": draft.pk, "employeeId": "001",
                                              "blocker": "Complete the selected employee's net pay before finalizing."},
                          "staffRegister": {"regularDays": "1.00",
                                            "earnings": {"Basic pay": "800.00", "Meal allowance": "20.00"},
                                            "deductions": {"Cash bond": "1.00"}}})

        corrected = self.client.patch(f"/api/attendance/{cutoff.pk}/employee-hours/", {
            "draftId": draft.pk, "employeeNo": "001", "employeeName": employee["EMPLOYEE NAME"],
            "note": "Corrected saved hours.",
            "hours": {"regularHours": {"before": 8, "after": 9}},
        }, format="json")
        self.assertEqual(corrected.status_code, 200, corrected.json())
        self.assertTrue(corrected.json()["attendanceNeedsRecalculation"])
        entry = self.client.get(f"/api/attendance/{cutoff.pk}/").json()["employees"][0]
        self.assertEqual(entry["regularHours"], 9)
        self.assertIsNone(entry["calculatedPay"]["grossPay"])
        self.assertTrue(entry["calculatedPay"]["attendanceNeedsRecalculation"])

    def test_cutoff_deductions_match_id_and_unique_name_and_save_unmatched_rows(self):
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from openpyxl import Workbook
        from .models import AttendanceCutoff, AttendanceSummary, PayrollCutoffWorkbook

        upload = AttendanceSummary.objects.create(
            fingerprint="matching-attendance", filename="attendance.xlsx", agency="", branch="HQ",
            period="November 16–30, 2026", address="", cells=[], employees=[],
        )
        cutoff = AttendanceCutoff.objects.create(scope="matching-cutoff", latest_upload=upload, employees=[
            {"EMPLOYEE NO.": "001", "EMPLOYEE NAME": "Reyes, Jordan"},
            {"EMPLOYEE NO.": None, "EMPLOYEE NAME": "Santos, Ari"},
        ])
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "Equipment"
        sheet.append(["Employee ID", "Employee Name", "Amount"])
        sheet.append(["001", "", 200])
        sheet.append([None, " santos,  ari ", 100])
        sheet.append([None, "Unknown Person", 50])
        buffer = BytesIO()
        workbook.save(buffer)
        path = f"/api/payroll/cutoffs/{cutoff.pk}/workbooks/"
        response = self.client.post(path, {
            "expenses": SimpleUploadedFile("expenses.xlsx", buffer.getvalue()),
        }, format="multipart")
        self.assertEqual(response.status_code, 201, response.json())
        record = PayrollCutoffWorkbook.objects.get(cutoff=cutoff)
        self.assertEqual(record.preview["attendanceRevision"], upload.pk)
        self.assertEqual(len(record.preview["matches"]["matched"]), 2)
        refreshed = self.client.get(path).json()["workbooks"][0]
        self.assertEqual(
            [(item["employeeName"], item["matchedBy"], item["amount"]) for item in refreshed["matched"]],
            [("Reyes, Jordan", "Employee ID", "200.00"), ("Santos, Ari", "Employee name", "100.00")],
        )
        self.assertEqual(refreshed["unmatched"][0]["sourceEmployeeName"], "Unknown Person")
        self.assertEqual(self.client.get(f"{path}?scope=testing").json()["workbooks"], [])

    def test_payroll_workbook_preview_checks_every_tab_and_classifies_adjustments(self):
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from openpyxl import Workbook

        workbook = Workbook()
        workbook.remove(workbook.active)
        for title, values in [("Equipment", [25, 0]), ("Prior cutoff adjustment", [-10]), ("Empty category", [])]:
            sheet = workbook.create_sheet(title)
            sheet.append(["Employee ID", "Employee Name", "Amount"])
            for index, value in enumerate(values, 1):
                sheet.append([f"EMP-{index}", f"Employee {index}", value])

        def preview():
            buffer = BytesIO()
            workbook.save(buffer)
            return self.client.post("/api/payroll/workbooks/preview/", {
                "file": SimpleUploadedFile("items.xlsx", buffer.getvalue()), "documentType": "expenses",
            }, format="multipart")

        response = preview()
        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(response.json(), {"layout": "staff", "worksheets": [
            {"name": "Equipment", "category": "Expense", "itemCount": 1, "totalAmount": "25.00"},
            {"name": "Prior cutoff adjustment", "category": "Adjustment", "itemCount": 1, "totalAmount": "-10.00"},
            {"name": "Empty category", "category": "Expense", "itemCount": 0, "totalAmount": "0.00"},
        ]})
        workbook["Empty category"]["C1"] = "Wrong header"
        invalid = preview()
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("Empty category", invalid.json()["detail"])

    def test_additional_payroll_items_are_saved_without_changing_calculated_pay(self):
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from openpyxl import Workbook

        workbook = Workbook()
        workbook.active.append(["Register Row", "Category", "Description", "Amount"])
        workbook.active.append([11, "Expense", "Safety equipment", 100])
        workbook.active.append([11, "Allowance", "Travel allowance", 75])
        workbook.active.append([11, "Adjustment", "Prior cutoff correction", -12.50])
        file = BytesIO()
        workbook.save(file)

        def upload(include_items=False):
            with (SAMPLES / "SMCO NOVA 1 PAYROLL 0901152026.xlsx").open("rb") as register, \
                 (SAMPLES / "DEDUCTIONS 0901152026.xlsx").open("rb") as deductions:
                data = {"register": register, "deductions": deductions}
                if include_items:
                    data["payrollItems"] = SimpleUploadedFile("items.xlsx", file.getvalue())
                return self.client.post("/api/payroll/drafts/", data, format="multipart")

        original = upload().json()
        response = upload(include_items=True)
        self.assertEqual(response.status_code, 201)
        updated = response.json()
        self.assertEqual(updated["summary"], original["summary"])
        employee = next(row for row in updated["employees"] if row["registerRow"] == 11)
        self.assertEqual(
            [(item["category"], item["label"], item["amount"]) for item in employee["sourceItems"]],
            [("Expense", "Safety equipment", "100.00"), ("Allowance", "Travel allowance", "75.00"),
             ("Adjustment", "Prior cutoff correction", "-12.50")],
        )
        self.assertEqual(employee["breakdown"]["earnings"][0]["label"], "Regular pay")
        retry = upload(include_items=True)
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()["draftId"], updated["draftId"])
        self.assertEqual(self.client.get(f"/api/payroll/drafts/{updated['draftId']}/").json(), updated)

    def test_smco_sample_reports_two_net_pay_rounding_differences(self):
        register_path = SAMPLES / "SMCO NOVA 1 PAYROLL 0901152026.xlsx"
        deductions_path = SAMPLES / "DEDUCTIONS 0901152026.xlsx"
        if not register_path.is_file() or not deductions_path.is_file():
            self.skipTest("The SMCO sample workbooks are unavailable.")

        with register_path.open("rb") as register, deductions_path.open("rb") as deductions:
            response = self.client.post("/api/payroll/drafts/", {
                "register": register, "deductions": deductions,
            }, format="multipart")

        self.assertEqual(response.status_code, 201)
        result = response.json()
        self.assertEqual(result["summary"]["employeeCount"], 16)
        self.assertEqual(result["summary"]["rowsWithDifferences"], 2)
        self.assertEqual(result["summary"]["rowsWithoutDeductionMatch"], 0)
        self.assertEqual(result["summary"]["totalDifferences"], {**ZERO_TOTALS, "netPay": "0.02"})
        differing_rows = []
        for employee in result["employees"]:
            if employee["differences"] != ZERO_TOTALS:
                differing_rows.append(employee["registerRow"])
                self.assertEqual(employee["differences"], {**ZERO_TOTALS, "netPay": "0.01"})
        self.assertEqual(differing_rows, [11, 21])
        saved = self.client.get(f"/api/payroll/drafts/{result['draftId']}/")
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json(), result)


class AttendanceSourceCheckTests(TestCase):
    def setUp(self):
        user = User.objects.create_user(username="attendance-reviewer")
        user.groups.add(Group.objects.create(name="finance"))
        self.client = APIClient()
        self.client.force_login(user)

    def csv_upload(self, path, rows, total=None, *, period="September 1-15, 2026", **fields):
        import csv
        from io import StringIO

        from django.core.files.uploadedfile import SimpleUploadedFile

        from .importer import REQUIRED

        content = StringIO()
        writer = csv.writer(content)
        writer.writerows([["Branch:", "Example"], ["Period:", period]])
        writer.writerow(["", *REQUIRED])
        writer.writerows(rows)
        if total is not None:
            writer.writerow(["", "", "TOTAL", total, *([0] * 8)])
        file = SimpleUploadedFile("summary.csv", content.getvalue().encode("utf-8-sig"))
        return self.client.post(path, {"file": file, **fields}, format="multipart")

    def test_row_hours_save_only_selected_employee_and_respect_ready_status(self):
        rows = [
            ["1", "001", "First", 8, *([0] * 8)],
            ["2", "", "Second", 16, *([0] * 8)],
        ]
        upload = self.csv_upload("/api/attendance/", rows)
        cutoff = f"/api/attendance/{upload.json()['cutoffId']}/"
        identity = {"employeeNo": None, "employeeName": "Second"}
        update = {**identity, "hours": {
            "regularHours": {"before": 16, "after": 18},
            "btrHours": {"before": 0, "after": 1},
            "legalHolidayHours": {"before": 0, "after": 2},
            "specialHolidayHours": {"before": 0, "after": 3},
        }}

        for _ in range(2):
            self.assertEqual(self.client.patch(f"{cutoff}employee-hours/", update, format="json").status_code, 200)
        employees = self.client.get(cutoff).json()["employees"]
        self.assertEqual([row["regularHours"] for row in employees], [8, 18])
        self.assertEqual([employees[1][field] for field in ("btrHours", "legalHolidayHours", "specialHolidayHours")], [1, 2, 3])

        stale = {**identity, "hours": {"regularHours": {"before": 16, "after": 20}}}
        self.assertEqual(self.client.patch(f"{cutoff}employee-hours/", stale, format="json").status_code, 409)
        self.assertEqual(self.client.patch(cutoff, {
            "status": "ready", "employees": [identity],
        }, format="json").status_code, 200)
        ready = {**identity, "hours": {"regularHours": {"before": 18, "after": 20}}}
        self.assertEqual(self.client.patch(f"{cutoff}employee-hours/", ready, format="json").status_code, 409)
        self.assertEqual(self.client.get(cutoff).json()["employees"][1]["regularHours"], 18)

    def test_preview_and_save_preserve_all_named_rows_and_warn_about_rounding(self):
        rows = [
            ["1", "001", "Last, First", "₱1,000.25", *([0] * 8)],
            ["", "", "Employee without ID", "8.00", *([0] * 8)],
        ]
        preview = self.csv_upload("/api/attendance/preview/", rows, "PHP 1,008.24")
        self.assertEqual(preview.status_code, 200, preview.json())
        self.assertEqual(preview.json()["totalEmployees"], 2)
        self.assertEqual(len(preview.json()["warnings"]), 2)
        saved = self.csv_upload("/api/attendance/", rows, "PHP 1,008.24")
        self.assertEqual(saved.status_code, 201, saved.json())
        self.assertEqual(saved.json()["warnings"], preview.json()["warnings"])
        cutoff_id = saved.json()["cutoffId"]
        detail = self.client.get(f"/api/attendance/{cutoff_id}/").json()
        self.assertEqual(
            [(row["employeeNo"], row["employeeName"], row["regularHours"]) for row in detail["employees"]],
            [("001", "Last, First", 1000.25), (None, "Employee without ID", 8.0)],
        )
        retry = self.csv_upload("/api/attendance/", rows, "PHP 1,008.24")
        self.assertEqual(retry.status_code, 200)
        self.assertEqual(retry.json()["cutoffId"], cutoff_id)

    def test_preview_and_save_skip_zero_rows_and_warn_about_unnamed_hours(self):
        rows = [
            ["1", "001", "Employee", 8, *([0] * 8)],
            ["2", "002", "", 0, *([0] * 8)],
            ["3", "003", "Zero hours", 0, *([0] * 8)],
            ["4", "004", "", 2, *([0] * 8)],
            ["5", "005", "Overtime only", 0, 3, *([0] * 7)],
        ]
        for path, expected_status, count_field in [
            ("/api/attendance/preview/", 200, "totalEmployees"), ("/api/attendance/", 201, "employeeCount"),
        ]:
            response = self.csv_upload(path, rows[:4], 10)
            self.assertEqual(response.status_code, expected_status, response.json())
            self.assertEqual(response.json()[count_field], 1)
            warnings = response.json()["warnings"]
            self.assertEqual(len(warnings), 2)
            self.assertIn("Row 7: employee name is missing", warnings[0])
            self.assertIn("2 hours from unnamed rows", warnings[1])
        overtime = self.csv_upload("/api/attendance/preview/", rows, None)
        self.assertEqual(overtime.json()["totalEmployees"], 2)

    def test_cutoff_upload_saves_expenses_and_attendance_adjustment_together(self):
        import csv
        from io import StringIO

        from django.core.files.uploadedfile import SimpleUploadedFile

        from .importer import REQUIRED
        from .models import PayrollCutoffWorkbook

        employee = ["1", "001", "Employee", 8, *([0] * 8)]
        cutoff_id = self.csv_upload("/api/attendance/", [employee], 8).json()["cutoffId"]
        deductions = (SAMPLES / "DEDUCTIONS 0901152026.xlsx").read_bytes()
        path = f"/api/payroll/cutoffs/{cutoff_id}/workbooks/"

        def save(branch):
            content = StringIO()
            csv.writer(content).writerows([
                ["Branch:", branch], ["Period:", "August 16–31, 2026"], ["", *REQUIRED],
                ["1", "001", "Employee", 2, *([0] * 8)],
            ])
            return self.client.post(path, {
                "expenses": SimpleUploadedFile("expenses.xlsx", deductions),
                "attendanceAdjustments": SimpleUploadedFile("adjustment.csv", content.getvalue().encode()),
            }, format="multipart")

        self.assertEqual(save("Wrong branch").status_code, 400)
        self.assertFalse(PayrollCutoffWorkbook.objects.exists())
        self.assertEqual(save("Example").status_code, 201)
        self.assertEqual(save("Example").status_code, 200)
        self.assertEqual(PayrollCutoffWorkbook.objects.count(), 1)
        cutoff = self.client.get(f"/api/attendance/{cutoff_id}/").json()
        self.assertEqual(cutoff["employees"][0]["regularHours"], 10)
        self.assertEqual(len(cutoff["adjustments"]), 1)

    def test_cutoff_merges_files_and_keeps_payroll_ready_attendance_and_expenses_frozen(self):
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from openpyxl import Workbook

        def employee(number, name, hours):
            return ["1", number, name, hours, *([0] * 8)]

        def expenses(tab, rows, filename):
            workbook = Workbook()
            workbook.active.title = tab
            workbook.active.append(["Employee ID", "Employee Name", "Amount"])
            for row in rows:
                workbook.active.append(row)
            stream = BytesIO()
            workbook.save(stream)
            return SimpleUploadedFile(filename, stream.getvalue())

        attendance = "/api/attendance/"
        first = self.csv_upload(attendance, [employee("001", "First", 8), employee("002", "Second", 9)], 17)
        cutoff_id = first.json()["cutoffId"]
        status_url = f"{attendance}{cutoff_id}/"
        sources_url = f"/api/payroll/cutoffs/{cutoff_id}/workbooks/"
        response = self.client.post(sources_url, {"expenses": [
            expenses("Training", [("001", "First", 100), ("002", "Second", 20)], "training.xlsx"),
            expenses("Cash bond", [("002", "Second", 50)], "bond.xlsx"),
        ]}, format="multipart")
        self.assertEqual(response.status_code, 201, response.json())

        def status(value):
            return self.client.patch(status_url, {
                "status": value, "employees": [{"employeeNo": "001", "employeeName": "First"}],
            }, format="json")

        def effective_amounts():
            items = self.client.get(sources_url).json()["workbooks"][0]["matched"]
            return {(item["employeeId"], item["label"]): item["amount"] for item in items}

        self.assertEqual(status("ready").status_code, 200)
        revision = self.csv_upload(attendance, [employee("001", "First", 12), employee("002", "Second", 11)], 23)
        self.assertEqual(revision.status_code, 200, revision.json())
        expense_update = self.client.post(sources_url, {
            "expenses": expenses("Training", [("001", "First", 200), (None, "Second", 0)], "correction.xlsx"),
        }, format="multipart")
        self.assertEqual(expense_update.status_code, 201, expense_update.json())
        employees = self.client.get(status_url).json()["employees"]
        self.assertEqual([(row["employeeNo"], row["regularHours"]) for row in employees], [("001", 8), ("002", 11)])
        self.assertEqual(effective_amounts(), {("001", "TRAINING"): "100.00", ("002", "CASH BOND"): "50.00"})

        self.assertEqual(status("for_approval").status_code, 200)
        employees = self.client.get(status_url).json()["employees"]
        self.assertEqual(employees[0]["regularHours"], 12)
        self.assertEqual(effective_amounts(), {("001", "TRAINING"): "200.00", ("002", "CASH BOND"): "50.00"})

    def test_incomplete_rows_and_material_totals_mismatches_block_save(self):
        from .models import AttendanceSummary

        valid = ["1", "001", "Employee", 8, *([0] * 8)]
        for rows, total, message in [
            ([["1", "001", "Employee", "1,25", *([0] * 8)]], None, "invalid TOTAL REG HRS"),
            ([["1", "001", "Employee", "(₱8)", *([0] * 8)]], None, "nonnegative hours"),
            ([valid], 9, "source total"),
            ([valid, valid], None, "ambiguous or duplicate"),
            ([["1", "001", "Employee", "", *([0] * 8)]], None, "missing TOTAL REG HRS"),
        ]:
            with self.subTest(message=message):
                response = self.csv_upload("/api/attendance/", rows, total)
                self.assertEqual(response.status_code, 400)
                self.assertIn(message, response.json()["detail"])
                self.assertFalse(AttendanceSummary.objects.exists())

    def test_smco_excel_preview_and_save_transfer_the_same_employee_hours(self):
        sample = SAMPLES / "SMCO NOVA 1 DTR 0901152026.xlsx"
        if not sample.is_file():
            self.skipTest("The SMCO sample DTR is unavailable.")
        with sample.open("rb") as file:
            preview = self.client.post("/api/attendance/preview/", {"file": file}, format="multipart")
        self.assertEqual(preview.status_code, 200, preview.json().get("detail"))
        self.assertEqual(preview.json()["totalEmployees"], 16)
        with sample.open("rb") as file:
            saved = self.client.post("/api/attendance/", {"file": file}, format="multipart")
        self.assertEqual(saved.status_code, 201, saved.json())
        cutoff_id = saved.json()["cutoffId"]
        detail = self.client.get(f"/api/attendance/{cutoff_id}/").json()
        self.assertEqual(
            [{k: v for k, v in row.items() if k != "detachment"} for row in detail["employees"]],
            preview.json()["employees"],
        )

    def test_payroll_normalizes_formatted_values_without_changing_sign(self):
        from decimal import Decimal
        from .payroll import amount

        cases = {
            " PHP 1,234.50 ": Decimal("1234.50"),
            "(₱1,234.50)": Decimal("-1234.50"),
            "₱−1\u202f234.50": Decimal("-1234.50"),
            "1,234.50 PHP": Decimal("1234.50"),
            ".50": Decimal("0.50"),
            12.5: Decimal("12.5"),
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(amount(raw), expected)
        for raw in ("1,25", "1.234,50", "80%", "$50", "PHP ₱50", "12 hours", "NaN"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                amount(raw)

    def test_adjustment_applies_to_selected_cutoff_and_replaces_same_source_period(self):
        def row(hours, name="Employee"):
            return ["1", "001", name, hours, *([0] * 8)]

        path = "/api/attendance/"
        base = self.csv_upload(path, [row(8)], 8)
        self.assertEqual(base.status_code, 201)
        cutoff_id = base.json()["cutoffId"]
        fields = {"type": "attendance_adjustment", "cutoffId": cutoff_id}
        period = "August 16-31, 2026"
        same_period = self.csv_upload(path, [row(3)], 3, **fields)
        self.assertEqual(same_period.status_code, 400)
        for hours, expected_status in [(3, 201), (3, 200), (2, 200)]:
            response = self.csv_upload(path, [row(hours)], hours, period=period, **fields)
            self.assertEqual(response.status_code, expected_status, response.json())
            self.assertEqual(response.json()["cutoffId"], cutoff_id)
            detail = self.client.get(f"{path}{cutoff_id}/").json()
            self.assertEqual(detail["employees"][0]["regularHours"], 8 + hours)
            self.assertEqual(detail["period"], "September 1-15, 2026")
            self.assertEqual(detail["employees"][0]["adjustmentPeriods"], [period])
            self.assertEqual(detail["employees"][0]["adjustmentHours"], {"regularHours": hours})
            self.assertEqual(detail["adjustments"], [{"period": period, "filename": "summary.csv"}])
        new_employee = ["2", "002", "Another Employee", 3, *([0] * 8)]
        inserted = self.csv_upload(path, [new_employee], 3, period=period, **fields)
        self.assertEqual(inserted.status_code, 200, inserted.json())
        attendance = self.client.get(f"{path}{cutoff_id}/").json()["employees"]
        self.assertEqual({item["employeeNo"]: item["regularHours"] for item in attendance}, {"001": 10, "002": 3})
        revision = self.csv_upload(path, [row(10)], 10)
        self.assertEqual(revision.status_code, 200, revision.json())
        self.assertEqual(self.client.get(f"{path}{cutoff_id}/").json()["employees"][0]["regularHours"], 12)
        self.assertEqual(len(self.client.get(path).json()), 1)


class PhilippineStatutoryPayrollTests(TestCase):
    def setUp(self):
        user = User.objects.create_user(username="statutory-reviewer")
        user.groups.add(Group.objects.create(name="finance"))
        self.client = APIClient()
        self.client.force_login(user)

    def inputs(self, employee_type="staff", **overrides):
        return {
            "payDate": "2026-11-30", "contributionMonth": "2026-11-01",
            "payFrequency": "semi_monthly", "contributionShareThroughCutoff": "1",
            "employees": [{
                "registerRow": 8, "employeeName": "Fictional, Employee", "employeeType": employee_type,
                "minimumDailyWage": "755.00", "wageOrder": "NCR-28",
                "minimumWageEarnerConfirmed": False, "sssMonthlyRemuneration": "34400.00",
                "philhealthMonthlyBasicSalary": "30000.00", "pagibigMonthlyFundSalary": "30000.00",
                "alreadyDeducted": {"sss": "0", "philhealth": "0", "pagibig": "0"},
                "otherTaxableRegularPay": "0", "otherTaxableSupplementaryPay": "0",
                "withholdingMethod": "periodic", **overrides,
            }],
        }

    def upload(self, inputs, daily_rate=1500, hours=112, ot_hours=10, detachment_inputs=None, expense=None,
               payroll_period=None, is_test=False):
        import json
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from openpyxl import Workbook

        from .payroll import DEDUCTION_TABS

        register = Workbook()
        sheet = register.active
        sheet["C3"] = f"{payroll_period['start']} to {payroll_period['end']}" if payroll_period else "November 16-30, 2026"
        sheet["C6"] = "EMPLOYEE NAME"
        sheet["BF6"] = "PAY"
        for col, value in {
            "B": 1, "C": "Fictional, Employee", "D": daily_rate, "E": hours,
            "H": ot_hours, "I": 200, "AF": 999, "AG": 999, "AH": 999,
            "AU": 999, "AC": 23000, "BE": 0, "BF": 23000,
        }.items():
            sheet[f"{col}8"] = value
        if detachment_inputs:
            for col, value in {
                "B": 2, "C": "Fictional, Employee", "D": 800, "E": 48,
                "AF": 999, "AG": 999, "AH": 999, "AU": 999, "AC": 4800, "BE": 0, "BF": 4800,
            }.items():
                sheet[f"{col}9"] = value
            sheet["AR8"] = expense
        deductions = Workbook()
        deductions.remove(deductions.active)
        for tab, headers in DEDUCTION_TABS.items():
            deductions.create_sheet(tab).append(["EMPLOYEE NAME", *headers])

        def file(workbook, name):
            buffer = BytesIO()
            workbook.save(buffer)
            return SimpleUploadedFile(name, buffer.getvalue())

        return self.client.post("/api/payroll/drafts/", {
            "register": file(register, "register.xlsx"), "deductions": file(deductions, "deductions.xlsx"),
            "statutoryInputs": json.dumps(inputs),
            **({"isTest": "true"} if is_test else {}),
            **({"detachmentInputs": json.dumps(detachment_inputs)} if detachment_inputs else {}),
            **({"payrollPeriodDates": json.dumps(payroll_period)} if payroll_period else {}),
        }, format="multipart")

    def test_standard_draft_replaces_register_contributions_and_includes_overtime_in_tax(self):
        payload = self.inputs()
        response = self.upload(payload)
        self.assertEqual(response.status_code, 201, response.json())
        employee = response.json()["employees"][0]
        details = employee["statutory"]
        self.assertEqual(details["employeeContributions"], {"sss": "1725.00", "philhealth": "750.00", "pagibig": "200.00"})
        self.assertEqual(details["monthlyContributions"]["employeesCompensation"]["employer"], "30.00")
        self.assertEqual(details["taxableCompensation"], "20325.00")
        self.assertEqual(details["withholdingTax"], "1669.10")
        self.assertEqual(employee["totalDeductions"], "4344.10")
        self.assertEqual(employee["netPay"], "18655.90")
        self.assertEqual(self.upload(payload).status_code, 200)
        payload["employees"][0]["alreadyDeducted"]["sss"] = "800.00"
        changed = self.upload(payload)
        self.assertEqual(changed.status_code, 201)
        self.assertEqual(changed.json()["employees"][0]["statutory"]["employeeContributions"]["sss"], "925.00")

    def test_staff_register_uses_employee_type_rules_once_across_correction_rows(self):
        from decimal import Decimal

        from .staff_payroll import apply_staff_statutory
        from .statutory import StatutoryInputs

        for employee_type in ("staff", "driver", "security_guard", "mechanic"):
            with self.subTest(employee_type=employee_type):
                payload = self.inputs(employee_type)
                serializer = StatutoryInputs(data=payload)
                self.assertTrue(serializer.is_valid(), serializer.errors)
                config = serializer.validated_data
                profile = config["employees"][0]
                rows = [{
                    "registerRow": row, "employeeName": profile["employeeName"],
                    "employeeType": employee_type.upper().replace("_", " "),
                    "profilePayBasis": "DAILY", "profileDailyRate": "1500.00",
                    "earnings": {"Basic pay": Decimal(basic), "Regular overtime": Decimal(ot)},
                    "deductions": {"SSS contribution": Decimal("999.00"), "Vehicle loan": Decimal("20.00")},
                    "sssUnavailable": True,
                } for row, basic, ot in [(8, "20000", "0"), (9, "3000", "200")]]
                self.assertEqual(apply_staff_statutory(config, {8: profile}, rows), 8)
                self.assertEqual(rows[0]["deductions"]["SSS contribution"], Decimal("1725.00"))
                self.assertEqual(rows[1]["deductions"]["SSS contribution"], Decimal("0"))
                self.assertEqual(rows[1]["deductions"]["Vehicle loan"], Decimal("20.00"))
                self.assertFalse(rows[1]["sssUnavailable"])
                statutory = rows[0]["statutory"]
                self.assertGreater(Decimal(statutory["birComparison"]["withholdingTax"]), 0)
                if employee_type == "security_guard":
                    self.assertEqual(statutory["withholdingTax"], "0.00")
                else:
                    self.assertEqual(statutory["withholdingTax"], statutory["birComparison"]["withholdingTax"])
                rows[1]["employeeType"] = ""
                with self.assertRaisesMessage(ValueError, "employee type does not match"):
                    apply_staff_statutory(config, {8: profile}, rows)

    def test_confirmed_minimum_wage_treatment_for_guards_staff_and_drivers(self):
        for employee_type in ("security_guard", "staff", "driver"):
            with self.subTest(employee_type=employee_type):
                payload = self.inputs(employee_type, minimumWageEarnerConfirmed=True)
                payload["taxExemptEmployeeTypes"] = []
                response = self.upload(payload, daily_rate=755)
                self.assertEqual(response.status_code, 201, response.json())
                statutory = response.json()["employees"][0]["statutory"]
                self.assertEqual(statutory["taxTreatment"], "minimum_wage")
                self.assertEqual(statutory["withholdingTax"], "0.00")
        payload = self.inputs("security_guard")
        payload["taxExemptEmployeeTypes"] = []
        above_minimum = self.upload(payload)
        self.assertEqual(above_minimum.status_code, 201, above_minimum.json())
        self.assertIn("statutory_tax_review", [issue["code"] for issue in above_minimum.json()["employees"][0]["issues"]])
        self.assertEqual(self.upload(self.inputs("staff"), daily_rate=755).status_code, 400)
        self.assertEqual(self.upload(self.inputs("other")).status_code, 400)

    def test_marked_employee_type_overrides_bir_withholding_but_keeps_contributions(self):
        for employee_type in ("security_guard", "driver", "other"):
            with self.subTest(employee_type=employee_type):
                treatment = {"otherTaxTreatment": "standard"} if employee_type == "other" else {}
                payload = self.inputs(employee_type, **treatment)
                if employee_type != "security_guard":
                    payload["taxExemptEmployeeTypes"] = [employee_type]
                response = self.upload(payload)
                self.assertEqual(response.status_code, 201, response.json())
                result = response.json()["employees"][0]
                statutory = result["statutory"]
                self.assertEqual(statutory["taxTreatment"], "employee_type_exempt")
                self.assertEqual(statutory["withholdingTax"], "0.00")
                self.assertEqual(statutory["birComparison"]["withholdingTax"], "1669.10")
                self.assertEqual(result["totalDeductions"], "2675.00")
                self.assertEqual(result["netPay"], "20325.00")
                self.assertIn("statutory_tax_review", [issue["code"] for issue in result["issues"]])

        no_history = self.upload(self.inputs("security_guard", withholdingMethod="cumulative"))
        self.assertEqual(no_history.status_code, 201, no_history.json())
        statutory = no_history.json()["employees"][0]["statutory"]
        self.assertIsNone(statutory["birComparison"])
        self.assertEqual(statutory["withholdingTax"], "0.00")

    def test_cumulative_method_and_contribution_thresholds(self):
        from decimal import Decimal
        from .statutory import monthly_contributions

        below = monthly_contributions(Decimal("14749.99"), Decimal("9000"), Decimal("1500"))
        above = monthly_contributions(Decimal("14750"), Decimal("120000"), Decimal("1500.01"))
        self.assertEqual(below["sss"]["employee"], Decimal("725"))
        self.assertEqual(above["sss"]["employee"], Decimal("750"))
        self.assertEqual(below["employeesCompensation"]["employer"], Decimal("10"))
        self.assertEqual(above["employeesCompensation"]["employer"], Decimal("30"))
        self.assertEqual(below["philhealth"]["employee"], Decimal("250"))
        self.assertEqual(above["philhealth"]["employee"], Decimal("2500"))
        self.assertEqual(below["pagibig"]["employee"], Decimal("15"))
        self.assertEqual(above["pagibig"]["employee"], Decimal("30"))
        response = self.upload(self.inputs(), hours=64)
        self.assertEqual(response.status_code, 400)
        self.assertIn("cumulative method", response.json()["detail"])
        response = self.upload(self.inputs(
            withholdingMethod="cumulative",
            withholdingHistory={"taxablePay": "18675", "taxWithheld": "100", "periodsIncludingCurrent": 2},
        ), hours=64)
        self.assertEqual(response.status_code, 201, response.json())
        self.assertEqual(response.json()["employees"][0]["statutory"]["withholdingTax"], "1274.90")

    def test_multiple_detachments_collect_statutorily_once_and_spill_expenses(self):
        rows = {"rows": [{
            "registerRow": row, "employeeId": "GUARD-01", "employeeName": "Fictional, Employee",
            "detachment": site, "workedHours": hours, "workFrom": "2026-11-16", "workThrough": "2026-11-30",
            "basicPayEffectiveFrom": "2026-10-01", "basicPayEffectiveThrough": None,
            "approvedDailyRate": "800.00", "wageOrder": "NCR-28", "minimumDailyWage": "755.00",
            "sssRemuneration": pay, "pagibigFundSalary": pay,
        } for row, site, hours, pay in [(8, "North", "80", "8000"), (9, "South", "48", "4800")]]}
        inputs = self.inputs("security_guard")
        response = self.upload(inputs, daily_rate=800, hours=80, ot_hours=0, detachment_inputs=rows, expense=6500)
        self.assertEqual(response.status_code, 201, response.json())
        north, south = response.json()["employees"]
        self.assertEqual(north["detachment"], "North")
        self.assertEqual(north["statutoryAllocation"], {
            "sss": "1078.13", "philhealth": "750.00", "pagibig": "125.00", "withholdingTax": "0.00",
        })
        self.assertEqual(south["statutoryAllocation"], {
            "sss": "646.87", "philhealth": "0.00", "pagibig": "75.00", "withholdingTax": "0.00",
        })
        self.assertEqual((north["grossPay"], south["grossPay"]), ("8000.00", "4800.00"))
        self.assertEqual(north["allocatedExpenses"], {"AR": "6046.87"})
        self.assertEqual(north["netPay"], "0.00")
        self.assertEqual(south["allocatedExpenses"], {"AR": "453.13"})
        self.assertEqual(south["netPay"], "3625.00")
        self.assertNotIn("statutory", south)
        self.assertEqual(response.json()["expenseAllocations"][0]["unallocatedExpenses"], {})

        blank = self.upload(inputs, daily_rate=800, hours=80, ot_hours=0, detachment_inputs=rows)
        self.assertEqual(blank.status_code, 201, blank.json())
        for employee in blank.json()["employees"]:
            self.assertEqual(employee["deductions"]["AR"], "0.00")
            self.assertEqual(employee["allocatedExpenses"], {})
        self.assertEqual(blank.json()["summary"]["calculatedTotals"]["netPay"], "10125.00")

        excess = self.upload(inputs, daily_rate=800, hours=80, ot_hours=0, detachment_inputs=rows, expense=12000)
        self.assertEqual(excess.status_code, 201, excess.json())
        primary = excess.json()["employees"][0]
        self.assertEqual(primary["unallocatedExpenses"], {"AR": "1875.00"})
        self.assertIn("unallocated_expenses", [issue["code"] for issue in primary["issues"]])

        rows["rows"][1]["basicPayEffectiveThrough"] = "2026-11-20"
        self.assertEqual(self.upload(inputs, daily_rate=800, hours=80, ot_hours=0,
                                     detachment_inputs=rows, expense=6500).status_code, 400)

    def create_loan(self, reference, principal, installment, column=""):
        response = self.client.post("/api/payroll/loans/", {
            "employeeId": "GUARD-01", "reference": reference, "label": reference,
            "principal": principal, "monthlyInstallment": installment,
            "startsOn": "2026-10-01", "registerColumn": column,
        }, format="json")
        self.assertEqual(response.status_code, 201, response.json())
        return response.json()["loanId"]

    def dated_draft(self, start, end, *, is_test=False):
        rows = {"rows": [{
            "registerRow": row, "employeeId": "GUARD-01", "employeeName": "Fictional, Employee",
            "detachment": site, "workedHours": hours, "workFrom": start, "workThrough": end,
            "basicPayEffectiveFrom": "2026-09-01", "approvedDailyRate": "800.00",
            "wageOrder": "NCR-28", "minimumDailyWage": "755.00",
            "sssRemuneration": pay, "pagibigFundSalary": pay,
        } for row, site, hours, pay in [(8, "North", "80", "8000"), (9, "South", "48", "4800")]]}
        inputs = self.inputs("security_guard")
        inputs["payDate"] = end
        inputs["contributionMonth"] = f"{end[:7]}-01"
        return self.upload(inputs, daily_rate=800, hours=80, ot_hours=10,
                           detachment_inputs=rows, payroll_period={"start": start, "end": end},
                           is_test=is_test)

    def test_testing_dashboard_separates_test_uploads_and_legacy_fixtures(self):
        url = "/api/payroll/drafts/"
        live = self.dated_draft("2026-10-16", "2026-10-31").json()
        test = self.dated_draft("2026-10-16", "2026-10-31", is_test=True).json()
        self.assertFalse(live["isTest"])
        self.assertTrue(test["isTest"])
        self.assertEqual(live["summary"], test["summary"])
        self.assertNotEqual(live["draftId"], test["draftId"])
        self.assertEqual(self.client.post(f"{url}{test['draftId']}/finalize/").status_code, 409)
        self.assertEqual(self.client.get(f"{url}?scope=approved").json(), [])
        self.assertEqual(self.client.post(f"{url}{live['draftId']}/finalize/").status_code, 201)
        self.assertEqual([row["draftId"] for row in self.client.get(f"{url}?scope=approved").json()],
                         [live["draftId"]])

        PayrollDraft.objects.filter(pk=live["draftId"]).update(period="October (fictional ledger test)")
        self.assertEqual(self.client.get(url).json(), [])
        self.assertEqual(self.client.get(f"{url}?scope=approved").json(), [])
        self.assertEqual({row["draftId"] for row in self.client.get(f"{url}?scope=testing").json()},
                         {live["draftId"], test["draftId"]})
        self.assertEqual(self.client.get("/api/payroll/thirteenth-month/2026/").json()["employees"], [])
        self.assertEqual(len(self.client.get("/api/payroll/thirteenth-month/2026/?scope=testing").json()["employees"]), 1)

    def test_selected_posting_is_atomic_and_undo_reverses_ledger_amounts(self):
        from decimal import Decimal

        from .models import AttendanceCutoff, AttendanceSummary, FinalizedPayroll

        self.create_loan("Salary loan", "500.00", "300.00", "AJ")
        upload = self.dated_draft("2026-10-16", "2026-10-31")
        self.assertEqual(upload.status_code, 201, upload.json())
        draft = PayrollDraft.objects.get(pk=upload.json()["draftId"])
        employees = [
            {"EMPLOYEE NO.": "GUARD-01", "EMPLOYEE NAME": "Fictional, Employee", "TOTAL REG HRS": 80},
            {"EMPLOYEE NO.": "ZZ-BLOCKED", "EMPLOYEE NAME": "Blocked, Employee", "TOTAL REG HRS": 8},
        ]
        attendance = AttendanceSummary.objects.create(
            fingerprint="selected-posting", filename="attendance.xlsx", agency="", branch="HQ",
            period="October 16–31, 2026", address="", cells=[], employees=employees,
        )
        cutoff = AttendanceCutoff.objects.create(scope="selected-posting", latest_upload=attendance, employees=employees)
        draft.results["sourceCutoffId"] = cutoff.pk
        draft.results["employees"].append({
            **draft.results["employees"][0], "registerRow": 10, "employeeId": "ZZ-BLOCKED",
            "employeeName": "Blocked, Employee", "netPay": None,
        })
        draft.save(update_fields=["results"])
        url = "/api/payroll/employee-postings/"
        selection = {"draftId": draft.pk, "employeeId": "GUARD-01"}
        blocked = {"draftId": draft.pk, "employeeId": "ZZ-BLOCKED"}
        response = self.client.post(url, {"action": "finalize", "employees": [selection, blocked]}, format="json")
        self.assertEqual(response.status_code, 409, response.json())
        self.assertFalse(FinalizedPayroll.objects.exists())

        response = self.client.post(url, {"action": "finalize", "employees": [selection]}, format="json")
        self.assertEqual(response.status_code, 200, response.json())
        posting_id = response.json()["employees"][0]["postingId"]
        posting = FinalizedPayroll.objects.get(pk=posting_id)
        self.assertEqual(posting.basic_earnings.count(), 2)
        self.assertEqual(posting.loan_payments.get().amount, Decimal("300.00"))
        self.assertEqual(self.client.get("/api/payroll/loans/").json()[0]["remainingBalance"], "200.00")
        self.assertEqual(self.client.get("/api/payroll/drafts/").json()[0]["draftId"], draft.pk)
        self.assertEqual(len(self.client.get("/api/payroll/drafts/").json()), 1)

        pay = self.client.get(f"/api/attendance/{cutoff.pk}/").json()["employees"][0]
        self.assertEqual(pay["payrollStatus"], "ready")
        self.assertEqual(pay["calculatedPay"]["employeePosting"]["postingId"], posting_id)
        self.assertIn("finalizedPayslip", pay["calculatedPay"])

        reverse = {"action": "reverse", "employees": [{**selection, "postingId": posting_id}]}
        result = self.client.post(url, reverse, format="json")
        self.assertEqual(result.status_code, 200, result.json())
        posting.refresh_from_db()
        self.assertEqual(posting.reversed_by_id, posting.finalized_by_id)
        self.assertIsNotNone(posting.reversed_at)
        self.assertTrue(posting.loan_payments.exists())
        self.assertEqual(self.client.get("/api/payroll/loans/").json()[0]["remainingBalance"], "500.00")
        self.assertEqual(self.client.get("/api/payroll/thirteenth-month/2026/").json()["employees"], [])
        pay = self.client.get(f"/api/attendance/{cutoff.pk}/").json()["employees"][0]
        self.assertEqual(pay["payrollStatus"], "for_approval")
        self.assertNotIn("finalizedPayslip", pay["calculatedPay"])
        self.assertEqual(self.client.post(url, reverse, format="json").status_code, 200)

    def test_cutoff_payslip_uses_finalized_employee_amounts(self):
        from .models import AttendanceCutoff, AttendanceSummary

        upload = self.dated_draft("2026-10-16", "2026-10-31")
        self.assertEqual(upload.status_code, 201, upload.json())
        draft = PayrollDraft.objects.get(pk=upload.json()["draftId"])
        employee = {"EMPLOYEE NO.": "GUARD-01", "EMPLOYEE NAME": "Fictional, Employee", "TOTAL REG HRS": 80}
        attendance = AttendanceSummary.objects.create(
            fingerprint="payslip-attendance", filename="attendance.xlsx", agency="", branch="HQ",
            period="October 16–31, 2026", address="", cells=[], employees=[employee],
        )
        cutoff = AttendanceCutoff.objects.create(scope="payslip", latest_upload=attendance, employees=[employee])
        draft.results["sourceCutoffId"] = cutoff.pk
        draft.save(update_fields=["results"])
        cutoff_url = f"/api/attendance/{cutoff.pk}/"
        self.assertNotIn("finalizedPayslip", self.client.get(cutoff_url).json()["employees"][0]["calculatedPay"])
        response = self.client.post(f"/api/payroll/drafts/{draft.pk}/finalize/")
        self.assertEqual(response.status_code, 201, response.json())
        draft.results["employees"][0]["grossPay"] = "0.00"
        draft.save(update_fields=["results"])

        pay = self.client.get(cutoff_url).json()["employees"][0]["calculatedPay"]
        payslip = pay["finalizedPayslip"]
        self.assertEqual(payslip["employeeId"], "GUARD-01")
        self.assertEqual(payslip["periodEnd"], "2026-10-31")
        self.assertIn({"label": "Regular pay", "amount": "12800.00"}, payslip["earnings"])
        self.assertNotEqual(pay["grossPay"], "0.00")

    def test_finalization_rejects_incomplete_net_pay(self):
        upload = self.dated_draft("2026-10-16", "2026-10-31")
        self.assertEqual(upload.status_code, 201, upload.json())
        draft = PayrollDraft.objects.get(pk=upload.json()["draftId"])
        draft.results["employees"][0]["netPay"] = None
        draft.save(update_fields=["results"])

        response = self.client.post(f"/api/payroll/drafts/{draft.pk}/finalize/")
        self.assertEqual(response.status_code, 409)
        self.assertIn("Complete net pay", response.json()["detail"])
        self.assertFalse(self.client.get(f"/api/payroll/drafts/{draft.pk}/").json()["isFinalized"])

    def test_finalization_keeps_the_original_approver(self):
        draft = self.dated_draft("2026-10-16", "2026-10-31")
        self.assertEqual(draft.status_code, 201, draft.json())
        draft_id = draft.json()["draftId"]
        detail = f"/api/payroll/drafts/{draft_id}/"
        finalize = f"{detail}finalize/"
        reviewer = APIClient()
        hr_user = User.objects.create_user(username="hr-reviewer")
        hr_user.groups.add(Group.objects.create(name="hr"))
        reviewer.force_login(hr_user)
        self.assertEqual(reviewer.post(finalize).status_code, 403)
        self.assertFalse(self.client.get(detail).json()["isFinalized"])

        admin = User.objects.create_user(username="payroll-admin")
        admin.groups.add(Group.objects.create(name="admin"))
        reviewer.force_login(admin)
        response = reviewer.post(finalize, {"finalizedBy": {"userId": hr_user.pk}}, format="json")
        self.assertEqual(response.status_code, 201, response.json())
        audit = {key: response.json()[key] for key in ("finalizedBy", "finalizedAt", "finalizedPayrollId")}
        self.assertEqual(audit["finalizedBy"], {"userId": admin.pk, "username": admin.username})

        retry = self.client.post(finalize)
        self.assertEqual(retry.status_code, 200, retry.json())
        for payload in (retry.json(), self.client.get(detail).json(),
                        self.client.get("/api/payroll/drafts/").json()[0]):
            self.assertEqual({key: payload[key] for key in audit}, audit)

    def test_finalization_tracks_multiple_loans_and_thirteenth_month_basic_pay(self):
        first = self.create_loan("Salary loan", "500.00", "300.00", "AJ")
        second = self.create_loan("Emergency loan", "900.00", "400.00")
        october = self.dated_draft("2026-10-16", "2026-10-31")
        self.assertEqual(october.status_code, 201, october.json())
        oct_id = october.json()["draftId"]
        self.assertEqual(self.client.get("/api/payroll/thirteenth-month/2026/").json()["employees"], [])
        finalized = self.client.post(f"/api/payroll/drafts/{oct_id}/finalize/")
        self.assertEqual(finalized.status_code, 201, finalized.json())
        self.assertEqual([(p["loanId"], p["amount"]) for p in finalized.json()["loanPayments"]],
                         [(first, "300.00"), (second, "400.00")])
        self.assertEqual(self.client.post(f"/api/payroll/drafts/{oct_id}/finalize/").status_code, 200)
        self.assertTrue(self.client.get(f"/api/payroll/drafts/{oct_id}/").json()["isFinalized"])
        listed = self.client.get("/api/payroll/drafts/").json()
        self.assertEqual(listed[0]["draftId"], oct_id)
        self.assertTrue(listed[0]["isFinalized"])
        self.assertNotIn("employees", listed[0])

        november = self.dated_draft("2026-11-01", "2026-11-15")
        self.assertEqual(november.status_code, 201, november.json())
        nov_id = november.json()["draftId"]
        finalized = self.client.post(f"/api/payroll/drafts/{nov_id}/finalize/")
        self.assertEqual(finalized.status_code, 201, finalized.json())
        self.assertEqual([(p["loanId"], p["amount"]) for p in finalized.json()["loanPayments"]],
                         [(first, "200.00"), (second, "400.00")])
        later_november = self.dated_draft("2026-11-16", "2026-11-30").json()
        self.assertEqual(later_november["loanPlan"]["GUARD-01"]["loans"], {})
        overview = self.client.get("/api/payroll/expense-employees/?employeeName=employee+fictional").json()
        self.assertEqual(overview["count"], 1)
        self.assertEqual(overview["employees"], [{
            "employeeId": "GUARD-01", "employeeName": "Fictional, Employee",
            "loanTypes": ["Salary loan", "Emergency loan"], "loanCount": 2, "remainingBalance": "100.00",
        }])
        self.assertEqual(self.client.get(
            "/api/payroll/expense-employees/?employeeId=missing&employeeName=fictional",
        ).json()["count"], 0)
        detail = self.client.get("/api/payroll/expense-employees/detail/?employeeId=guard-01").json()
        self.assertEqual(detail["employeeName"], "Fictional, Employee")
        self.assertEqual([len(loan["payments"]) for loan in detail["loans"]], [2, 2])
        self.assertEqual(len(detail["expenses"]), 4)
        self.assertTrue(all(item["label"] in ("Salary loan", "Emergency loan") for item in detail["expenses"]))
        self.assertEqual(self.client.get("/api/payroll/expense-employees/detail/?employeeId=missing").status_code, 404)

        december = self.dated_draft("2026-12-01", "2026-12-15").json()
        self.assertEqual(december["loanPlan"]["GUARD-01"]["loans"], {f"loan:{second}": "100.00"})
        loans = self.client.get("/api/payroll/loans/?employeeId=GUARD-01").json()
        self.assertEqual([(loan["status"], loan["remainingBalance"]) for loan in loans],
                         [("paid", "0.00"), ("open", "100.00")])

        report = self.client.get("/api/payroll/thirteenth-month/2026/").json()
        self.assertEqual(report["operationalCutoff"], "2026-10-31")
        self.assertEqual(self.client.get("/api/payroll/thirteenth-month/2026/?employeeId=missing").json()["employees"], [])
        filtered = self.client.get("/api/payroll/thirteenth-month/2026/?employeeId=guard-01").json()
        self.assertEqual(filtered["employees"], report["employees"])
        employee, = report["employees"]
        self.assertEqual(employee["basicPayThroughOctober"], "12800.00")
        self.assertEqual(employee["basicPayCalendarYear"], "25600.00")
        self.assertEqual(employee["octoberEstimate"], "1066.67")
        self.assertEqual(employee["calendarYearAccrued"], "2133.33")
        self.assertEqual(employee["novemberDecemberAccrual"], "1066.66")

        payment = {"reference": "Receipt-01", "paymentDate": "2026-12-02", "amount": "100.00"}
        path = f"/api/payroll/loans/{second}/payments/"
        self.assertEqual(self.client.post(path, payment, format="json").status_code, 201)
        self.assertEqual(self.client.post(path, payment, format="json").status_code, 200)
        self.assertEqual(self.client.post(f"/api/payroll/drafts/{december['draftId']}/finalize/").status_code, 409)
        refreshed = self.dated_draft("2026-12-01", "2026-12-15").json()
        self.assertEqual(refreshed["loanPlan"]["GUARD-01"]["loans"], {})

    def test_dated_draft_requires_split_at_october_end(self):
        response = self.dated_draft("2026-10-25", "2026-11-05")
        self.assertEqual(response.status_code, 400)
        self.assertIn("Split", response.json()["detail"])

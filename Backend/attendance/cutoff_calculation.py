"""Show the saved payroll calculation beside the matching cutoff attendance."""
from django.db.models import F

from .merge import normalized
from .models import FinalizedPayroll, PayrollDraft
from .payroll_ledger import employee_posting_rows
from .payroll import RECONCILIATION_FIELDS, amount, money
from .payroll_breakdown import item_label
from .payroll_matching import CutoffMatcher
from .payroll_testing import testing_draft_query


CONTRIBUTION_FIELDS = {
    "sss": ("SSS contribution", "AF"),
    "philhealth": ("PhilHealth contribution", "AH"),
    "pagibig": ("Pag-IBIG contribution", "AU"),
}
PAY_FIELDS = (*RECONCILIATION_FIELDS, "knownDeductions", "sssEmployerShare", "withholdingTax", *CONTRIBUTION_FIELDS)
STAFF_STATUTORY_LABELS = {labels[0] for labels in CONTRIBUTION_FIELDS.values()} | {"Withholding tax"}


def payroll_values(entry):
    if entry.get("attendanceNeedsRecalculation"):
        return dict.fromkeys(PAY_FIELDS)
    values = {field: entry.get(field) for field in RECONCILIATION_FIELDS}
    deductions = entry.get("deductions", {})
    values["knownDeductions"] = values["totalDeductions"]
    if values["knownDeductions"] is None and deductions:
        values["knownDeductions"] = sum(amount(value) for value in deductions.values() if value is not None)
    values["withholdingTax"] = deductions.get("Withholding tax", deductions.get("withholdingTax"))
    values["sssEmployerShare"] = entry.get("sssEmployerShare")
    for field, (staff, smco) in CONTRIBUTION_FIELDS.items():
        values[field] = deductions.get(staff, deductions.get(smco))
    return values


def add_amount(totals, field, value):
    if value is None:
        totals[field] = None
    elif totals.get(field, 0) is not None:
        totals[field] = totals.get(field, 0) + amount(value)


def register_amounts(totals):
    return {field: money(value) if value is not None else None for field, value in totals.items()}


def cutoff_calculation(cutoff, rows):
    draft = (
        PayrollDraft.objects.filter(results__sourceCutoffId=cutoff.pk)
        .exclude(testing_draft_query())
        .filter(finalization__source_draft__isnull=True)
        .annotate(finalized_at=F("finalization__finalized_at"))
        .order_by(F("finalized_at").desc(nulls_last=True), "-pk")
        .first()
    )
    if draft is None:
        return None, {}

    finalization = draft.finalization if draft.finalized_at is not None else None
    results = finalization.snapshot if finalization else draft.results
    postings = {
        posting.subject_employee_id: posting
        for posting in FinalizedPayroll.objects.filter(
            source_draft__results__sourceCutoffId=cutoff.pk, reversed_at__isnull=True,
        )
    }
    entries = [entry for entry in results["employees"] if normalized(entry.get("employeeId")) not in postings]
    for posting in postings.values():
        entries.extend(posting.snapshot["employees"])
    matcher = CutoffMatcher(rows)
    amounts = {}
    payslip_details = {}
    staff = results.get("payrollLayout") == "staff"
    staff_register = {}
    unavailable_sss_rows = {}
    rows_by_employee = {}
    entry_postings = {}
    attendance_recalculation = {}
    overridden_workbook_amounts = {}
    unmatched = 0
    for entry in entries:
        employee, _ = matcher.match(entry.get("employeeId"), entry["employeeName"])
        if not employee:
            unmatched += 1
            continue
        key = (employee.number, employee.name)
        rows_by_employee.setdefault(key, []).append(entry)
        if entry.get("attendanceNeedsRecalculation"):
            attendance_recalculation[key] = entry["attendanceNeedsRecalculation"]
        if entry.get("amountOverrides"):
            totals = overridden_workbook_amounts.setdefault(key, {})
            overridden_lines = {(edit["group"], edit["key"]) for edit in entry["amountOverrides"]}
            for group, label in overridden_lines:
                value = entry[group].get(label)
                add_amount(totals, f"{group}:{item_label(label).strip().upper()}", value)

        posting = postings.get(normalized(entry.get("employeeId")), finalization)
        if posting:
            entry_postings[key] = posting
        totals = amounts.setdefault(key, {**dict.fromkeys(PAY_FIELDS, 0), "knownDeductions": None})
        for field, value in payroll_values(entry).items():
            if field == "knownDeductions":
                if value is not None:
                    totals[field] = (totals[field] or 0) + amount(value)
                continue
            add_amount(totals, field, value)
        if posting and entry.get("employeeId"):
            details = payslip_details.setdefault(key, {
                "employeeId": entry["employeeId"],
                "employeeName": entry["employeeName"],
                "detachments": set(),
                "earnings": {},
                "deductions": {},
            })
            if entry.get("detachment"):
                details["detachments"].add(entry["detachment"])
            for category in ("earnings", "deductions"):
                for label, value in entry.get(category, {}).items():
                    add_amount(details[category], item_label(label), value)
        if entry.get("netPay") is None and any(
            issue.get("code") == "staff_sss_unavailable" for issue in entry.get("staffIssues", [])
        ):
            unavailable_sss_rows.setdefault(key, set()).add(entry["registerRow"])
        if staff:
            register = staff_register.setdefault(key, {"days": {}, "earnings": {}, "deductions": {}})
            hours = entry.get("registerRegularHours")
            add_amount(register["days"], "regularDays", amount(hours) / 8 if hours is not None else None)
            for category in ("earnings", "deductions"):
                for label, value in entry.get(category, {}).items():
                    if category == "earnings" or label not in STAFF_STATUTORY_LABELS:
                        add_amount(register[category], label, value)

    payslips = {}
    for key, details in payslip_details.items():
        if any(amounts[key][field] is None for field in RECONCILIATION_FIELDS):
            continue
        posting = entry_postings[key]
        payslips[key] = {
            "employeeId": details["employeeId"],
            "employeeName": details["employeeName"],
            "detachment": ", ".join(sorted(details["detachments"])),
            "periodStart": posting.period_start.isoformat(),
            "periodEnd": posting.period_end.isoformat(),
            "payDate": posting.snapshot.get("statutorySchedule", {}).get("payDate", ""),
            **{
                category: [{"label": label, "amount": money(value)}
                           for label, value in details[category].items() if value]
                for category in ("earnings", "deductions")
            },
        }

    posting_actions = {}
    for key, employee_rows in rows_by_employee.items():
        employee_id = normalized(employee_rows[0].get("employeeId"))
        if not employee_id or {normalized(row.get("employeeId")) for row in employee_rows} != {employee_id}:
            continue
        posting = entry_postings.get(key)
        if posting:
            if posting.source_draft_id:
                posting_actions[key] = {"draftId": posting.source_draft_id, "employeeId": employee_id,
                                        "postingId": posting.pk}
            continue
        try:
            employee_posting_rows(results, employee_rows, cutoff.latest_upload.period)
        except ValueError as exc:
            posting_actions[key] = {"draftId": draft.pk, "employeeId": employee_id, "blocker": str(exc)}
        else:
            posting_actions[key] = {"draftId": draft.pk, "employeeId": employee_id}

    return {
        "hasEmployeePostings": bool(postings),
        "payrollLayout": results.get("payrollLayout"),
        "hasPayrollPeriodDates": bool(draft.results.get("payrollPeriodDates")),
        "hasNegativeNetPay": any(entry.get("netPay") is not None and amount(entry["netPay"]) < 0
                                 for entry in draft.results["employees"]),
        "draftId": draft.pk, "period": cutoff.latest_upload.period, "dtrPeriod": results.get("dtrPeriod"),
        "isFinalized": draft.finalized_at is not None, "unmatchedRegisterRows": unmatched,
        "employeesWithUnavailableNetPay": sum(totals["netPay"] is None for totals in amounts.values()),
    }, {
        key: {
            **register_amounts(totals),
            **({"attendanceNeedsRecalculation": attendance_recalculation[key]} if key in attendance_recalculation else {}),
            **({"overrideAmounts": register_amounts(overridden_workbook_amounts[key])}
               if key in overridden_workbook_amounts else {}),
            **({"draftRegisterRows": sorted({entry["registerRow"] for entry in rows_by_employee[key]
                                             if entry.get("registerRow") is not None})}
               if key not in entry_postings else {}),
            **({"finalizedPayslip": payslips[key]} if key in payslips else {}),
            **({"employeePosting": posting_actions[key]} if key in posting_actions else {}),
            **({"unavailableSssRegisterRows": sorted(unavailable_sss_rows[key])}
               if key in unavailable_sss_rows else {}),
            **({
                "staffRegister": {
                    **register_amounts(staff_register[key]["days"]),
                    "earnings": register_amounts(staff_register[key]["earnings"]),
                    "deductions": register_amounts(staff_register[key]["deductions"]),
                },
            } if staff else {}),
        }
        for key, totals in amounts.items()
    }

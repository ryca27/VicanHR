"""Present a saved draft row for review and after amount adjustments."""
from .payroll import amount, reconciliation_differences
from .payroll_breakdown import calculated_breakdown, item_label


def can_override_line(row, key):
    return not key.startswith("loan:") and key not in row.get("allocatedExpenses", {})


def draft_employee_response(employee):
    employee = {key: value for key, value in employee.items() if key != "calculationItems"}
    if employee.get("attendanceNeedsRecalculation"):
        employee = {**employee, "grossPay": None, "totalDeductions": None, "netPay": None}
    differences = reconciliation_differences(employee)
    issues = list(employee.get("staffIssues", []))
    issues.extend({
        "code": "statutory_tax_review", "reason": warning,
        "action": "Verify the applicable wage order and employee classification before approval.",
    } for warning in employee.get("statutory", {}).get("warnings", []))
    if employee.get("unallocatedExpenses"):
        issues.append({
            "code": "unallocated_expenses",
            "reason": "Some expenses exceed the available take-home pay across detachments.",
            "action": "Review the remaining expenses before approving this draft.",
            "fields": list(employee["unallocatedExpenses"]),
        })
    if amount(employee["netPay"]) < 0:
        issues.append({
            "code": "negative_net_pay",
            "reason": "Net pay is negative. Deductions exceed gross pay.",
            "action": "Verify gross pay and deductions before approving.",
            "fields": ["netPay"],
        })
    affected_fields = [field for field, value in differences.items() if amount(value)]
    if affected_fields:
        issues.append({
            "code": "register_difference",
            "reason": "Calculated pay differs from the payroll register.",
            "action": "Compare the calculated and register amounts and review the source values before approving.",
            "fields": affected_fields,
        })
    if not employee["deductionsMatched"]:
        issues.append({
            "code": "deductions_match_missing",
            "reason": "No matching employee entry was found in the deductions workbook.",
            "action": "Check the workbook name and confirm whether the register deductions should be used.",
        })
    return {
        **employee,
        "employeeType": employee.get("employeeType") or employee.get("statutory", {}).get("employeeType"),
        "breakdown": calculated_breakdown(employee),
        "overrideChoices": [
            {"group": group, "key": key, "label": item_label(key), "amount": value}
            for group in ("earnings", "deductions")
            for key, value in employee.get(group, {}).items()
            if can_override_line(employee, key)
        ],
        "differences": differences,
        "issues": issues,
    }

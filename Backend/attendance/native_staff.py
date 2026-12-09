"""Calculate staff payroll using saved attendance and approved source inputs."""
import json
from collections import defaultdict
from decimal import Decimal

from rest_framework import serializers

from .holiday_pay import ApprovedHolidayWork, holiday_pay
from .importer import HOURS
from .merge import normalized
from .payroll import amount, money, render_employee
from .payroll_period import period_bounds
from .staff_payroll import STAFF_PREMIUM_RATES, staff_hourly_rate, staff_lateness_amount
from .statutory import EMPLOYEE_TYPES, StatutoryEmployee, StatutoryInputs, calculate_statutory, money_field


APPROVED_PREMIUMS = {
    "workedDayOffPay": ("wdoHours", "Worked Day Off Pay"),
    "breaktimePay": ("btrHours", "Breaktime Pay"),
}


class ApprovedPremiums(serializers.Serializer):
    workedDayOffPay = money_field(required=False)
    breaktimePay = money_field(required=False)


class ApprovedPayOverrides(serializers.Serializer):
    basicPay = money_field(required=False)
    regularOvertimeRate = serializers.DecimalField(max_digits=12, decimal_places=4, min_value=Decimal(0), required=False)
    nightDifferentialRate = serializers.DecimalField(max_digits=12, decimal_places=4, min_value=Decimal(0), required=False)


class StaffCalculationEmployee(StatutoryEmployee):
    registerRow = None
    employeeId = serializers.CharField(max_length=80)
    employeeType = serializers.ChoiceField(tuple(kind for kind in EMPLOYEE_TYPES if kind != "security_guard"))
    dailyRate = money_field(positive=True)
    approvedPremiums = ApprovedPremiums(required=False)
    holidayWork = ApprovedHolidayWork(many=True, required=False, max_length=31)
    approvedPayOverrides = ApprovedPayOverrides(required=False)
    lateOrUndertimeMinutes = serializers.DecimalField(max_digits=10, decimal_places=4, min_value=Decimal(0), required=False)

    def validate_employeeId(self, value):
        return normalized(value)


class StaffCalculationInputs(StatutoryInputs):
    profile_key = "employeeId"
    contributionsOnly = None
    taxExemptEmployeeTypes = None
    employees = StaffCalculationEmployee(many=True, allow_empty=False, max_length=5000)

    def validate(self, attrs):
        attrs["taxExemptEmployeeTypes"] = []
        return super().validate(attrs)


def saved_items(workbooks):
    by_employee = defaultdict(list)
    for workbook in workbooks:
        if workbook["unmatched"]:
            raise ValueError(f"Resolve unmatched payroll items in {workbook['filename']} before calculating.")
        for item in workbook["matched"]:
            key = normalized(item["employeeId"]), normalized(item["employeeName"])
            by_employee[key].append((workbook["documentType"], item))
    return by_employee


def calculate_staff_from_cutoff(cutoff, attendance, workbooks, inputs):
    period = cutoff.latest_upload.period
    start, end = period_bounds(period)
    month = inputs["contributionMonth"]
    if (end.year, end.month) != (month.year, month.month):
        raise ValueError("Use the month in which the selected cutoff ends for government contributions.")
    if inputs["payDate"] < end:
        raise ValueError("The approved pay date must be on or after the selected cutoff end date.")
    profiles = {profile["employeeId"]: profile for profile in inputs["employees"]}
    items = saved_items(workbooks)
    employees = []
    for index, row in enumerate(attendance, start=8):
        employee_id = normalized(row.get("EMPLOYEE NO."))
        employee_name = row["EMPLOYEE NAME"]
        profile = profiles.pop(employee_id, None)
        if not employee_id or not profile or normalized(profile["employeeName"]) != normalized(employee_name):
            raise ValueError(f"Supply a unique approved profile matching the saved employee ID and name for {employee_name}.")
        try:
            employees.append(calculate_staff_employee(
                row, profile, inputs, items[employee_id, normalized(employee_name)], index,
                row.get("detachment") or cutoff.latest_upload.branch, (start, end),
            ))
        except ValueError as exc:
            raise ValueError(f"Employee {employee_id}: {exc}") from exc
    if not employees:
        raise ValueError("Upload attendance for this cutoff before calculating payroll.")
    if profiles:
        raise ValueError("The approved inputs include employees outside the selected cutoff.")
    return {
        "sourceCutoffId": cutoff.pk, "cutoffPeriod": period, "dtrPeriod": period,
        "payrollLayout": "staff", "calculationSource": "saved_cutoff",
        "statutorySchedule": {
            field: str(inputs[field]) for field in
            ("payDate", "contributionMonth", "payFrequency", "contributionShareThroughCutoff")
        },
        "employees": employees,
    }


def calculate_staff_employee(row, profile, config, items, index, detachment, period):
    def hours(field):
        return amount(row.get(HOURS[field]))

    for field in ("regularHours", *(field for field, _ in STAFF_PREMIUM_RATES.values())):
        if row.get(HOURS[field]) is None:
            raise ValueError(f"Confirm the missing attendance value for {HOURS[field]}.")

    daily = profile["dailyRate"]
    hourly = staff_hourly_rate(daily)
    overrides = profile.get("approvedPayOverrides", {})
    basic = overrides.get("basicPay", hours("regularHours") * hourly)
    earnings = {"Basic pay": basic}
    override_fields = {"Regular overtime": "regularOvertimeRate", "Night differential": "nightDifferentialRate"}
    for label, rate_override in override_fields.items():
        field, multiplier = STAFF_PREMIUM_RATES[label]
        earnings[label] = hours(field) * overrides.get(rate_override, hourly * multiplier)
    holiday_work = profile.get("holidayWork", [])
    if sum(day["regularHoursIncludedInBasic"] for day in holiday_work) * hourly > basic:
        raise ValueError("Holiday pay already counted cannot exceed the approved basic pay.")
    holiday_earnings = holiday_pay(holiday_work, hours, hourly, period)
    earnings.update(holiday_earnings)
    overtime = sum(earnings[label] for label in override_fields) + sum(holiday_earnings.values())
    premiums = profile.get("approvedPremiums", {})
    for key, (field, label) in APPROVED_PREMIUMS.items():
        if hours(field) and key not in premiums:
            raise ValueError(f"Confirm the approved amount for {label}, including zero where applicable.")
        if key in premiums:
            earnings[label] = premiums[key]

    statutory_labels = {
        "SSS CONTRIBUTION", "PHILHEALTH CONTRIBUTION", "PHIC CONTRIBUTION",
        "PAG-IBIG CONTRIBUTION", "PAGIBIG CONTRIBUTION", "WITHHOLDING TAX",
    }
    deductions = {}
    late_minutes = profile.get("lateOrUndertimeMinutes", Decimal(0))
    for kind, item in items:
        target = deductions if kind == "expenses" else earnings
        label = item["label"]
        if kind == "expenses" and normalized(label) in statutory_labels:
            raise ValueError(f"Remove {label} from the expense upload. Payroll calculates that deduction.")
        if late_minutes and kind == "expenses" and normalized(label) in {
            "ABSENCES | LATE", "LATENESS", "LATE", "UNDERTIME", "LATE/UT", "LATE / UT",
        }:
            raise ValueError("Lateness or undertime is already included in the cutoff expenses. Reconcile the two sources.")
        if kind == "allowances" and normalized(label) == "BASIC PAY":
            raise ValueError("Remove Basic Pay from the allowance upload. Payroll calculates basic pay from hours and rate.")
        target[label] = target.get(label, Decimal(0)) + amount(item["amount"])

    if late_minutes:
        deductions["Lateness and undertime"] = staff_lateness_amount(daily, late_minutes)

    taxable_extras = profile["otherTaxableRegularPay"] + profile["otherTaxableSupplementaryPay"]
    if taxable_extras > max(Decimal(0), sum(earnings.values()) - basic - overtime):
        raise ValueError("Approved taxable additions exceed the remaining uploaded earnings and premiums.")
    statutory = calculate_statutory(config, profile, daily, basic, overtime)
    for key, label in (
        ("sss", "SSS contribution"), ("philhealth", "PhilHealth contribution"), ("pagibig", "Pag-IBIG contribution"),
    ):
        deductions[label] = amount(statutory["employeeContributions"][key])
    deductions["Withholding tax"] = amount(statutory["withholdingTax"])

    return render_employee({
        "registerRow": index, "employeeId": profile["employeeId"], "employeeName": row["EMPLOYEE NAME"],
        "detachment": detachment, "employeeType": profile["employeeType"], "profilePayBasis": "DAILY",
        "profileDailyRate": money(daily), "registerRegularHours": str(hours("regularHours")),
        "deductionsMatched": True, "earnings": earnings, "deductions": deductions,
        "sssEmployerShare": None,
        "registerAmounts": {"grossPay": None, "totalDeductions": None, "netPay": None},
        "statutory": statutory,
        "holidayWork": json.loads(json.dumps(holiday_work, default=str)),
        "calculationItems": items,
    })

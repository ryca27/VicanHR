"""Replay the staff payroll register and reconcile its source workbooks."""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal

from openpyxl.utils.cell import column_index_from_string

from .merge import normalized
from .payroll import amount, money, render_employee
from .payroll_breakdown import line_item
from .payroll_period import period_bounds
from .payroll_matching import CutoffMatcher, employee_number, name_tokens, name_variants
from .statutory import calculate_contributions, calculate_statutory

ALLOWANCES = {
    "Meal allowance": ("MEAL ALLOWANCE",),
    "Other allowance": ("ALLOWANCE",),
    "Transport allowance": ("TRANSPO ALLOWANCE",),
    "SSS loan refunds": ("SSS SALARY LOAN REFUND", "SSS CALAMITY LOAN REFUND"),
}
DEDUCTIONS = {
    "SSS loans": ("SSS SALARY LOAN", "SSS CALAMITY LOAN", "SSS EMERGENCY LOAN",
                  "SSS CONSOLIDATED LOAN", "SSS CONSOLIDATED LOAN DP"),
    "Pag-IBIG loans": ("PAGIBIG SALARY LOAN", "PAGIBIG CALAMITY LOAN", "PAGIBIG SAFE LOAN"),
    "Cash bond": ("CASH BOND",),
    "Vehicle loan": ("MOTORCYCLE | CAR LOAN",),
    "Cash advance": ("CASH ADVANCE",),
    "Absence and lateness": ("ABSENCES | LATE",),
    "BenLife insurance": ("BENLIFE INSURANCE",),
    "Raincoat and boots": ("RAIN COAT | BOOTS",),
    "Store and revolving fund": ("RF", "MISC"),
    "Security license": ("SECURITY LICENSE",),
    "SOGCC loan": ("SOGCC LOAN",),
    "SOGCC investment": ("SOGCC INVESTMENT",),
    "Basketball uniform": ("BASKETBALL UNIFORM",),
}
HOURS = {
    "Regular hours": ("H", 3, 8),
    "Regular overtime hours": ("M", 4, 1),
    "Night differential hours": ("V", 5, 1),
    "Legal holiday overtime hours": ("P", 9, 1),
    "Special holiday overtime hours": ("S", 11, 1),
}


STAFF_HOURS_PER_DAY = Decimal(8)
STAFF_PREMIUM_RATES = {
    "Regular overtime": ("overtimeHours", Decimal("1.25")),
    "Legal holiday overtime": ("legalHolidayOtHours", Decimal("2.60")),
    "Special holiday overtime": ("specialHolidayOtHours", Decimal("1.69")),
    "Night differential": ("nightDifferentialHours", Decimal("0.10")),
}


def staff_hourly_rate(daily_rate):
    return daily_rate / STAFF_HOURS_PER_DAY


def staff_lateness_amount(daily_rate, minutes):
    return minutes * (staff_hourly_rate(daily_rate) / 60)


def staff_layout(sheet):
    return normalized(sheet["BM5"].value) == "NET PAY" and normalized(sheet["H5"].value) == "NO."


def read_attendance(book):
    sheet = book["SUMMARY"]
    if tuple(normalized(c.value) for c in sheet[9][1:3]) != ("EMPLOYEE NO.", "EMPLOYEE NAME"):
        raise ValueError("Expected the staff DTR SUMMARY headers on row 9.")
    attendance = {}
    names = defaultdict(set)
    for row in sheet.iter_rows(min_row=10, values_only=True):
        if not isinstance(row[0], int) or not normalized(row[1]):
            continue
        employee_id = normalized(row[1])
        if employee_id in attendance:
            raise ValueError("Duplicate employee ID in the staff DTR SUMMARY.")
        attendance[employee_id] = row
        for name in name_variants(row[2]):
            names[name].add(employee_id)
    return str(sheet["C6"].value or "").strip(), attendance, names


def read_profiles(book):
    types = {}
    for row in book["1 - Employee Types"].iter_rows(min_row=5, max_col=3, values_only=True):
        if normalized(row[0]):
            types[normalized(row[0])] = (normalized(row[1]), normalized(row[2]))
    sheet = book["2 - Employees"]
    if normalized(sheet["A4"].value) != "EMPLOYEE ID" or normalized(sheet["F4"].value) != "BASIC PAY (PHP)":
        raise ValueError("Expected the employee payroll profile headers on row 4.")
    profiles = defaultdict(list)
    for row in sheet.iter_rows(min_row=5, max_col=8, values_only=True):
        if normalized(row[0]):
            profiles[normalized(row[0])].append(row)
    return profiles, types


def adjustment_rows(book):
    seen_tabs = set()
    for sheet in book.worksheets:
        tab = normalized(sheet.title)
        if tab in seen_tabs:
            raise ValueError(f"Duplicate worksheet category: {sheet.title}.")
        seen_tabs.add(tab)
        rows = iter(sheet.iter_rows(max_col=3, values_only=True))
        if tuple(map(normalized, next(rows, ()))) != ("EMPLOYEE ID", "EMPLOYEE NAME", "AMOUNT"):
            raise ValueError(f"Unexpected staff adjustment headers in worksheet {sheet.title}.")
        seen = set()
        for number, (raw_id, raw_name, raw_value) in enumerate(rows, 2):
            identifier = employee_number(raw_id)
            name = str(raw_name or "").strip()
            if raw_value is None or not str(raw_value).strip() or normalized(identifier or name) in ("", "TOTAL", "GRAND TOTAL"):
                continue
            identity = ("id", identifier) if identifier else ("name", normalized(name))
            if identity in seen:
                raise ValueError(f"Duplicate employee in staff adjustment worksheet {sheet.title}.")
            seen.add(identity)
            try:
                value = amount(raw_value)
            except ValueError as exc:
                raise ValueError(f"Worksheet {sheet.title}, row {number}: enter a valid amount.") from exc
            yield tab, number, identifier, name, value


def read_adjustments(book, matcher):
    entries = defaultdict(dict)
    for tab, _, identifier, name, value in adjustment_rows(book):
        employee, _ = matcher.match(identifier, name)
        key = employee.number if employee and employee.number else ("unmatched", identifier, name)
        if tab in entries[key]:
            raise ValueError(f"More than one row matches the same employee in worksheet {tab}.")
        entries[key][tab] = value
    return entries


def issue(code, reason, action):
    return {"code": code, "reason": reason, "action": action}


def workbook_amount(value):
    if value is None or isinstance(value, str) and value.startswith("#"):
        return None
    return amount(value)


def read_register(sheet, formulas):
    rows = sheet.iter_rows(min_row=8)
    formula_rows = formulas.iter_rows(min_row=8)
    for number, (row, source) in enumerate(zip(rows, formula_rows), 8):
        if not isinstance(row[1].value, int) or not normalized(row[2].value):
            continue

        def cell(column):
            return row[column_index_from_string(column) - 1].value

        def value(column):
            return amount(cell(column))

        def calculate(column, calculated):
            original = source[column_index_from_string(column) - 1]
            return calculated if original.data_type == "f" else amount(original.value)

        rate = value("G")
        hourly = staff_hourly_rate(rate)
        basic = calculate("I", rate * value("H"))
        earnings = {
            "Basic pay": basic,
            "Meal allowance": value("J"),
            "Other allowance": value("K"),
            "Transport allowance": value("L"),
            "Regular overtime": value("M") * calculate("N", hourly * STAFF_PREMIUM_RATES["Regular overtime"][1]),
            "Legal holiday overtime": value("P") * calculate("Q", hourly * STAFF_PREMIUM_RATES["Legal holiday overtime"][1]),
            "Special holiday overtime": value("S") * calculate("T", hourly * STAFF_PREMIUM_RATES["Special holiday overtime"][1]),
            "Night differential": value("V") * calculate("W", hourly * STAFF_PREMIUM_RATES["Night differential"][1]),
            "Special holiday premium": value("Y"),
            "SSS loan refunds": value("Z"),
            **{f"Other earnings ({column})": value(column) for column in ("AA", "AB", "AC", "AD")},
        }
        deductions = {label: value(column) for label, column in {
            "Pag-IBIG contribution": "AM", "SSS loans": "AN", "Pag-IBIG loans": "AO",
            "Cash bond": "AP", "Vehicle loan": "AQ", "Cash advance": "AR", "Absence": "AS",
            "BenLife insurance": "AT", "Withholding tax": "AU", "Raincoat and boots": "AV",
            "Other Pag-IBIG": "AW", "Other deductions": "AX", "Store and revolving fund": "BD",
            "Security license": "BE", "SOGCC loan": "BF", "SOGCC investment": "BG",
            "T-shirt": "BH", "Miscellaneous": "BI", "Donation": "BJ", "Basketball uniform": "BK",
        }.items()}
        sss = workbook_amount(cell("AH"))
        sss_unavailable = sss is None and source[column_index_from_string("AH") - 1].value is not None
        deductions.update({
            "SSS contribution": sss or Decimal(0),
            "PhilHealth contribution": calculate("AL", basic * Decimal("0.025")),
            "Lateness": staff_lateness_amount(rate, value("AY")),
        })
        saved = {field: workbook_amount(cell(column)) for field, column in
                 (("grossPay", "AE"), ("totalDeductions", "BB"), ("otherDeductions", "BL"), ("netPay", "BM"))}
        other_deductions = saved.pop("otherDeductions")
        if saved["totalDeductions"] is not None and other_deductions is not None:
            saved["totalDeductions"] += other_deductions
        else:
            saved["totalDeductions"] = None

        yield {
            "employeeName": str(row[2].value).strip(),
            "registerRow": number,
            "registerRegularHours": str(value("H") * 8),
            "dailyRate": rate,
            "sssEmployerShare": workbook_amount(cell("AI")),
            "earnings": earnings,
            "deductions": deductions,
            "registerAmounts": saved,
            "attendanceInputs": {label: value(column) * factor for label, (column, _, factor) in HOURS.items()},
            "sssUnavailable": sss_unavailable,
            "staffIssues": [],
        }


def profile_matches_dtr(row, dtr_name):
    name = name_tokens(row[1]) + name_tokens(row[2])
    dtr = name_tokens(dtr_name)
    return bool(name_tokens(row[1]) and name_tokens(row[2])
                and dtr[:len(name)] == name and len(dtr) - len(name) <= 1)


def profile_for_row(profiles, types, dtr_name, cutoff_start, cutoff_end, entry):
    name_matches = [row for row in profiles if profile_matches_dtr(row, dtr_name)]
    applicable = [
        row for row in name_matches if isinstance(row[6], datetime) and row[6].date() <= cutoff_start
        and (row[7] is None or isinstance(row[7], datetime) and row[7].date() >= cutoff_end)
    ]
    rate_matches = [row for row in applicable if money(amount(row[5])) == money(entry["dailyRate"])]
    candidates = rate_matches or applicable
    if len(candidates) != 1:
        entry["staffIssues"].append(issue(
            "staff_profile_review", "The employee profile does not identify a unique rate for the DTR cutoff.",
            "Verify the employee name, pay rate and effective dates.",
        ))
        return
    row = candidates[0]
    employee_type = normalized(row[4])
    basis, tax = types.get(employee_type, ("", ""))
    entry.update(detachment=str(row[3] or ""), employeeType=employee_type, profileDailyRate=money(amount(row[5])),
                 profilePayBasis=basis, profileTaxTreatment=tax)
    if not rate_matches or basis != "DAILY":
        entry["staffIssues"].append(issue(
            "staff_profile_rate", "Register basic pay uses a different rate or pay basis from the employee profile.",
            "Verify the register override and the employee's effective pay rate.",
        ))


def workbook_item_category(tab, is_expense):
    if any(word in name_tokens(tab) for word in ("REFUND", "REFUNDS", "ADJUSTMENT", "ADJUSTMENTS")):
        return "Adjustment"
    return "Expense" if is_expense else "Allowance"


def workbook_items(expenses, earnings):
    return [
        line_item(workbook_item_category(tab, is_expense), tab, money(value))
        for is_expense, values in ((True, expenses), (False, earnings))
        for tab, value in values.items() if value
    ]


def source_differences(entries, adjustments, mapping, kind):
    differences = []
    for label, tabs in mapping.items():
        source_total = sum(adjustments.get(tab, Decimal(0)) for tab in tabs)
        columns = ("Absence", "Lateness") if label == "Absence and lateness" else (label,)
        register_total = sum(entry[kind][column] for entry in entries for column in columns)
        if money(source_total) != money(register_total):
            differences.append(label)
    mapped_tabs = {tab for tabs in mapping.values() for tab in tabs}
    differences.extend(tab for tab, total in adjustments.items() if tab not in mapped_tabs and total)
    return differences


def format_entry(entry):
    unavailable = entry.pop("sssUnavailable")
    if unavailable:
        entry["staffIssues"].append(issue(
            "staff_sss_unavailable", "The register has no usable saved SSS lookup result.",
            "Supply the approved SSS employee deduction to resolve net pay.",
        ))
    attendance_inputs = entry.pop("attendanceInputs")
    entry["registerAttendanceInputs"] = {key: str(value) for key, value in attendance_inputs.items()}
    return render_employee(entry, unavailable_deductions=unavailable)


def apply_staff_statutory(config, by_row, entries):
    """Calculate one statutory amount per employee across register and correction rows."""
    primary = entries[0]
    matches = [by_row[row["registerRow"]] for row in entries if row["registerRow"] in by_row]
    if len(matches) != 1:
        raise ValueError(f"Supply one statutory profile for the employee on staff register row {primary['registerRow']}.")
    profile = matches[0]
    target = next(row for row in entries if row["registerRow"] == profile["registerRow"])
    employee_types = {entry.get("employeeType", "").lower().replace(" ", "_") for entry in entries}
    if (normalized(profile["employeeName"]) != normalized(target["employeeName"])
            or employee_types != {profile["employeeType"]}):
        raise ValueError(f"Statutory name or employee type does not match staff register row {target['registerRow']}.")
    contributions_only = config.get("contributionsOnly", False)
    if not contributions_only and any(row.get("profilePayBasis") != "DAILY" or not amount(row.get("profileDailyRate")) for row in entries):
        raise ValueError(f"Supply a verified daily pay profile for staff register row {target['registerRow']}.")
    try:
        calculated = ({
            **calculate_contributions(config, profile),
            "employeeType": profile["employeeType"],
            "withholdingTax": money(sum(row["deductions"]["Withholding tax"] for row in entries)),
            "taxTreatmentSource": "register",
        } if contributions_only else calculate_statutory(
            config, profile, max(amount(row["profileDailyRate"]) for row in entries),
            sum(row["earnings"]["Basic pay"] for row in entries),
            sum(row["earnings"]["Regular overtime"] for row in entries),
        ))
    except ValueError as exc:
        raise ValueError(f"Staff register row {target['registerRow']}: {exc}") from exc

    labels = {"sss": "SSS contribution", "philhealth": "PhilHealth contribution", "pagibig": "Pag-IBIG contribution"}
    for entry in entries:
        for label in labels.values():
            entry["deductions"][label] = Decimal(0)
        if not contributions_only:
            entry["deductions"]["Withholding tax"] = Decimal(0)
        entry["sssUnavailable"] = False
        entry["sssEmployerShare"] = Decimal(0)
    target["deductions"].update({
        label: amount(calculated["employeeContributions"][key]) for key, label in labels.items()
    })
    if not contributions_only:
        target["deductions"]["Withholding tax"] = amount(calculated["withholdingTax"])
    target["sssEmployerShare"] = amount(calculated["monthlyContributions"]["sss"]["employer"])
    target["statutory"] = calculated
    return profile["registerRow"]


def calculate_staff_register(register, formulas, deduction_book, dtr_book, allowance_book, profile_book, *,
                             statutory=None, cutoff_period=None):
    sheet = register.active
    register_period = str(sheet["C4"].value or "").strip()
    period = cutoff_period or register_period
    if not period:
        raise ValueError("Select a saved cutoff or provide a payroll register period.")
    dtr_period, attendance, names = read_attendance(dtr_book)
    dtr_dates = period_bounds(dtr_period)
    cutoff_start, cutoff_end = period_bounds(cutoff_period) if cutoff_period else dtr_dates
    profiles, types = read_profiles(profile_book)
    # The register sometimes abbreviates a compound given name. Accept that alias
    # only when the profile confirms the full name on the same DTR employee ID.
    for employee_id, dtr in attendance.items():
        for profile in profiles[employee_id]:
            if profile_matches_dtr(profile, dtr[2]):
                last_name = name_tokens(profile[1])
                first_name = name_tokens(profile[2])
                names[last_name + first_name[:1]].add(employee_id)
    matcher = CutoffMatcher({"EMPLOYEE NO.": key, "EMPLOYEE NAME": row[2]} for key, row in attendance.items())
    deductions = read_adjustments(deduction_book, matcher)
    allowances = read_adjustments(allowance_book, matcher)
    entries = list(read_register(sheet, formulas.active))
    if not entries:
        raise ValueError("The staff payroll register has no employee rows.")

    by_employee = defaultdict(list)
    for entry in entries:
        candidates = set().union(*(names[name] for name in name_variants(entry["employeeName"])))
        entry["deductionsMatched"] = False
        if len(candidates) != 1:
            entry["staffIssues"].append(issue(
                "staff_identity_review", "The register name has no unique match in the staff DTR.",
                "Verify the employee ID before reconciling profile, attendance and adjustments.",
            ))
            continue
        employee_id = candidates.pop()
        by_employee[employee_id].append(entry)
        entry["employeeId"] = employee_id
        entry["deductionsMatched"] = employee_id in deductions
        profile_for_row(profiles[employee_id], types, attendance[employee_id][2], cutoff_start, cutoff_end, entry)

    for employee_id, group in by_employee.items():
        first = group[0]
        first["sourceItems"] = workbook_items(deductions[employee_id], allowances[employee_id])
        dtr = attendance[employee_id]
        actual = {label: amount(dtr[index]) for label, (_, index, _) in HOURS.items()}
        first["dtrAttendanceInputs"] = {key: str(value) for key, value in actual.items()}
        differences = [
            label for label, hours in actual.items()
            if money(sum(entry["attendanceInputs"][label] for entry in group)) != money(hours)
        ]
        if differences:
            first["staffIssues"].append(issue(
                "staff_attendance_difference", f"DTR differs from the combined register rows for {', '.join(differences)}.",
                "Review the cutoff and any manual attendance adjustments.",
            ))
        for source, mapping, kind in ((allowances, ALLOWANCES, "earnings"), (deductions, DEDUCTIONS, "deductions")):
            differences = source_differences(group, source[employee_id], mapping, kind)
            if differences:
                first["staffIssues"].append(issue(
                    f"staff_{kind}_source_difference",
                    f"The source workbook differs from the combined register rows for {', '.join(differences)}.",
                    "Confirm the amounts and how they were assigned to the register rows.",
                ))

    if statutory:
        if sum(map(len, by_employee.values())) != len(entries):
            raise ValueError("Resolve unmatched staff employees before calculating statutory deductions.")
        by_row = {profile["registerRow"]: profile for profile in statutory["employees"]}
        consumed = {apply_staff_statutory(statutory, by_row, group) for group in by_employee.values()}
        if consumed != by_row.keys():
            raise ValueError("Statutory profiles include rows outside the staff register.")

    warnings = [
        ("Statutory deductions use the supplied approved employee profiles and monthly bases."
         if statutory else
         "SSS uses the register's saved lookup results. Special holiday premium and withholding use saved inputs."),
        "Employee profiles, DTR, allowances and deductions are shown as reconciliation checks against the register.",
    ]
    if cutoff_period and dtr_dates != (cutoff_start, cutoff_end):
        warnings.insert(0, "The staff DTR dates differ from the selected payroll cutoff. Verify the attendance workbook.")
    for source, label in ((deductions, "deductions"), (allowances, "allowances and refunds")):
        unmatched = sum(any(values.values()) for employee_id, values in source.items() if employee_id not in by_employee)
        if unmatched:
            warnings.append(f"{unmatched} employee IDs with amounts in {label} could not be matched to the register.")
    unmatched_items = [
        {"employeeId": employee_id[1] or None, "employeeName": employee_id[2], **item}
        if isinstance(employee_id, tuple) else {"employeeId": employee_id, **item}
        for employee_id in sorted((deductions.keys() | allowances.keys()) - by_employee.keys(), key=str)
        for item in workbook_items(deductions.get(employee_id, {}), allowances.get(employee_id, {}))
    ]
    return period, {
        "unmatchedSourceItems": unmatched_items,
        "payrollLayout": "staff", "dtrPeriod": dtr_period, "registerPeriod": register_period, "warnings": warnings,
        "employees": [format_entry(entry) for entry in entries],
    }

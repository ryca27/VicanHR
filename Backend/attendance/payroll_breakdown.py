"""Present calculated pay and uploaded payroll items across register layouts."""
from decimal import InvalidOperation

from .merge import normalized
from .payroll import amount, money

SMCO_LABELS = {
    "F": "Regular pay", "G": "Allowance", "J": "Regular overtime", "M": "Legal holiday overtime",
    "P": "Special holiday overtime", "S": "Night differential", "U": "Uniform allowance",
    "W": "Worked day off", "X": "SSS loan refund", "Y": "Cash bond refund",
    "Z": "SSS contribution refund", "AA": "Other earnings (AA)", "AB": "Other earnings (AB)",
    "AF": "SSS contribution", "AH": "PhilHealth contribution", "AJ": "SSS salary loan",
    "AK": "SSS calamity loan", "AL": "Cash bond", "AM": "BenLife insurance",
    "AN": "Getwell insurance", "AO": "Group insurance", "AP": "Uniforms", "AQ": "Paraphernalia",
    "AR": "Training", "AS": "Additional PhilHealth contribution", "AT": "Additional SSS contribution",
    "AU": "Pag-IBIG contribution", "AV": "Other deductions (AV)", "AW": "Other deductions (AW)",
    "AX": "SSS condonation", "AY": "Family support", "AZ": "Training school", "BA": "License",
    "BB": "SOGCC investment", "BC": "SOGCC-1 credit cooperative", "BD": "SOGCC-2 credit cooperative",
    "withholdingTax": "Withholding tax",
}
ITEM_CATEGORIES = {"EXPENSE": "Expense", "ALLOWANCE": "Allowance", "ADJUSTMENT": "Adjustment"}
ITEM_HEADERS = ("REGISTER ROW", "CATEGORY", "DESCRIPTION", "AMOUNT")


def line_item(category, label, value):
    return {"category": category, "label": label, "amount": value}


def item_label(key):
    if key.startswith("loan:"):
        return f"Loan #{key.split(':', 1)[1]}"
    return SMCO_LABELS.get(key, key)


def calculated_breakdown(employee):
    earnings = []
    deductions = []
    for key, value in employee.get("earnings", {}).items():
        if value is not None and not amount(value):
            continue
        label = item_label(key)
        name = label.lower()
        category = "Allowance" if "allowance" in name else "Adjustment" if "refund" in name else "Earning"
        earnings.append(line_item(category, label, value))
    for key, value in employee.get("deductions", {}).items():
        if value is not None and not amount(value):
            continue
        label = item_label(key)
        name = label.lower()
        category = "Statutory" if "contribution" in name or name == "withholding tax" else "Expense"
        deductions.append(line_item(category, label, value))
    return {"earnings": earnings, "deductions": deductions}


def capture_payroll_items(workbook, employees):
    """Record additional source amounts against explicit register rows."""
    if len(workbook.worksheets) != 1:
        raise ValueError("Use one worksheet for additional payroll items.")
    rows = iter(workbook.active.iter_rows(max_col=len(ITEM_HEADERS), values_only=True))
    if tuple(map(normalized, next(rows, ()))) != ITEM_HEADERS:
        raise ValueError("Payroll items require REGISTER ROW, CATEGORY, DESCRIPTION, and AMOUNT headers.")
    by_row = {employee["registerRow"]: employee for employee in employees}
    for number, (register_row, category, label, value) in enumerate(rows, 2):
        if all(cell is None for cell in (register_row, category, label, value)):
            continue
        category = ITEM_CATEGORIES.get(normalized(category))
        if (type(register_row) is not int or register_row not in by_row or not category
                or not isinstance(label, str) or not label.strip() or value is None or not str(value).strip()):
            raise ValueError(f"Check the register row, category, description and amount on payroll items row {number}.")
        try:
            formatted = money(amount(value))
        except (ValueError, InvalidOperation) as exc:
            raise ValueError(f"Invalid amount on payroll items row {number}.") from exc
        by_row[register_row].setdefault("sourceItems", []).append(line_item(category, label.strip(), formatted))

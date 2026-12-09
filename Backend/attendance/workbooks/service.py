"""Parse, match, and merge the payroll workbooks saved against a cutoff."""
import json
from decimal import Decimal
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile

from django.core.files.base import ContentFile
from openpyxl import Workbook, load_workbook

from ..importer import cutoff_attendance_rows
from ..merge import normalized
from ..models import AttendanceCutoff
from ..payroll import DEDUCTION_TABS, amount, deductions_by_name, money
from ..payroll_breakdown import item_label
from ..payroll_matching import match_workbook_items
from ..staff_payroll import adjustment_rows, workbook_item_category


def workbook_bytes(upload):
    if upload.size > 20 * 1024**2:
        raise ValueError("Each workbook must be at most 20 MiB.")
    data = upload.read()
    with ZipFile(BytesIO(data)) as archive:
        if sum(file.file_size for file in archive.infolist()) > 100 * 1024**2:
            raise ValueError("Workbook exceeds the expanded size limit.")
    return data


def inspect_payroll_workbook(data, document_type, *, include_items=False):
    book = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
    source_items = []
    try:
        tabs = {normalized(sheet.title): {"name": sheet.title, "itemCount": 0, "totalAmount": Decimal(0)} for sheet in book.worksheets}
        if document_type == "expenses" and "SSS LOAN" in tabs:
            entries = deductions_by_name(book)
            tabs = {tab: tabs[tab] for tab in DEDUCTION_TABS}
            for name, items in entries.items():
                for tab, columns in DEDUCTION_TABS.items():
                    for column in columns.values():
                        value = items.get(column, Decimal(0))
                        tabs[tab]["itemCount"] += bool(value)
                        tabs[tab]["totalAmount"] += value
                        if include_items and column in items:
                            source_items.append(workbook_source_item(tab, "", name, value, document_type,
                                                                     label=item_label(column)))
            layout = "smco"
        else:
            for tab, number, identifier, name, value in adjustment_rows(book):
                tabs[tab]["itemCount"] += bool(value)
                tabs[tab]["totalAmount"] += value
                if include_items:
                    source_items.append(workbook_source_item(tab, identifier, name, value, document_type,
                                                             row=number))
            layout = "staff"
    finally:
        book.close()
    preview = {
        "layout": layout,
        "worksheets": [
            {**item, "totalAmount": money(item["totalAmount"]),
             "category": workbook_item_category(tab, document_type == "expenses")}
            for tab, item in tabs.items()
        ],
    }

    if include_items:
        preview["sourceItems"] = source_items
        preview["sourceSchema"] = 2
    return preview


def workbook_source_item(tab, identifier, name, value, document_type, *, label=None, row=None):
    return {
        "worksheet": tab, "label": label or tab, "row": row,
        "sourceEmployeeId": identifier or None, "sourceEmployeeName": name or None,
        "category": workbook_item_category(tab, document_type == "expenses"),
        "amount": money(value),
    }


def cutoff_workbook_matches(cutoff, source, employees=None):
    preview = source.preview
    if preview.get("sourceSchema") != 2:
        preview = inspect_payroll_workbook(bytes(source.data), source.document_type, include_items=True)
    return {**preview, "attendanceRevision": cutoff.latest_upload_id,
            "matches": match_workbook_items(cutoff_attendance_rows(cutoff) if employees is None else employees, preview["sourceItems"])}


def cutoff_employee_key(number, name):
    return normalized(number), normalized(name)


def effective_cutoff_workbooks(cutoff, is_test=False, *, employees=None):
    if employees is None:
        employees = cutoff_attendance_rows(cutoff)
    ready = {
        cutoff_employee_key(row.get("EMPLOYEE NO."), row["EMPLOYEE NAME"]): row["payrollReady"]
        for row in employees if row.get("payrollStatus") == "ready" and row.get("payrollReady") and not is_test
    }
    files = {}
    current = {"expenses": {}, "allowances": {}}
    unresolved = {"expenses": {}, "allowances": {}}
    for source in cutoff.payroll_workbooks.filter(is_test=is_test).defer("data").order_by("pk"):
        kind = source.document_type
        files[kind] = source.filename
        matches = cutoff_workbook_matches(cutoff, source, employees)["matches"]
        for item in matches["matched"]:
            key = cutoff_employee_key(item["employeeId"], item["employeeName"])
            if key not in ready:
                current[kind][(key, item["category"], normalized(item["label"]))] = item
        for item in matches["unmatched"]:
            key = cutoff_employee_key(item["sourceEmployeeId"], item["sourceEmployeeName"])
            unresolved[kind][(key, item["category"], normalized(item["label"]))] = item
    for key, snapshot in ready.items():
        for kind, items in snapshot["items"].items():
            for item in items:
                current[kind][(key, item["category"], normalized(item["label"]))] = item
    return [
        {"documentType": kind, "filename": filename,
         "matched": [item for item in current[kind].values() if amount(item["amount"])],
         "unmatched": [item for item in unresolved[kind].values() if amount(item["amount"])]}
        for kind, filename in files.items()
    ]


def saved_workbook(cutoff_id, is_test, document_type):
    cutoff = AttendanceCutoff.objects.get(pk=cutoff_id)
    versions = cutoff.payroll_workbooks.filter(is_test=is_test, document_type=document_type).order_by("-pk")
    source = versions.first()
    if source is None:
        return None
    if versions.count() == 1 and (is_test or not any(row.get("payrollStatus") == "ready" for row in cutoff.employees)):
        return ContentFile(bytes(source.data), name=source.filename)

    effective = next(workbook for workbook in effective_cutoff_workbooks(cutoff, is_test)
                     if workbook["documentType"] == document_type)
    if source.preview["layout"] == "smco":
        # The legacy register uses fixed worksheet and deduction-column mappings.
        return merged_smco_workbook(effective, source.filename)
    items = effective["matched"] + effective["unmatched"]
    rows_by_sheet = {}
    for worksheet in source.preview["worksheets"]:
        rows_by_sheet.setdefault(normalized(worksheet["name"]), [])
    for item in items:
        rows_by_sheet.setdefault(item["worksheet"], []).append([
            item.get("employeeId") or item["sourceEmployeeId"],
            item.get("employeeName") or item["sourceEmployeeName"], item["amount"],
        ])
    return merged_workbook(rows_by_sheet, source.filename, ("EMPLOYEE ID", "EMPLOYEE NAME", "AMOUNT"))


def merged_smco_workbook(effective, filename):
    canonical = {}
    for tab, mapping in DEDUCTION_TABS.items():
        header = ["EMPLOYEE NAME", *mapping]
        rows = {}
        labels = {normalized(item_label(column)): index for index, column in enumerate(mapping.values())}
        for item in effective["matched"] + effective["unmatched"]:
            if item["worksheet"] != tab:
                continue
            name = item.get("employeeName") or item["sourceEmployeeName"]
            label = normalized(item["label"])
            if name and label in labels:
                values = rows.setdefault(name, ["0.00"] * len(mapping))
                values[labels[label]] = item["amount"]
        canonical[tab] = [header, *[[name, *amounts] for name, amounts in rows.items()]]
    return serialize_merged_workbook(canonical, filename)


def merged_workbook(rows_by_sheet, filename, header):
    canonical = {title: [list(header), *rows] for title, rows in rows_by_sheet.items()}
    return serialize_merged_workbook(canonical, filename)


def serialize_merged_workbook(canonical, filename):
    book = Workbook()
    book.remove(book.active)
    for title, rows in canonical.items():
        worksheet = book.create_sheet(title)
        for row in rows:
            worksheet.append(row)
    buffer = BytesIO()
    book.save(buffer)
    upload = ContentFile(buffer.getvalue(), name=filename)
    upload.content_digest = sha256(json.dumps(canonical, sort_keys=True).encode()).digest()
    return upload


def workbook_digest(upload, data):
    return getattr(upload, "content_digest", None) or sha256(data).digest()

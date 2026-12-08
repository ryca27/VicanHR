"""HTTP endpoints for upload validation and saved payroll workbooks."""
from hashlib import sha256
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from django.db import transaction
from django.shortcuts import get_object_or_404
from openpyxl.utils.exceptions import InvalidFileException
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from ..importer import check_summary, cutoff_attendance_rows, import_adjustment, save_attendance
from ..merge import scope_key
from ..models import AttendanceCutoff, PayrollCutoffWorkbook
from ..payroll_matching import match_workbook_items
from ..permissions import CanImportAttendance
from .service import effective_cutoff_workbooks, inspect_payroll_workbook, workbook_bytes


@api_view(["POST"])
@parser_classes([MultiPartParser])
@permission_classes([CanImportAttendance])
def preview_payroll_workbook(request):
    upload = request.FILES.get("file")
    document_type = request.data.get("documentType")
    if upload is None or not upload.name.lower().endswith(".xlsx"):
        return Response({"detail": "Choose an Excel .xlsx workbook."}, status=400)
    if document_type not in ("expenses", "allowances"):
        return Response({"detail": "Choose Expense or Allowance as the document type."}, status=400)

    try:
        return Response(inspect_payroll_workbook(workbook_bytes(upload), document_type))
    except (BadZipFile, InvalidFileException, ParseError, KeyError, IndexError, OSError):
        return Response({"detail": "Could not read the payroll workbook. Check its Excel format."}, status=400)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser])
@permission_classes([CanImportAttendance])
def save_cutoff_workbooks(request, pk):
    cutoff = get_object_or_404(AttendanceCutoff.objects.select_related("latest_upload").defer(
        "latest_upload__employees", "latest_upload__cells",
    ), pk=pk)
    if request.method == "GET":
        testing = request.query_params.get("scope") == "testing"
        return Response({"cutoffId": cutoff.pk, "period": cutoff.latest_upload.period,
                         "detachment": cutoff.latest_upload.branch,
                         "workbooks": effective_cutoff_workbooks(cutoff, testing)})
    sources = [(kind, upload) for kind in ("expenses", "allowances")
               for upload in request.FILES.getlist(kind)]
    if not sources or any(not upload.name.lower().endswith(".xlsx") for _, upload in sources):
        return Response({"detail": "Choose an expense or allowance workbook in .xlsx format."}, status=400)
    is_test = request.data.get("isTest") == "true"
    attendance = request.FILES.getlist("attendance")
    adjustments = request.FILES.getlist("attendanceAdjustments")
    if is_test and (attendance or adjustments):
        return Response({"detail": "Testing workbooks cannot change live attendance."}, status=400)
    try:
        checked_attendance = [check_summary(upload) for upload in attendance]
        for _, summary, _ in checked_attendance:
            if scope_key(summary["branch"], summary["period"]) != cutoff.scope:
                raise ValueError("The DTR branch and period must match the selected cutoff.")
        validated = []
        for kind, upload in sources:
            data = workbook_bytes(upload)
            validated.append((kind, upload.name, data, inspect_payroll_workbook(data, kind, include_items=True)))
    except (BadZipFile, InvalidFileException, ParseError, KeyError, IndexError, OSError):
        return Response({"detail": "Could not read the payroll workbook. Check its Excel format."}, status=400)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)

    created = False
    warnings = []
    try:
        with transaction.atomic():
            cutoff = AttendanceCutoff.objects.select_for_update().get(pk=pk)
            for fingerprint, summary, attendance_warnings in checked_attendance:
                _, action = save_attendance(fingerprint, summary, verify_source=True)
                created |= action != "Already imported"
                warnings.extend(attendance_warnings)
            for adjustment in adjustments:
                _, action, adjustment_warnings = import_adjustment(pk, adjustment)
                created |= action != "Already imported"
                warnings.extend(adjustment_warnings)
            cutoff.refresh_from_db()
            employees = cutoff_attendance_rows(cutoff)
            for kind, filename, data, preview in validated:
                previous = cutoff.payroll_workbooks.filter(document_type=kind, is_test=is_test).defer("data").order_by("-pk").first()
                if previous and previous.preview["layout"] != preview["layout"]:
                    raise ValueError(f"{filename} has a different layout from the saved {kind} for this cutoff.")
                preview.update(attendanceRevision=cutoff.latest_upload_id,
                               matches=match_workbook_items(employees, preview["sourceItems"]))
                source, new = PayrollCutoffWorkbook.objects.get_or_create(
                    cutoff=cutoff, document_type=kind, is_test=is_test, fingerprint=sha256(data).hexdigest(),
                    defaults={"filename": filename, "data": data, "preview": preview},
                )
                if not new and (source.preview.get("attendanceRevision") != cutoff.latest_upload_id
                                or "matches" not in source.preview or source.preview.get("sourceSchema") != 2):
                    source.preview = preview
                    source.save(update_fields=["preview"])
                created |= new
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)
    return Response({"cutoffId": cutoff.pk, "warnings": warnings}, status=201 if created else 200)

import json
from contextlib import ExitStack
from hashlib import sha256
from io import BytesIO
from zipfile import BadZipFile
from xml.etree.ElementTree import ParseError

from django.db import transaction
from django.db.models import F
from django.shortcuts import get_object_or_404
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response

from .api import attendance_snapshot
from .detachments import DetachmentInputs
from .importer import cutoff_attendance_rows
from .merge import normalized
from .native_staff import StaffCalculationInputs, calculate_staff_from_cutoff
from .reconciliation import compare_attendance
from .models import AttendanceCutoff, FinalizedPayroll, PayrollDraft
from .payroll_breakdown import capture_payroll_items
from .payroll_draft_row import draft_employee_response
from .payroll_period import PayrollPeriod, period_bounds
from .payroll_ledger import finalization_metadata, plan_loan_deductions, snapshot_earnings
from .payroll_testing import is_testing_draft, testing_draft_query
from .staff_payroll import calculate_staff_register, staff_layout
from .statutory import StatutoryInputs
from .payroll import calculate_register, reconciliation_summary
from .permissions import CanImportAttendance
from .workbooks.service import effective_cutoff_workbooks, saved_workbook, workbook_bytes, workbook_digest


def staff_input_errors(value, path="inputs"):
    if isinstance(value, dict):
        for field, errors in value.items():
            yield from staff_input_errors(errors, f"{path}.{field}")
    elif isinstance(value, list):
        for index, errors in enumerate(value):
            if isinstance(errors, (dict, list)):
                yield from staff_input_errors(errors, f"{path}[{index + 1}]")
            else:
                yield f"{path}: {errors}"


@transaction.atomic
def create_native_staff_draft(request, inputs_file, cutoff_id, is_test):
    if not cutoff_id:
        return Response({"detail": "Choose a saved payroll cutoff before calculating staff payroll."}, status=400)
    if inputs_file.size > 5 * 1024**2:
        return Response({"detail": "Approved staff inputs must be at most 5 MiB."}, status=400)
    try:
        payload = json.loads(inputs_file.read())
    except (TypeError, ValueError):
        return Response({"detail": "Approved staff inputs must be a JSON object."}, status=400)
    form = StaffCalculationInputs(data=payload)
    if not form.is_valid():
        return Response({"detail": " ".join(list(staff_input_errors(form.errors))[:5])}, status=400)
    cutoff = get_object_or_404(AttendanceCutoff.objects.select_related("latest_upload")
                              .select_for_update(of=("self",)), pk=cutoff_id)
    attendance_rows = cutoff_attendance_rows(cutoff)
    try:
        workbooks = effective_cutoff_workbooks(cutoff, is_test, employees=attendance_rows)
        results = calculate_staff_from_cutoff(cutoff, attendance_rows, workbooks, form.validated_data)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)
    if is_test:
        results["isTest"] = True
    canonical = json.dumps({"results": results, "inputs": form.validated_data}, sort_keys=True, default=str)
    fingerprint = sha256(("native-staff-v1:" + canonical).encode()).hexdigest()
    draft, created = PayrollDraft.objects.get_or_create(fingerprint=fingerprint, defaults={
        "period": results["cutoffPeriod"], "results": {**results, "approvedStaffInputs": payload},
        "created_by": request.user, "register_filename": "", "deductions_filename": "",
    })
    if not created and "approvedStaffInputs" not in draft.results:
        draft.results["approvedStaffInputs"] = payload
        draft.save(update_fields=["results"])
    return draft_response(draft, 201 if created else 200)


def draft_response(draft, status=200, *, register_rows=None):
    source_rows = draft.results["employees"]
    if register_rows is not None:
        source_rows = [employee for employee in source_rows if employee.get("registerRow") in register_rows]
    employees = [draft_employee_response(employee) for employee in source_rows]
    finalized = FinalizedPayroll.objects.select_related("finalized_by").defer("snapshot").filter(draft=draft, reversed_at__isnull=True).first()
    results = {key: value for key, value in draft.results.items() if key != "approvedStaffInputs"}
    source_cutoff_id = results.get("sourceCutoffId")
    cutoff_period = results.get("cutoffPeriod")
    if source_cutoff_id and not cutoff_period:
        cutoff_period = AttendanceCutoff.objects.filter(pk=source_cutoff_id).values_list("latest_upload__period", flat=True).first()
    if cutoff_period and results.get("payrollLayout") == "staff":
        # Older drafts warned about the register header. The saved cutoff now governs the run.
        warnings = [warning for warning in results.get("warnings", [])
                    if "Verify the register and DTR cutoff dates" not in warning]
        dtr_period = results.get("dtrPeriod")
        if not results.get("cutoffPeriod") and dtr_period:
            try:
                if period_bounds(dtr_period) != period_bounds(cutoff_period):
                    warnings.insert(0, "The staff DTR dates differ from the selected payroll cutoff. Verify the attendance workbook.")
            except ValueError:
                warnings.insert(0, "Verify the dates in the staff DTR against the selected payroll cutoff.")
        results = {**results, "warnings": warnings}
    return Response({
        "isFinalized": finalized is not None, "isTest": is_testing_draft(draft),
        **(finalization_metadata(finalized) if finalized else {}),
        "draftId": draft.pk,
        "registerFilename": draft.register_filename,
        "deductionsFilename": draft.deductions_filename, **results,
        "period": cutoff_period or draft.period,
        **({"cutoffPeriod": cutoff_period, "registerPeriod": results.get("registerPeriod", draft.period)}
           if cutoff_period else {}),
        "employees": employees,
        "summary": reconciliation_summary(employees),
    }, status=status)


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser])
@permission_classes([CanImportAttendance])
def create_payroll_draft(request):
    if request.method == "GET":
        drafts = PayrollDraft.objects.select_related("finalization__finalized_by").defer(
            "results", "finalization__snapshot",
        ).filter(finalization__source_draft__isnull=True).annotate(source_cutoff_id=F("results__sourceCutoffId")).order_by("-created_at", "-pk")
        test_drafts = testing_draft_query()
        scope = request.query_params.get("scope", "live")
        if scope == "testing":
            drafts = drafts.filter(test_drafts)
        elif scope in ("live", "approved"):
            drafts = drafts.exclude(test_drafts)
            if scope == "approved":
                drafts = drafts.filter(finalization__isnull=False)
        else:
            return Response({"detail": "Invalid payroll draft scope."}, status=400)
        drafts = list(drafts)
        cutoff_ids = {draft.source_cutoff_id for draft in drafts if draft.source_cutoff_id is not None}
        periods = dict(AttendanceCutoff.objects.filter(pk__in=cutoff_ids)
                       .values_list("pk", "latest_upload__period"))
        return Response([{
            "isTest": scope == "testing",
            "draftId": draft.pk, "period": periods.get(draft.source_cutoff_id, draft.period), "createdAt": draft.created_at,
            "sourceCutoffId": draft.source_cutoff_id,
            "isFinalized": hasattr(draft, "finalization"),
            **(finalization_metadata(draft.finalization) if hasattr(draft, "finalization") else {}),
        } for draft in drafts])
    register = request.FILES.get("register")
    deductions = request.FILES.get("deductions")
    is_test = request.data.get("isTest") == "true"
    cutoff_id = request.data.get("sourceCutoffId")
    if cutoff_id and (not str(cutoff_id).isdecimal() or len(str(cutoff_id)) > 18):
        return Response({"detail": "Select a valid payroll cutoff."}, status=400)
    staff_inputs = request.FILES.get("staffCalculationInputs")
    if staff_inputs is not None:
        return create_native_staff_draft(request, staff_inputs, cutoff_id, is_test)
    cutoff = get_object_or_404(AttendanceCutoff.objects.select_related("latest_upload").only(
        "pk", "latest_upload__period",
    ), pk=cutoff_id) if cutoff_id else None
    cutoff_period = cutoff.latest_upload.period if cutoff else None
    if deductions is None and cutoff_id:
        deductions = saved_workbook(cutoff_id, is_test, "expenses")
    if register is None or deductions is None:
        return Response({"detail": "Upload both the payroll register and deductions workbook."}, status=400)
    payroll_items = request.FILES.get("payrollItems")
    staff_fields = ("staffDtr", "staffAllowances", "employeeProfiles")
    staff_uploads = [request.FILES.get(field) for field in staff_fields]
    if cutoff_id and staff_uploads[0] is not None and staff_uploads[1] is None:
        staff_uploads[1] = saved_workbook(cutoff_id, is_test, "allowances")
    if any(staff_uploads) and not all(staff_uploads):
        return Response({"detail": "Upload the staff DTR, allowances and refunds, and employee profiles together."}, status=400)
    inputs = {}
    for field, serializer in (("statutoryInputs", StatutoryInputs), ("detachmentInputs", DetachmentInputs),
                              ("payrollPeriodDates", PayrollPeriod)):
        raw = request.data.get(field)
        if field == "statutoryInputs" and field in request.FILES:
            upload = request.FILES[field]
            if upload.size > 5 * 1024**2:
                return Response({"detail": "Statutory inputs must be at most 5 MiB."}, status=400)
            raw = upload.read()
        if raw is None:
            continue
        try:
            decoded = json.loads(raw)
        except (TypeError, ValueError):
            return Response({"detail": f"{field} must be a JSON object."}, status=400)
        validator = serializer(data=decoded)
        if not validator.is_valid():
            return Response({"detail": f"Check {field}.", field: validator.errors}, status=400)
        inputs[field] = validator.validated_data
    statutory = inputs.get("statutoryInputs")
    detachments = inputs.get("detachmentInputs")
    window = inputs.get("payrollPeriodDates")
    if all(staff_uploads) and (detachments or window):
        return Response({"detail": "Staff workbook drafts support statutory review. Dated finalization uses the detachment register."}, status=400)
    loans = None
    if window:
        if not detachments:
            return Response({"detail": "Dated payroll requires detachmentInputs with employee IDs and work dates."}, status=400)
        loans = plan_loan_deductions({normalized(row["employeeId"]) for row in detachments["rows"]}, window["end"])
    try:
        if window and cutoff_period and (window["start"], window["end"]) != period_bounds(cutoff_period):
            raise ValueError("The dated payroll period must match the selected cutoff.")
        register_data, deduction_data = map(workbook_bytes, (register, deductions))
        fingerprint = sha256(sha256(register_data).digest() + workbook_digest(deductions, deduction_data)).hexdigest()
        if inputs:
            canonical = json.dumps({"inputs": inputs, "loanPlan": loans}, sort_keys=True, default=str).encode()
            fingerprint = sha256(f"payroll-rules-2025-2026-v6:{fingerprint}:".encode() + canonical).hexdigest()
        with ExitStack() as stack:
            def load(data, *, data_only=True):
                book = load_workbook(BytesIO(data), read_only=True, data_only=data_only, keep_links=False)
                stack.callback(book.close)
                return book

            register_book, deduction_book = map(load, (register_data, deduction_data))
            if staff_layout(register_book.active):
                if not all(staff_uploads):
                    raise ValueError("Upload the staff DTR, allowances and refunds, and employee profiles for this register.")
                staff_data = list(map(workbook_bytes, staff_uploads))
                fingerprint = sha256(
                    b"staff-payroll-v5:" + fingerprint.encode() +
                    b"".join(workbook_digest(upload, data) for upload, data in zip(staff_uploads, staff_data))
                ).hexdigest()
                period, results = calculate_staff_register(
                    register_book, load(register_data, data_only=False), deduction_book, *map(load, staff_data),
                    statutory=statutory, cutoff_period=cutoff_period,
                )
                if cutoff_period and period_bounds(cutoff_period) != period_bounds(results["dtrPeriod"]):
                    fingerprint = sha256(f"staff-cutoff-dates:{cutoff_period}:{fingerprint}".encode()).hexdigest()
            else:
                if statutory and statutory.get("contributionsOnly"):
                    raise ValueError("Contribution-only inputs require a staff payroll register.")
                if any(staff_uploads):
                    raise ValueError("The staff source workbooks require a staff payroll register.")
                period, results = calculate_register(
                    register_book, deduction_book, statutory=statutory, detachments=detachments, loan_plan=loans,
                )
            if payroll_items is not None:
                item_data = workbook_bytes(payroll_items)
                capture_payroll_items(load(item_data), results["employees"])
                fingerprint = sha256(
                    b"payroll-items-v1:" + fingerprint.encode() + sha256(item_data).digest()
                ).hexdigest()
            if cutoff:
                results.update(sourceCutoffId=cutoff.pk, cutoffPeriod=cutoff_period,
                               registerPeriod=results.get("registerPeriod", period))
                period = cutoff_period
                fingerprint = sha256(f"source-cutoff:{cutoff.pk}:{fingerprint}".encode()).hexdigest()
            if is_test:
                results["isTest"] = True
                fingerprint = sha256(f"test-draft:{fingerprint}".encode()).hexdigest()
            if window:
                snapshot_earnings(results["employees"], window["start"], window["end"])
                results["payrollPeriodDates"] = {key: value.isoformat() for key, value in window.items()}
                results["loanPlan"] = loans
            if statutory:
                results["statutorySchedule"] = {
                    key: str(statutory[key]) for key in
                    ("payDate", "contributionMonth", "payFrequency", "contributionShareThroughCutoff")
                }
                if statutory.get("contributionsOnly"):
                    results["statutorySchedule"]["contributionsOnly"] = True
                else:
                    results["statutorySchedule"]["taxExemptEmployeeTypes"] = statutory["taxExemptEmployeeTypes"]
    except (BadZipFile, InvalidFileException, ParseError, KeyError, IndexError, OSError):
        return Response({"detail": "Could not read the workbook layout. Check the payroll .xlsx workbooks."}, status=400)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)

    draft, created = PayrollDraft.objects.get_or_create(fingerprint=fingerprint, defaults={
        "period": period, "results": results, "created_by": request.user,
        "register_filename": register.name, "deductions_filename": deductions.name,
    })
    return draft_response(draft, 201 if created else 200)


@api_view(["GET"])
@permission_classes([CanImportAttendance])
def payroll_draft(request, pk):
    raw_rows = request.query_params.getlist("registerRow")
    if len(raw_rows) > 100 or any(not row.isascii() or not row.isdecimal() or len(row) > 10 for row in raw_rows):
        return Response({"detail": "Select valid payroll register rows."}, status=400)
    return draft_response(get_object_or_404(PayrollDraft, pk=pk),
                          register_rows={int(row) for row in raw_rows} if raw_rows else None)


@api_view(["GET"])
@permission_classes([CanImportAttendance])
def attendance_reconciliation(request, pk, cutoff_id):
    draft = get_object_or_404(PayrollDraft, pk=pk)
    cutoff = get_object_or_404(AttendanceCutoff.objects.select_related("latest_upload").defer(
        "latest_upload__employees", "latest_upload__cells"), pk=cutoff_id)
    return Response(compare_attendance(draft, attendance_snapshot(cutoff)))

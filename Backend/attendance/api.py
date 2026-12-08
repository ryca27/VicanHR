import hashlib
import json
import math
from decimal import Decimal

from django.shortcuts import get_object_or_404
from django.db import transaction
from django.utils import timezone
from django.db.models import OuterRef, Prefetch, Subquery
from .models import AttendanceAdjustment, AttendanceCutoff, FinalizedPayroll, FinalizedPayrollEarning, PayrollCutoffWorkbook, PayrollDraft
from rest_framework import serializers
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.parsers import JSONParser, MultiPartParser
from rest_framework.response import Response

from .permissions import CanImportAttendance
from .cutoff_calculation import cutoff_calculation
from .payroll_matching import CutoffMatcher, employee_number
from .native_staff import StaffCalculationInputs, calculate_staff_employee
from .payroll_overrides import apply_line_amount
from .payroll_period import period_bounds
from .importer import HOURS, cutoff_attendance_rows, check_summary, import_adjustment, import_summary, save_attendance
from .merge import attendance_match_index, normalized
from .workbooks.service import cutoff_employee_key, effective_cutoff_workbooks



class HoursField(serializers.FloatField):
    def to_internal_value(self, data):
        if type(data) not in (int, float):
            self.fail("invalid")
        number = super().to_internal_value(data)
        if not math.isfinite(number):
            self.fail("invalid")
        return number


class EmployeeSerializer(serializers.Serializer):
    employeeNo = serializers.CharField(required=False, allow_null=True, default=None)
    employeeName = serializers.CharField()
    detachment = serializers.CharField(allow_null=True)

    def get_fields(self):
        fields = super().get_fields()
        fields.update({name: HoursField(allow_null=True) for name in HOURS})
        return fields


class AttendanceSerializer(serializers.Serializer):
    period = serializers.CharField()
    detachment = serializers.CharField()
    employees = EmployeeSerializer(many=True, allow_empty=False)

    def validate(self, attrs):
        for index, employee in enumerate(attrs["employees"]):
            branch = employee["detachment"]
            if branch and normalized(branch) != normalized(attrs["detachment"]):
                raise serializers.ValidationError({"employees": f"Row {index + 1} has a different detachment."})
        return attrs


@api_view(["GET", "POST"])
@parser_classes([JSONParser, MultiPartParser])
@permission_classes([CanImportAttendance])
def attendance(request):
    if request.method == "GET":
        sources = PayrollCutoffWorkbook.objects.filter(is_test=request.query_params.get("scope") == "testing")
        latest = sources.filter(
            cutoff_id=OuterRef("cutoff_id"), document_type=OuterRef("document_type"),
        ).order_by("-pk").values("pk")[:1]
        cutoffs = AttendanceCutoff.objects.select_related("latest_upload").defer(
            "latest_upload__employees", "latest_upload__cells"
        ).prefetch_related(
            Prefetch("payroll_workbooks", queryset=sources.filter(pk=Subquery(latest)).defer("data")),
            Prefetch("adjustments", queryset=AttendanceAdjustment.objects.select_related("upload").defer(
                "upload__cells", "upload__employees",
            )),
        ).order_by("-latest_upload__imported_at")
        return Response([{
            "cutoffId": c.pk, "period": c.latest_upload.period, "detachment": c.latest_upload.branch,
            "attendanceRows": len(c.employees),
            "adjustments": [{"period": adjustment.upload.period, "filename": adjustment.upload.filename}
                            for adjustment in c.adjustments.all()] if request.query_params.get("scope") != "testing" else [],
            "payrollWorkbooks": [
                {"documentType": source.document_type, "filename": source.filename,
                 "layout": source.preview["layout"], "worksheets": source.preview["worksheets"]}
                for source in c.payroll_workbooks.all()
            ],
        } for c in cutoffs])
    if request.content_type.startswith("multipart/form-data"):
        upload = request.FILES.get("file")
        if upload is None:
            return Response({"detail": "Choose a Summary CSV or Excel workbook."}, status=400)
        cutoff_id = request.data.get("cutoffId")
        try:
            if request.data.get("type") == "attendance_adjustment":
                if not cutoff_id or not str(cutoff_id).isdecimal() or len(str(cutoff_id)) > 18:
                    raise ValueError("Select a saved cutoff for the attendance adjustment.")
                cutoff, action, warnings = import_adjustment(cutoff_id, upload)
            else:
                cutoff, action, warnings = import_summary(upload)
        except AttendanceCutoff.DoesNotExist:
            return Response({"detail": "The selected cutoff was not found."}, status=404)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        return Response({"cutoffId": cutoff.pk, "status": action,
                         "employeeCount": len(cutoff.employees), "warnings": warnings},
                        status=201 if action in ("Saved", "Adjustment saved") else 200)
    serializer = AttendanceSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    payload = serializer.validated_data
    employees = [{
        "EMPLOYEE NO.": item["employeeNo"], "EMPLOYEE NAME": item["employeeName"],
        "detachment": item["detachment"],
        **{header: item[field] for field, header in HOURS.items()},
    } for item in payload["employees"]]
    fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    try:
        cutoff, action = save_attendance(fingerprint, dict(
            filename="attendance.json", branch=payload["detachment"], period=payload["period"],
            employees=employees, agency="", address="", cells=[],
        ))
    except ValueError as exc:
        raise serializers.ValidationError({"employees": str(exc)}) from exc
    return Response({"cutoffId": cutoff.pk, "status": action, "employeeCount": len(cutoff.employees),
                     "warnings": ["No source file was provided, so these rows were not checked against a workbook or CSV."]},
                    status=201 if action == "Saved" else 200)

@api_view(["GET", "PATCH"])
@permission_classes([CanImportAttendance])
def attendance_detail(request, pk):
    cutoff = get_object_or_404(AttendanceCutoff.objects.select_related("latest_upload").defer(
        "latest_upload__employees", "latest_upload__cells"), pk=pk)
    if request.method == "PATCH":
        update = CutoffStatusInput(data=request.data)
        update.is_valid(raise_exception=True)
        try:
            update_cutoff_status(pk, update.validated_data)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        cutoff.refresh_from_db(fields=["employees"])
    return Response(attendance_snapshot(cutoff))


class RowHourChange(serializers.Serializer):
    before = HoursField(allow_null=True)
    after = HoursField(allow_null=True, min_value=0, max_value=100000)


class CutoffRowUpdate(serializers.Serializer):
    employeeNo = serializers.CharField(allow_null=True, allow_blank=True)
    employeeName = serializers.CharField()
    hours = serializers.DictField(child=RowHourChange(), allow_empty=False)
    draftId = serializers.IntegerField(min_value=1, required=False)
    note = serializers.CharField(max_length=1000, required=False)

    def validate_hours(self, hours):
        if hours.keys() - HOURS.keys():
            raise serializers.ValidationError("Only hours shown in the payroll editor can be updated.")
        return hours


@api_view(["PATCH"])
@permission_classes([CanImportAttendance])
def attendance_row_update(request, pk):
    update = CutoffRowUpdate(data=request.data)
    if not update.is_valid():
        return Response({"detail": "Enter valid nonnegative hours for the selected employee."}, status=400)
    data = update.validated_data
    identity = {"EMPLOYEE NO.": data["employeeNo"], "EMPLOYEE NAME": data["employeeName"]}
    with transaction.atomic():
        draft = (get_object_or_404(PayrollDraft.objects.select_for_update(), pk=data["draftId"],
                                  results__sourceCutoffId=pk) if "draftId" in data else None)
        cutoff = get_object_or_404(AttendanceCutoff.objects.select_for_update(), pk=pk)
        rows = cutoff_attendance_rows(cutoff)
        try:
            index = attendance_match_index(rows, identity)
            base_index = attendance_match_index(cutoff.employees, identity)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=409)
        if index is None:
            return Response({"detail": "This employee is no longer in the cutoff. Reload and try again."}, status=409)
        row = rows[index]
        calculation, calculated = cutoff_calculation(cutoff, rows)
        if row.get("payrollStatus") == "ready":
            return Response({"detail": "Move this employee out of Payroll Ready before changing hours."}, status=409)
        pay = calculated.get((employee_number(row.get("EMPLOYEE NO.")), row["EMPLOYEE NAME"]))
        if pay is not None:
            employee_id = normalized(row.get("EMPLOYEE NO."))
            if calculation["isFinalized"] or pay.get("finalizedPayslip") or (
                employee_id and FinalizedPayroll.objects.filter(
                    subject_employee_id=employee_id, source_draft__results__sourceCutoffId=pk,
                    reversed_at__isnull=True,
                ).exists()
            ) or (employee_id and FinalizedPayrollEarning.objects.filter(
                employee_id=employee_id, payroll__draft__results__sourceCutoffId=pk,
                payroll__reversed_at__isnull=True,
            ).exists()):
                return Response({"detail": "Unfinalize this employee before changing hours."}, status=409)
            if not draft or draft.pk != calculation["draftId"] or not data.get("note"):
                return Response({"detail": "Reload the cutoff and enter a reason for changing calculated attendance."}, status=409)
        elif draft is not None:
            return Response({"detail": "This employee’s draft changed. Reload the cutoff and try again."}, status=409)

        changes = {}
        for field, values in data["hours"].items():
            header = HOURS[field]
            current = row.get(header)
            if current == values["after"]:
                continue
            if current != values["before"]:
                return Response({"detail": "Hours changed since you opened this row. Close it, reload the cutoff, and try again."}, status=409)
            adjustment = Decimal(str(row.get("adjustmentHours", {}).get(field, 0)))
            after = values["after"]
            if adjustment and (after is None or Decimal(str(after)) < adjustment):
                return Response({"detail": f"{header} cannot be lower than the saved adjustment. Correct the adjustment upload first."}, status=400)
            changes[header] = None if after is None else float(Decimal(str(after)) - adjustment)
        recalculated = False
        if changes:
            if draft:
                corrected = {**row, **{HOURS[field]: values["after"] for field, values in data["hours"].items()}}
                try:
                    recalculated = update_draft_attendance(draft, cutoff, rows, row, corrected, data, request.user)
                except ValueError as exc:
                    return Response({"detail": str(exc)}, status=400)
            if base_index is None:
                cutoff.employees.append({
                    "EMPLOYEE NO.": row.get("EMPLOYEE NO."), "EMPLOYEE NAME": row["EMPLOYEE NAME"],
                    **dict.fromkeys(HOURS.values(), 0), **changes,
                })
            else:
                cutoff.employees[base_index].update(changes)
            cutoff.save(update_fields=["employees"])
    needs_recalculation = not recalculated and (bool(draft and changes) or bool(pay and pay.get("attendanceNeedsRecalculation")))
    return Response({"updated": True, "attendanceNeedsRecalculation": needs_recalculation})


def update_draft_attendance(draft, cutoff, rows, previous, corrected, data, user):
    matcher = CutoffMatcher(rows)
    employee, _ = matcher.match(previous.get("EMPLOYEE NO."), previous["EMPLOYEE NAME"])
    entries = draft.results["employees"]
    indices = [
        index for index, entry in enumerate(entries)
        if employee and matcher.match(entry.get("employeeId"), entry["employeeName"])[0] == employee
    ]
    if not indices:
        raise ValueError("The employee’s draft rows could not be matched. Reload the cutoff.")
    record = {"hours": data["hours"], "note": data["note"], "userId": user.pk,
              "username": user.get_username(), "recordedAt": timezone.now().isoformat()}
    updated = None
    reason = "Attendance changed after the draft was calculated."
    form = StaffCalculationInputs(data=draft.results.get("approvedStaffInputs", {}))
    if len(indices) == 1 and "calculationItems" in entries[indices[0]] and form.is_valid():
        row = entries[indices[0]]
        inputs = form.validated_data
        profile = next((item for item in inputs["employees"] if item["employeeId"] == normalized(employee.number)), None)
        if profile:
            try:
                updated = calculate_staff_employee(corrected, profile, inputs, row["calculationItems"],
                                                   row["registerRow"], row["detachment"], period_bounds(cutoff.latest_upload.period))
            except ValueError as exc:
                reason = str(exc)
        if updated is not None:
            history = row.get("amountOverrides", [])
            latest = {(edit["group"], edit["key"]): edit["amount"] for edit in history}
            for (group, key), replacement in latest.items():
                apply_line_amount(updated, group, key, replacement)
            updated["amountOverrides"] = history
            updated["attendanceCorrections"] = [*row.get("attendanceCorrections", []), record]
            entries[indices[0]] = updated

    if updated is None:
        for index in indices:
            row = entries[index]
            row["attendanceNeedsRecalculation"] = reason
            row.setdefault("attendanceCorrections", []).append(record)
            row["staffIssues"] = [
                issue for issue in row.get("staffIssues", []) if issue["code"] != "attendance_recalculation"
            ] + [{"code": "attendance_recalculation", "reason": reason,
                  "action": "Calculate a new draft with the corrected attendance and approved payroll inputs."}]
    draft.save(update_fields=["results"])
    return updated is not None


def attendance_snapshot(cutoff):
    adjustments = list(cutoff.adjustments.select_related("upload").defer("upload__cells").order_by("pk"))
    rows = cutoff_attendance_rows(cutoff)
    calculation, calculated_pay = cutoff_calculation(cutoff, rows)
    employees = [{
        "employeeNo": row.get("EMPLOYEE NO."), "employeeName": row["EMPLOYEE NAME"],
        "detachment": row.get("detachment") or cutoff.latest_upload.branch,
        **({"payrollStatus": row["payrollStatus"]} if row.get("payrollStatus") else {}),
        **({"calculatedPay": calculated_pay[pay_key]} if pay_key in calculated_pay else {}),
        **({"adjustmentPeriods": row["adjustmentPeriods"], "adjustmentHours": row["adjustmentHours"]}
           if "adjustmentPeriods" in row else {}),
        **{field: float(row[header]) if row.get(header) is not None else None
           for field, header in HOURS.items()},
    } for row in rows
       for pay_key in [(employee_number(row.get("EMPLOYEE NO.")), row["EMPLOYEE NAME"])]]
    return {"cutoffId": cutoff.pk, "period": cutoff.latest_upload.period,
                     **({"calculatedPayroll": calculation} if calculation else {}),
                     "detachment": cutoff.latest_upload.branch, "employees": employees,
                     "adjustments": [{"period": item.upload.period, "filename": item.upload.filename}
                                     for item in adjustments]}

@api_view(["POST"])
@parser_classes([MultiPartParser])
@permission_classes([CanImportAttendance])
def preview_workbook(request):
    workbook = request.FILES.get("file")
    if workbook is None:
        return Response({"detail": "Choose a Summary CSV or Excel workbook."}, status=400)
    try:
        _, summary, warnings = check_summary(workbook)
    except ValueError as exc:
        return Response({"detail": str(exc)}, status=400)
    return Response({
        "rows": [["" if cell is None else str(cell) for cell in row] for row in summary["cells"]],
        "agency": summary["agency"], "branch": summary["branch"], "address": summary["address"],
        "period": summary["period"], "totalEmployees": len(summary["employees"]),
        "employees": [{
            "employeeNo": row["EMPLOYEE NO."], "employeeName": row["EMPLOYEE NAME"],
            **{field: row[header] for field, header in HOURS.items()},
        } for row in summary["employees"]],
        "warnings": warnings,
    })


class CutoffStatusEmployee(serializers.Serializer):
    employeeNo = serializers.CharField(allow_null=True, allow_blank=True)
    employeeName = serializers.CharField()


class CutoffStatusInput(serializers.Serializer):
    status = serializers.ChoiceField(("ready", "for_approval", "needs_attention"))
    employees = CutoffStatusEmployee(many=True, allow_empty=False, max_length=5000)


@transaction.atomic
def update_cutoff_status(pk, changes):
    cutoff = AttendanceCutoff.objects.select_for_update().get(pk=pk)
    rows = cutoff_attendance_rows(cutoff)
    workbooks = effective_cutoff_workbooks(cutoff, employees=rows) if changes["status"] == "ready" else []
    for employee in changes["employees"]:
        identity = {"EMPLOYEE NO.": employee["employeeNo"], "EMPLOYEE NAME": employee["employeeName"]}
        index = attendance_match_index(rows, identity)
        if index is None:
            raise ValueError("The selected employee is no longer in this cutoff.")
        row = rows[index]
        source_index = attendance_match_index(cutoff.employees, row)
        if source_index is None:
            cutoff.employees.append({**identity, **dict.fromkeys(HOURS.values(), 0)})
            source_index = len(cutoff.employees) - 1
        source = cutoff.employees[source_index]
        if source.get("payrollStatus") == changes["status"]:
            continue
        source["payrollStatus"] = changes["status"]
        if changes["status"] == "ready":
            key = cutoff_employee_key(row.get("EMPLOYEE NO."), row["EMPLOYEE NAME"])
            attendance = {field: row[field] for field in (*HOURS.values(), "adjustmentHours", "adjustmentPeriods") if field in row}
            attendance.setdefault("adjustmentHours", {})
            attendance.setdefault("adjustmentPeriods", [])
            source["payrollReady"] = {"attendance": attendance, "items": {
                book["documentType"]: [item for item in book["matched"]
                                       if cutoff_employee_key(item["employeeId"], item["employeeName"]) == key]
                for book in workbooks
            }}
        else:
            pending = source.pop("pendingAttendance", None)
            if pending:
                source.update(pending)
            source.pop("payrollReady", None)
    cutoff.save(update_fields=["employees"])

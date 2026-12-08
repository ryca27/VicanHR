"""Audited amount overrides for saved payroll drafts."""
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .importer import cutoff_attendance_rows
from .merge import attendance_match_index, normalized
from .models import AttendanceCutoff, FinalizedPayroll, FinalizedPayrollEarning, PayrollDraft
from .payroll import amount, money
from .payroll_breakdown import item_label
from .payroll_draft_row import can_override_line, draft_employee_response
from .permissions import CanImportAttendance


class DraftOverride(serializers.Serializer):
    registerRow = serializers.IntegerField(min_value=1)
    revision = serializers.IntegerField(min_value=0)
    group = serializers.ChoiceField(("earnings", "deductions"))
    key = serializers.CharField(max_length=255)
    addLine = serializers.BooleanField(default=False)
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    note = serializers.CharField(max_length=1000)


@api_view(["POST"])
@permission_classes([CanImportAttendance])
@transaction.atomic
def override_draft_amount(request, pk):
    form = DraftOverride(data=request.data)
    if not form.is_valid():
        return Response({"detail": "Choose a payroll amount, enter a value with up to two decimal places, and provide an override note."},
                        status=400)

    edit = form.validated_data
    draft = get_object_or_404(PayrollDraft.objects.select_for_update(), pk=pk)
    results = draft.results
    matches = [row for row in results["employees"] if row.get("registerRow") == edit["registerRow"]]
    if len(matches) != 1:
        return Response({"detail": "The draft register row could not be identified."}, status=409)
    row = matches[0]
    employee_id = normalized(row.get("employeeId"))
    cutoff_id = results.get("sourceCutoffId")
    postings = FinalizedPayroll.objects.filter(reversed_at__isnull=True)
    if postings.filter(draft=draft).exists():
        return Response({"detail": "Unfinalize payroll before overriding an amount."}, status=409)

    if cutoff_id:
        cutoff = get_object_or_404(AttendanceCutoff.objects.select_for_update(), pk=cutoff_id)
        employee_posted = employee_id and (
            postings.filter(source_draft__results__sourceCutoffId=cutoff_id, subject_employee_id=employee_id).exists()
            or FinalizedPayrollEarning.objects.filter(
                employee_id=employee_id, payroll__in=postings.filter(draft__results__sourceCutoffId=cutoff_id),
            ).exists()
        )
        if employee_posted:
            return Response({"detail": "Unfinalize this employee before overriding an amount."}, status=409)
        try:
            rows = cutoff_attendance_rows(cutoff)
            index = attendance_match_index(rows, {
                "EMPLOYEE NO.": employee_id, "EMPLOYEE NAME": row["employeeName"],
            })
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=409)
        if index is not None and rows[index].get("payrollStatus") == "ready":
            return Response({"detail": "Move this employee out of Payroll Ready before overriding an amount."}, status=409)
    elif employee_id and postings.filter(source_draft=draft, subject_employee_id=employee_id).exists():
        return Response({"detail": "Unfinalize this employee before overriding an amount."}, status=409)

    history = row.setdefault("amountOverrides", [])
    if len(history) != edit["revision"]:
        return Response({"detail": "This row has changed. Reload the draft before applying another override."}, status=409)
    group, key = edit["group"], edit["key"]
    lines = row.get(group, {})
    if not can_override_line(row, key) or (key not in lines and not edit["addLine"]):
        return Response({"detail": "Choose an editable payroll line from this employee's draft."}, status=400)
    if edit["addLine"] and any(
        normalized(name) == normalized(key) or normalized(item_label(name)) == normalized(key) for name in lines
    ):
        return Response({"detail": "That payroll line already exists. Reload and edit its amount."}, status=409)
    previous, replacement = lines.get(key), money(edit["amount"])
    if previous is not None and amount(previous) == edit["amount"]:
        return Response({"detail": "Enter an amount different from the current value."}, status=400)

    apply_line_amount(row, group, key, replacement)

    history.append({
        "group": group, "key": key, "label": item_label(key),
        "previousAmount": previous, "amount": replacement, "note": edit["note"],
        "userId": request.user.pk, "username": request.user.get_username(), "recordedAt": timezone.now().isoformat(),
    })
    draft.save(update_fields=["results"])
    return Response({"employee": draft_employee_response(row)})


def apply_line_amount(row, group, key, replacement):
    previous = row[group].get(key)
    row[group][key] = replacement
    delta = amount(replacement) - amount(previous)
    calculations = {}
    for line_group, total_key in (("earnings", "grossPay"), ("deductions", "totalDeductions")):
        values = row[line_group].values()
        old_total = row[total_key]
        if any(value is None for value in values):
            calculations[total_key] = None
        elif old_total is None:
            calculations[total_key] = sum(map(amount, values))
        else:
            calculations[total_key] = amount(old_total) + (delta if group == line_group else 0)
    gross = calculations["grossPay"]
    total = calculations["totalDeductions"]
    row.update(grossPay=money(gross) if gross is not None else None,
               totalDeductions=money(total) if total is not None else None,
               netPay=money(gross - total) if gross is not None and total is not None else None)
    if group == "deductions" and key == "SSS contribution":
        row["staffIssues"] = [issue for issue in row.get("staffIssues", []) if issue["code"] != "staff_sss_unavailable"]


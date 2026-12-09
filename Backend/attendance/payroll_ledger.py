"""Finalized earnings and loan-payment matching for payroll drafts."""
from datetime import date
from uuid import uuid4
from decimal import Decimal

from django.db import transaction
from django.db.models import Prefetch, Sum
from django.utils import timezone

from .importer import cutoff_attendance_rows
from .merge import normalized
from .payroll_matching import CutoffMatcher
from .models import AttendanceCutoff, FinalizedPayroll, FinalizedPayrollEarning, PayrollDraft, PayrollEmployeeAccount, PayrollLoan, PayrollLoanPayment
from .payroll_period import period_bounds
from .payroll_testing import is_testing_draft, testing_draft_query
from .statutory import ZERO


def lock_employees(employee_ids):
    for employee_id in sorted(set(employee_ids)):
        PayrollEmployeeAccount.objects.get_or_create(employee_id=employee_id)
        PayrollEmployeeAccount.objects.select_for_update().get(employee_id=employee_id)


def active_loan_payments():
    return PayrollLoanPayment.objects.filter(payroll__reversed_at__isnull=True)


def remaining_balance(loan):
    paid = active_loan_payments().filter(loan=loan).aggregate(total=Sum("amount"))["total"] or ZERO
    return loan.principal - paid


def plan_loan_deductions(employee_ids, period_end):
    plan = {employee_id: {"columns": set(), "loans": {}} for employee_id in employee_ids}
    for loan in PayrollLoan.objects.filter(employee_id__in=employee_ids).prefetch_related(
        Prefetch("payments", queryset=active_loan_payments()),
    ).order_by("pk"):
        entry = plan[loan.employee_id]
        if loan.starts_on > period_end:
            continue
        if loan.register_column:
            entry["columns"].add(loan.register_column)
        total_paid = ZERO
        paid_this_month = ZERO
        for payment in loan.payments.all():
            total_paid += payment.amount
            if (payment.payment_date.year, payment.payment_date.month) == (period_end.year, period_end.month):
                paid_this_month += payment.amount
        due = max(ZERO, min(loan.principal - total_paid, loan.monthly_installment - paid_this_month))
        if due:
            entry["loans"][f"loan:{loan.pk}"] = str(due)
    return {
        employee_id: {"columns": sorted(entry["columns"]), "loans": entry["loans"]}
        for employee_id, entry in plan.items()
    }


def snapshot_earnings(rows, period_start, period_end):
    earnings = []
    for row in rows:
        if not row.get("employeeId") or not row.get("workFrom") or not row.get("workThrough"):
            raise ValueError("Finalization requires a dated detachment row with a stable employee ID for every employee.")
        work_from, work_through = date.fromisoformat(row["workFrom"]), date.fromisoformat(row["workThrough"])
        if not period_start <= work_from <= work_through <= period_end:
            raise ValueError("All assignment work dates must fall within the payroll period.")
        if work_from.year != work_through.year or work_from <= date(work_from.year, 10, 31) < work_through:
            raise ValueError("Split any assignment crossing October 31 or December 31 into dated register rows.")
        basic_pay = row["earnings"].get("F", row["earnings"].get("Basic pay"))
        if basic_pay is None:
            raise ValueError("Supply basic pay for each dated assignment.")
        basic = Decimal(basic_pay)
        if basic < 0:
            raise ValueError("Basic pay cannot be negative in a finalized payroll.")
        earnings.append((normalized(row["employeeId"]), row["employeeName"], work_from, work_through, basic))
    return earnings


def finalization_metadata(final):
    return {
        "finalizedPayrollId": final.pk,
        "finalizedAt": final.finalized_at.isoformat(),
        "finalizedBy": {
            "userId": final.finalized_by_id,
            "username": final.finalized_by.get_username(),
        },
    }


@transaction.atomic
def finalize_payroll(draft_id, user):
    draft = PayrollDraft.objects.select_for_update().get(pk=draft_id)
    previous = FinalizedPayroll.objects.filter(draft=draft).first()
    if previous is not None:
        if previous.reversed_at:
            raise ValueError("This posting was reversed. Finalize the employee again from the cutoff.")
        return previous, False
    if is_testing_draft(draft):
        raise ValueError("Test drafts cannot post to the payroll ledger.")
    window = draft.results.get("payrollPeriodDates")
    if window is None:
        raise ValueError("Create a dated draft before finalizing payroll.")
    start, end = date.fromisoformat(window["start"]), date.fromisoformat(window["end"])
    if draft.results.get("sourceCutoffId"):
        cutoff_period = AttendanceCutoff.objects.filter(pk=draft.results["sourceCutoffId"]).values_list(
            "latest_upload__period", flat=True,
        ).first()
        if not cutoff_period or period_bounds(cutoff_period) != (start, end):
            raise ValueError("The dated payroll period must match the selected cutoff.")
    rows = draft.results["employees"]
    earnings = snapshot_earnings(rows, start, end)
    if any(row.get("netPay") is None or row.get("attendanceNeedsRecalculation") for row in rows):
        raise ValueError("Complete net pay for every employee before finalizing payroll.")
    if any(Decimal(row["netPay"]) < 0 for row in rows):
        raise ValueError("Resolve negative take-home pay before finalizing.")
    employee_ids = {row[0] for row in earnings}
    lock_employees(employee_ids)
    if FinalizedPayrollEarning.objects.filter(
        employee_id__in=employee_ids, payroll__period_end__gte=start, payroll__reversed_at__isnull=True,
    ).exclude(testing_draft_query("payroll__draft__")).exists():
        raise ValueError("An employee already has finalized payroll in an overlapping or later period.")
    if plan_loan_deductions(employee_ids, end) != draft.results["loanPlan"]:
        raise ValueError("Loan balances or terms changed. Regenerate the draft before finalizing.")

    final = FinalizedPayroll.objects.create(draft=draft, period_start=start, period_end=end,
                                            snapshot=draft.results, finalized_by=user)
    FinalizedPayrollEarning.objects.bulk_create([
        FinalizedPayrollEarning(payroll=final, employee_id=key, employee_name=name, work_from=work_from,
                                work_through=work_through, basic_pay=basic)
        for key, name, work_from, work_through, basic in earnings
    ])
    for employee_id, name in {key: name for key, name, *_ in earnings}.items():
        PayrollEmployeeAccount.objects.filter(pk=employee_id).exclude(employee_name=name).update(employee_name=name)
    payments = {}
    for row in rows:
        for key, value in row.get("allocatedExpenses", {}).items():
            if key.startswith("loan:"):
                loan_id = int(key.split(":")[1])
                payments[loan_id] = payments.get(loan_id, ZERO) + Decimal(value)
    PayrollLoanPayment.objects.bulk_create([
        PayrollLoanPayment(loan_id=loan_id, payroll=final, amount=amount, payment_date=end, recorded_by=user)
        for loan_id, amount in payments.items() if amount > 0
    ])
    return final, True



def employee_posting_rows(results, rows, cutoff_period):
    start, end = period_bounds(cutoff_period)
    if not rows or any(row.get("netPay") is None or row.get("attendanceNeedsRecalculation") for row in rows):
        raise ValueError("Complete the selected employee's net pay before finalizing.")
    if any(Decimal(row["netPay"]) < 0 for row in rows):
        raise ValueError("Resolve the selected employee's negative net pay before finalizing.")
    if any(row.get("unallocatedExpenses") for row in rows):
        raise ValueError("Resolve the selected employee's unallocated expenses before finalizing.")
    if results.get("payrollLayout") == "staff":
        if not results.get("dtrPeriod") or period_bounds(results["dtrPeriod"]) != (start, end):
            raise ValueError("The staff DTR dates must match the selected cutoff.")
        if any(not row.get("detachment") or row.get("profilePayBasis") != "DAILY" for row in rows):
            raise ValueError("Confirm the employee's dated daily pay profile before finalizing.")
        # The matching DTR and effective profile establish the assignment coverage
        # for this cutoff. These dates do not represent individual days worked.
        statutory_labels = {"SSS contribution", "PhilHealth contribution", "Pag-IBIG contribution", "Withholding tax"}
        rows = [{
            **row, "workFrom": start.isoformat(), "workThrough": end.isoformat(),
            "allocatedExpenses": {
                label: value for label, value in row["deductions"].items()
                if label not in statutory_labels and value is not None and Decimal(value)
            },
        } for row in rows]
    else:
        dates = results.get("payrollPeriodDates")
        if not dates or (dates["start"], dates["end"]) != (start.isoformat(), end.isoformat()):
            raise ValueError("Create a dated payroll draft for the selected cutoff before finalizing.")
    snapshot_earnings(rows, start, end)
    return rows, start, end


@transaction.atomic
def change_employee_postings(selections, action, user):
    draft_ids = {selection["draftId"] for selection in selections}
    drafts = {draft.pk: draft for draft in PayrollDraft.objects.select_for_update()
              .filter(pk__in=draft_ids).order_by("pk")}
    if drafts.keys() != draft_ids or any(is_testing_draft(draft) for draft in drafts.values()):
        raise ValueError("Select employees from saved live payroll drafts.")
    pairs = {(selection["draftId"], normalized(selection["employeeId"])) for selection in selections}
    employee_ids = [employee_id for _, employee_id in pairs]
    if len(set(employee_ids)) != len(selections):
        raise ValueError("Select each employee once. All assignments in the run are included.")
    cutoff_ids = {draft.results.get("sourceCutoffId") for draft in drafts.values()}
    cutoffs = {cutoff.pk: cutoff for cutoff in AttendanceCutoff.objects
               .select_related("latest_upload").select_for_update(of=("self",))
               .filter(pk__in=[cutoff_id for cutoff_id in cutoff_ids if cutoff_id]).order_by("pk")}
    selected_posting_ids = {
        (selection["draftId"], normalized(selection["employeeId"])): selection.get("postingId")
        for selection in selections
    }
    matchers = {}
    affected_cutoffs = {}
    lock_employees(employee_ids)
    changed = []
    for draft_id, employee_id in sorted(pairs):
        draft = drafts[draft_id]
        posting = FinalizedPayroll.objects.filter(source_draft=draft, subject_employee_id=employee_id,
                                                 reversed_at__isnull=True).first()
        cutoff = cutoffs.get(draft.results.get("sourceCutoffId"))
        if action == "reverse":
            expected_id = selected_posting_ids[draft_id, employee_id]
            if posting is None:
                if FinalizedPayroll.objects.filter(pk=expected_id, source_draft=draft, subject_employee_id=employee_id,
                                                  reversed_at__isnull=False).exists():
                    continue
                raise ValueError("This employee has no selected-employee finalization to undo.")
            if posting.pk != expected_id:
                raise ValueError("The employee's posting has changed. Reload the cutoff before undoing it.")
            if FinalizedPayrollEarning.objects.filter(
                employee_id=employee_id, payroll__reversed_at__isnull=True,
                payroll__period_end__gte=posting.period_end,
            ).exclude(payroll=posting).exists():
                raise ValueError("Undo the employee's later finalized payroll before reversing this one.")
            posting.reversed_at = timezone.now()
            posting.reversed_by = user
            posting.save(update_fields=["reversed_at", "reversed_by"])
        elif posting is None:
            if not cutoff or hasattr(draft, "finalization") or draft.results.get("employeePosting"):
                raise ValueError("Select an employee from an open draft linked to a cutoff.")
            if cutoff.pk not in matchers:
                matchers[cutoff.pk] = CutoffMatcher(cutoff_attendance_rows(cutoff))
            rows = [row for row in draft.results["employees"] if normalized(row.get("employeeId")) == employee_id]
            matches = {matchers[cutoff.pk].match(row["employeeId"], row["employeeName"])[0] for row in rows}
            if len(matches) != 1 or None in matches:
                raise ValueError("Match the selected employee to one attendance row before finalizing.")
            rows, start, end = employee_posting_rows(draft.results, rows, cutoff.latest_upload.period)
            if draft.results.get("payrollLayout") == "staff":
                plan = plan_loan_deductions([employee_id], end)
                if plan[employee_id]["loans"]:
                    raise ValueError("Reconcile the employee's scheduled ledger loan deductions before finalizing staff payroll.")
            else:
                saved_plan = draft.results.get("loanPlan", {}).get(employee_id)
                if saved_plan is None:
                    raise ValueError("Regenerate the dated draft with the selected employee's loan plan.")
                plan = {employee_id: saved_plan}
            child = PayrollDraft.objects.create(
                fingerprint=uuid4().hex, period=cutoff.latest_upload.period,
                register_filename=draft.register_filename, deductions_filename=draft.deductions_filename,
                created_by=user, results={
                    **draft.results, "employeePosting": True, "employees": rows, "loanPlan": plan,
                    "payrollPeriodDates": {"start": start.isoformat(), "end": end.isoformat()},
                },
            )
            posting, _ = finalize_payroll(child.pk, user)
            posting.source_draft = draft
            posting.subject_employee_id = employee_id
            posting.save(update_fields=["source_draft", "subject_employee"])
        if cutoff:
            if cutoff.pk not in matchers:
                matchers[cutoff.pk] = CutoffMatcher(cutoff_attendance_rows(cutoff))
            entry = posting.snapshot["employees"][0]
            matched, _ = matchers[cutoff.pk].match(entry["employeeId"], entry["employeeName"])
            if matched:
                affected_cutoffs.setdefault(cutoff.pk, []).append({
                    "employeeNo": matched.number or None, "employeeName": matched.name,
                })
        changed.append({
            "draftId": draft_id, "employeeId": employee_id, "postingId": posting.pk,
            **({"reversedAt": posting.reversed_at.isoformat(), "reversedBy": posting.reversed_by_id}
               if posting.reversed_at else {}),
        })
    from .api import update_cutoff_status

    for cutoff_id, employees in affected_cutoffs.items():
        update_cutoff_status(cutoff_id, {
            "status": "ready" if action == "finalize" else "for_approval", "employees": employees,
        })
    return changed

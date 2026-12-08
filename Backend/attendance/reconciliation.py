from collections import defaultdict
from decimal import Decimal

from .importer import MISSING_IDS
from .merge import normalized


def compare_attendance(draft, cutoff):
    attendance = cutoff["employees"]
    by_name = defaultdict(list)
    by_id = defaultdict(list)
    for index, row in enumerate(attendance):
        by_name[normalized(row["employeeName"])].append(index)
        employee_no = normalized(row["employeeNo"])
        if employee_no not in MISSING_IDS:
            by_id[employee_no].append(index)

    claims = defaultdict(list)
    rows = []
    for employee in draft.results["employees"]:
        employee_id = normalized(employee.get("employeeId"))
        detachment = normalized(employee.get("detachment"))
        row = {
            "registerRow": employee["registerRow"],
            "employeeName": employee["employeeName"],
            "employeeId": employee.get("employeeId"),
            "status": "unmatched",
            "registerRegularHours": employee.get("registerRegularHours"),
            "candidateAttendanceRows": [],
        }
        rows.append(row)
        if detachment and detachment != normalized(cutoff["detachment"]):
            row["status"] = "different_detachment"
            continue

        candidates = by_id.get(employee_id)
        row["matchBy"] = "employee_id" if candidates else "name"
        if not candidates:
            candidates = [
                index for index in by_name[normalized(employee["employeeName"])]
                if employee_id in MISSING_IDS or normalized(attendance[index]["employeeNo"]) in MISSING_IDS
            ]
        for index in candidates:
            claims[index].append(row)
        row["candidateAttendanceRows"] = [index + 1 for index in candidates]

    matched = set()
    for row in rows:
        candidates = row["candidateAttendanceRows"]
        if not candidates:
            continue
        index = candidates[0] - 1
        if len(candidates) != 1 or len(claims[index]) != 1:
            row["status"] = "ambiguous"
            continue
        matched.add(index)
        attendance_hours = attendance[index]["regularHours"]
        register_hours = row["registerRegularHours"]
        row.update(
            status="matched",
            attendanceRegularHours=attendance_hours,
            regularHoursDifference=(
                str(Decimal(str(attendance_hours)) - Decimal(register_hours))
                if attendance_hours is not None and register_hours is not None else None
            ),
        )

    return {
        "draftId": draft.pk,
        "draftPeriod": draft.period,
        "cutoffId": cutoff["cutoffId"],
        "cutoffPeriod": cutoff["period"],
        "detachment": cutoff["detachment"],
        "rows": rows,
        "attendanceRows": [
            {"attendanceRow": index + 1, **row,
             "status": "matched" if index in matched else "ambiguous" if claims.get(index) else "unmatched"}
            for index, row in enumerate(attendance)
        ],
    }

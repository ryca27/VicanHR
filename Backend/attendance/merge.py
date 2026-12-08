"""Identity rules shared by the importer and the initial cutoff backfill."""
import hashlib
import json
import re


def normalized(value):
    return " ".join(str(value or "").upper().split())


def scope_key(branch, period):
    period = re.sub(r"\s*([-–—,])\s*", lambda m: "," if m[1] == "," else "-", normalized(period))
    return hashlib.sha256(json.dumps([normalized(branch), period]).encode()).hexdigest()


def merge_rows(existing, incoming):
    result = list(existing)
    seen = set()
    matched = set()
    for row in incoming:
        name = normalized(row["EMPLOYEE NAME"])
        number = normalized(row["EMPLOYEE NO."])
        if (name, number) in seen:
            raise ValueError("Duplicate employee name and number. Check the workbook before uploading.")
        seen.add((name, number))
        index = attendance_match_index(result, row)
        if index is None:
            matched.add(len(result))
            result.append(row)
        elif index in matched:
            raise ValueError("More than one uploaded attendance row matches the same employee.")
        elif result[index].get("payrollStatus") == "ready":
            matched.add(index)
            result[index] = {**result[index], "pendingAttendance": row}
        else:
            matched.add(index)
            metadata = {key: result[index][key] for key in ("payrollStatus",) if key in result[index]}
            result[index] = {**row, **metadata}
    return result


def attendance_match_index(rows, target):
    name = normalized(target["EMPLOYEE NAME"])
    number = normalized(target.get("EMPLOYEE NO."))
    missing = ("", "#N/A", "N/A")
    by_name = [index for index, row in enumerate(rows) if normalized(row["EMPLOYEE NAME"]) == name]
    by_number = [index for index, row in enumerate(rows)
                 if number not in missing and normalized(row.get("EMPLOYEE NO.")) == number]
    exact = [index for index in by_number if index in by_name]
    if len(exact) == 1:
        return exact[0]
    if len(by_number) == 1 and not by_name:
        return by_number[0]
    if by_number:
        raise ValueError("Employee name and number conflict or are ambiguous. Verify the attendance identity.")
    possible = [index for index in by_name if number in missing or normalized(rows[index].get("EMPLOYEE NO.")) in missing]
    if len(possible) == 1 and len(by_name) == 1:
        return possible[0]
    if possible:
        raise ValueError("Multiple employees share a name. Supply distinct employee numbers.")
    return None

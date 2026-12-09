"""Match payroll source rows to employees within a single saved cutoff."""
import re
from collections import defaultdict
from dataclasses import dataclass

from .merge import normalized

MISSING_NUMBERS = {"", "#N/A", "N/A"}


def employee_number(value):
    value = normalized(value)
    return "" if value in MISSING_NUMBERS else value


def name_tokens(value):
    return tuple(re.findall(r"[^\W_]+", normalized(value)))


def name_variants(value):
    tokens = name_tokens(value)
    return (tokens, tokens[:-1]) if tokens and len(tokens[-1]) == 1 else (tokens,)


@dataclass(frozen=True)
class CutoffEmployee:
    number: str
    name: str


class CutoffMatcher:
    def __init__(self, employees):
        self.by_number = defaultdict(list)
        self.by_name = defaultdict(list)
        self.by_alias = defaultdict(list)
        for row in employees:
            employee = CutoffEmployee(employee_number(row.get("EMPLOYEE NO.")), row["EMPLOYEE NAME"])
            if employee.number:
                self.by_number[employee.number].append(employee)
            variants = name_variants(employee.name)
            self.by_name[variants[0]].append(employee)
            for variant in variants:
                self.by_alias[variant].append(employee)

    def match(self, number, name):
        number = employee_number(number)
        variants = name_variants(name)
        name_matches = self.by_name.get(variants[0], [])
        if not name_matches and variants[0]:
            name_matches = list(dict.fromkeys(
                employee for variant in variants for employee in self.by_alias.get(variant, ())
            ))
        number_matches = self.by_number.get(number, [])
        if len(number_matches) == 1:
            if len(name_matches) == 1 and name_matches[0] != number_matches[0]:
                return None, "Employee ID and name identify different employees."
            return number_matches[0], "Employee ID"
        if len(number_matches) > 1:
            same_name = [employee for employee in number_matches if employee in name_matches]
            if len(same_name) == 1:
                return same_name[0], "Employee ID and name"
            return None, "More than one cutoff row uses this employee ID."
        if len(name_matches) == 1:
            if number and name_matches[0].number:
                return None, "Workbook ID differs from the ID on the matching cutoff name."
            return name_matches[0], "Employee name"
        if name_matches:
            return None, "More than one cutoff employee matches this name."
        return None, "No matching employee was found in this cutoff."


def match_workbook_items(employees, items):
    matcher = CutoffMatcher(employees)
    matched, unmatched = [], []
    for item in items:
        employee, result = matcher.match(item["sourceEmployeeId"], item["sourceEmployeeName"])
        if employee:
            matched.append({**item, "employeeId": employee.number or None, "employeeName": employee.name,
                            "matchedBy": result})
        else:
            unmatched.append({**item, "reason": result})
    return {"matched": matched, "unmatched": unmatched}

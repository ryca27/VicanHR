"""Read saved cutoff dates independently of the printed payroll register header."""
import calendar
import re
from datetime import date

from rest_framework import serializers


MONTHS = {
    key.lower(): index
    for index in range(1, 13)
    for key in (calendar.month_name[index], calendar.month_abbr[index])
}
MONTHS["sept"] = 9


def period_bounds(label):
    value = re.sub(r"[–—]", "-", label.strip())
    iso = re.fullmatch(r"(\d{4}-\d{2}-\d{2})\s*(?:to|-)\s*(\d{4}-\d{2}-\d{2})", value, re.I)
    monthly = re.fullmatch(r"([a-z]+)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})[\s,]+(\d{4})", value, re.I)
    year_first = re.fullmatch(r"(\d{4})\s+([a-z]+)\.?\s+(\d{1,2})\s*-\s*(\d{1,2})", value, re.I)
    if iso:
        start, end = map(date.fromisoformat, iso.groups())
    elif monthly or year_first:
        month, first, last, year = monthly.groups() if monthly else (
            year_first[2], year_first[3], year_first[4], year_first[1],
        )
        index = MONTHS.get(month.lower())
        if index is None:
            raise ValueError("Use a valid month in the payroll cutoff period.")
        start, end = date(int(year), index, int(first)), date(int(year), index, int(last))
    else:
        raise ValueError("Use a date range with a year for the payroll cutoff.")
    if start > end:
        raise ValueError("The payroll cutoff start date must be on or before its end date.")
    return start, end


class PayrollPeriod(serializers.Serializer):
    start = serializers.DateField()
    end = serializers.DateField()

    def validate(self, attrs):
        if attrs["start"] > attrs["end"]:
            raise serializers.ValidationError("The payroll start date must be on or before its end date.")
        return attrs

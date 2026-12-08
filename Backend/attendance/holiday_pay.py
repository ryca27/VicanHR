"""Rate and attendance rules for worked holidays in staff payroll."""
from collections import defaultdict
from decimal import Decimal

from rest_framework import serializers

from .staff_payroll import STAFF_HOURS_PER_DAY

HOLIDAY_RULES = {
    "regular": ("Legal Holiday", "legal", "2.00", "2.60"),
    "special_non_working": ("Special Non-Working Holiday", "special", "1.30", "1.50"),
    "special_working": ("Special Working Day", "special", "1.00", "1.30"),
    "company_working": ("Company Premium Day", "special", "1.00", "1.30"),
}


def hours_field(**kwargs):
    return serializers.DecimalField(max_digits=6, decimal_places=2, min_value=Decimal(0), **kwargs)


def multiplier_field():
    return serializers.DecimalField(max_digits=6, decimal_places=3, min_value=Decimal(1), required=False)


class ApprovedHolidayWork(serializers.Serializer):
    date = serializers.DateField()
    classification = serializers.ChoiceField(tuple(HOLIDAY_RULES))
    approvalReference = serializers.CharField(max_length=120)
    attendanceBucket = serializers.ChoiceField(("legal", "special"), required=False)
    restDay = serializers.BooleanField()
    regularHours = hours_field(max_value=STAFF_HOURS_PER_DAY)
    overtimeHours = hours_field(max_value=Decimal(16))
    regularHoursIncludedInBasic = hours_field(max_value=STAFF_HOURS_PER_DAY)
    approvedRegularMultiplier = multiplier_field()
    approvedOvertimeMultiplier = multiplier_field()

    def validate(self, attrs):
        if attrs["regularHoursIncludedInBasic"] > attrs["regularHours"]:
            raise serializers.ValidationError("Hours already in basic pay cannot exceed holiday regular hours.")
        if not (attrs["regularHours"] or attrs["overtimeHours"]):
            raise serializers.ValidationError("Enter worked holiday hours.")
        return attrs


def holiday_pay(work, hours, hourly, period):
    totals = defaultdict(Decimal)
    amounts = defaultdict(Decimal)
    days = set()
    for day in work:
        date = day["date"]
        if not period[0] <= date <= period[1] or date in days:
            raise ValueError("Each approved holiday work date must be unique and inside the cutoff.")
        days.add(date)
        label, bucket, working_day, rest_day = HOLIDAY_RULES[day["classification"]]
        bucket = day.get("attendanceBucket", bucket)
        day_floor = Decimal(rest_day if day["restDay"] else working_day)
        regular_rate = day.get("approvedRegularMultiplier", day_floor)
        overtime_factor = Decimal("1.25") if day_floor == 1 else Decimal("1.30")
        overtime_floor = regular_rate * overtime_factor
        overtime_rate = day.get("approvedOvertimeMultiplier", overtime_floor)
        if regular_rate < day_floor or overtime_rate < overtime_floor:
            raise ValueError(f"The approved holiday rate for {date} is below the applicable minimum.")
        regular = day["regularHours"]
        overtime = day["overtimeHours"]
        included = day["regularHoursIncludedInBasic"]
        totals[bucket, "regular"] += regular
        totals[bucket, "overtime"] += overtime
        totals["included"] += included
        if regular:
            amounts[f"{label} Pay"] += hourly * (regular * regular_rate - included)
        if overtime:
            amounts[f"{label} Overtime"] += hourly * overtime * overtime_rate

    for bucket in ("legal", "special"):
        for kind, field in (("regular", f"{bucket}HolidayHours"), ("overtime", f"{bucket}HolidayOtHours")):
            if totals[bucket, kind] != hours(field):
                raise ValueError(f"Approve the dates and classifications for all {bucket} holiday {kind} hours in the DTR.")
    if totals["included"] > hours("regularHours"):
        raise ValueError("Approved holiday hours already in basic pay exceed the saved regular hours.")
    return dict(amounts)

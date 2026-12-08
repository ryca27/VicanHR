"""Identify test drafts and the pre-existing fictional ledger fixture."""
from django.db.models import Q

TEST_PERIOD_SUFFIX = "(fictional ledger test)"
DEMO_LEDGER_EMPLOYEE_ID = "DEMO-LEDGER-2026"


def testing_draft_query(prefix=""):
    flagged = Q(**{f"{prefix}results__isTest__isnull": False, f"{prefix}results__isTest": True})
    return flagged | Q(**{f"{prefix}period__iendswith": TEST_PERIOD_SUFFIX})


def is_testing_draft(draft):
    return draft.results.get("isTest") is True or draft.period.lower().endswith(TEST_PERIOD_SUFFIX)

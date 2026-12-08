"""
URL configuration for config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.1/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.conf import settings
from django.contrib import admin
from django.contrib.staticfiles.urls import staticfiles_urlpatterns
from django.contrib.auth.views import LoginView
from attendance.api import attendance, attendance_detail, attendance_row_update, preview_workbook
from attendance.payroll_overrides import override_draft_amount
from attendance.payroll_api import attendance_reconciliation, create_payroll_draft, payroll_draft
from attendance.workbooks.api import preview_payroll_workbook, save_cutoff_workbooks
from attendance.payroll_ledger_api import (
    expense_employee_detail, expense_employees, finalize_payroll_draft, payroll_employee_postings, payroll_loan_payment, payroll_loans, thirteenth_month_pay,
)
from .login import csrf, session_login
from attendance.views import upload_summary
from django.urls import path, include
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularSwaggerView,
    SpectacularRedocView,
)

urlpatterns = [
    path("api/payroll/cutoffs/<int:pk>/workbooks/", save_cutoff_workbooks),
    path("api/payroll/workbooks/preview/", preview_payroll_workbook),
    path("api/payroll/drafts/", create_payroll_draft),
    path("api/payroll/drafts/<int:pk>/", payroll_draft),
    path("api/payroll/drafts/<int:pk>/amount-overrides/", override_draft_amount),
    path("api/payroll/drafts/<int:pk>/attendance/<int:cutoff_id>/", attendance_reconciliation),
    path("api/payroll/drafts/<int:pk>/finalize/", finalize_payroll_draft),
    path("api/payroll/employee-postings/", payroll_employee_postings),
    path("api/payroll/loans/", payroll_loans),
    path("api/payroll/expense-employees/", expense_employees),
    path("api/payroll/expense-employees/detail/", expense_employee_detail),
    path("api/payroll/loans/<int:pk>/payments/", payroll_loan_payment),
    path("api/payroll/thirteenth-month/<int:year>/", thirteenth_month_pay),
    path("api/auth/csrf/", csrf),
    path("api/auth/login/", session_login),
    path("api/attendance/preview/", preview_workbook),
    path("api/attendance/<int:pk>/", attendance_detail),
    path("api/attendance/<int:pk>/employee-hours/", attendance_row_update),
    path("api/attendance/", attendance),
    path("attendance/login/", LoginView.as_view(template_name="attendance/login.html",
                                               next_page="attendance-upload"), name="attendance-login"),
    path("attendance/upload/", upload_summary, name="attendance-upload"),
    path('admin/', admin.site.urls),
    path('api/', include('todo.urls')),
    path(
        "api/schema/",
        SpectacularAPIView.as_view(),
        name="schema",
    ),

    # Interactive Swagger UI
    path(
        "api/docs/",
        SpectacularSwaggerView.as_view(
            url_name="schema"
        ),
        name="swagger-ui",
    ),

    # Alternative API documentation
    path(
        "api/redoc/",
        SpectacularRedocView.as_view(
            url_name="schema"
        ),
        name="redoc",
    ),
]


if settings.DEBUG:
    urlpatterns += staticfiles_urlpatterns()

from rest_framework.permissions import BasePermission


SUBMISSION_ROLES = ("admin", "finance")


def can_submit_attendance(user):
    return (user.is_authenticated and user.is_active
            and user.groups.filter(name__in=SUBMISSION_ROLES).exists())


class CanImportAttendance(BasePermission):
    def has_permission(self, request, view):
        return can_submit_attendance(request.user)

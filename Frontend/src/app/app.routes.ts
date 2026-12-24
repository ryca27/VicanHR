import type { Routes } from '@angular/router';
import { Home } from './Home/home';

const loadPayrollRecords = () => import('./Features/payroll/payroll-records/payroll-records').then(module => module.PayrollRecords);
const loadSavedAttendance = () => import('./Features/payroll/saved-attendance/saved-attendance').then(module => module.SavedAttendance);
const loadPayroll = () => import('./Features/payroll/payroll').then(module => module.Payroll);
const loadPayrollCutoff = () => import('./Features/payroll/payroll-cutoff/payroll-cutoff').then(module => module.PayrollCutoff);
const loadLogin = () => import('./Login/login').then(module => module.LoginComponent);

export const routes: Routes = [
    { path: 'expay', loadComponent: loadPayrollRecords, data: { section: 'expenseOverview' } },
    { path: 'expay/employee', loadComponent: loadPayrollRecords, data: { section: 'expenseEmployee' } },
    { path: 'payroll/loans', loadComponent: loadPayrollRecords, data: { section: 'expenseOverview' } },
    { path: 'payroll/thirteenth-month', loadComponent: loadPayrollRecords, data: { section: 'thirteenth' } },
    { path: 'payroll/testing', loadComponent: loadPayroll, data: { testing: true } },
    { path: 'payroll/testing/drafts/:id', loadComponent: loadPayrollRecords, data: { section: 'draft', testing: true } },
    { path: 'payroll/testing/expenses', loadComponent: loadPayrollRecords, data: { section: 'expenseEmployee', testing: true } },
    { path: 'payroll/testing/thirteenth-month', loadComponent: loadPayrollRecords, data: { section: 'thirteenth', testing: true } },
    { path: 'payroll/drafts', loadComponent: loadPayrollRecords, data: { section: 'drafts' } },
    { path: 'payroll/drafts/:id', loadComponent: loadPayrollRecords, data: { section: 'draft' } },
    { path: 'attendance/:id', loadComponent: loadSavedAttendance },
    { path: '', component: Home },
    { path: 'payroll', loadComponent: loadPayroll, data: { roles: ['admin', 'hr'] } },
    { path: 'cutoff/period/:period', loadComponent: loadPayrollCutoff },
    { path: 'cutoff/:id', loadComponent: loadPayrollCutoff },
    { path: 'login', loadComponent: loadLogin },
];

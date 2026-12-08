export interface AttendanceUpload {
    detachment: string;
    employeeNo: string;
    employeeName: string;
  
    regularRate: number | null;
    regularHours: number | null;
    regularPay: number | null;
  
    overtimeHours: number | null;
    overtimePay: number | null;
  
    grossPay: number | null;
  
    sssEmployee: number | null;
    sssEmployer: number | null;
    philhealthEmployee: number | null;
    philhealthEmployer: number | null;
    pagibig: number | null;
  
    cashBond: number | null;
    training: number | null;
  
    totalDeductions: number | null;
    netPay: number | null;
  
    rawCells: string[];
  }

  export type AttendanceHourField = 'regularHours' | 'overtimeHours' | 'nightDifferentialHours' |
    'wdoHours' | 'btrHours' | 'legalHolidayHours' | 'legalHolidayOtHours' |
    'specialHolidayHours' | 'specialHolidayOtHours';

  export type CutoffPayrollStatus = 'ready' | 'for_approval' | 'needs_attention';

  export interface EmployeePayrollPosting {
    draftId: number;
    employeeId: string;
    postingId?: number;
    blocker?: string;
  }

  export interface AttendanceRecord {
    payrollStatus?: CutoffPayrollStatus;
    calculatedPay?: {
        grossPay: string | null;
        totalDeductions: string | null;
        netPay: string | null;
        knownDeductions?: string | null;
        sss?: string | null;
        sssEmployerShare?: string | null;
        philhealth?: string | null;
        pagibig?: string | null;
        withholdingTax?: string | null;
        finalizedPayslip?: {
            employeeId: string;
            employeeName: string;
            detachment: string;
            periodStart: string;
            periodEnd: string;
            payDate: string;
            earnings: { label: string; amount: string }[];
            deductions: { label: string; amount: string }[];
        };
        unavailableSssRegisterRows?: number[];
        draftRegisterRows?: number[];
        attendanceNeedsRecalculation?: string;
        overrideAmounts?: Record<string, string | null>;
        employeePosting?: EmployeePayrollPosting;
        staffRegister?: {
            regularDays: string | null;
            earnings: Record<string, string | null>;
            deductions: Record<string, string | null>;
        };
    };
    employeeNo?: string | null;
    employeeName: string;
    detachment?: string | null;
    adjustmentPeriods?: string[];
    adjustmentHours?: Partial<Record<AttendanceHourField, number>>;
    regularHours: number | null;
    overtimeHours: number | null;
    nightDifferentialHours: number | null;
    wdoHours: number | null;
    btrHours: number | null;
    legalHolidayHours: number | null;
    legalHolidayOtHours: number | null;
    specialHolidayHours: number | null;
    specialHolidayOtHours: number | null;
  }

  export interface AttendanceParseResult {
    agency: string | null;
    branch: string | null;
    address: string | null;
    period: string | null;
    totalEmployees: number;
    employees: AttendanceRecord[];
    errors: string[];
    validationError: string;
    warnings?: string[];
  }

  export interface UploadValidation {
    isShown: boolean;
    isAccepted: boolean;
    message: string;
    warnings?: string[];
  }

  export interface Upload {
    attendance: AttendanceParseResult[];
    expense: AttendanceParseResult[];
    allowance: AttendanceParseResult[];
  }

export interface AttendanceAdjustmentSource {
  period: string;
  filename: string;
}

export interface CutoffCalculationSummary {
  draftId: number;
  period: string;
  dtrPeriod: string | null;
  isFinalized: boolean;
  unmatchedRegisterRows: number;
  employeesWithUnavailableNetPay: number;
  hasPayrollPeriodDates?: boolean;
  hasEmployeePostings?: boolean;
  payrollLayout?: string | null;
  hasNegativeNetPay?: boolean;
}

export interface AttendancePost {
    calculatedPayroll?: CutoffCalculationSummary;
  adjustments?: AttendanceAdjustmentSource[];
  period: string;
  detachment: string;
  employees: (AttendanceRecord & { detachment: string | null })[];
}

export type PayrollWorkbookType = 'expenses' | 'allowances';

export interface PayrollWorkbookPreview {
  layout: 'staff' | 'smco';
  worksheets: {
    name: string;
    category: 'Expense' | 'Allowance' | 'Adjustment';
    itemCount: number;
    totalAmount?: string;
  }[];
}

export interface CheckedPayrollWorkbook {
  file: File;
  documentType: PayrollWorkbookType;
  preview: PayrollWorkbookPreview;
}

export interface SavedPayrollCutoff {
  cutoffId: number;
  period: string;
  detachment: string;
  attendanceRows?: number;
  adjustments?: AttendanceAdjustmentSource[];
  payrollWorkbooks: (PayrollWorkbookPreview & {
    documentType: PayrollWorkbookType;
    filename: string;
  })[];
}


export type PayrollDraftFileField =
  | 'register' | 'deductions' | 'staffDtr' | 'staffAllowances'
  | 'employeeProfiles' | 'payrollItems' | 'statutoryInputs' | 'staffCalculationInputs';

export type PayrollDraftFiles = Partial<Record<PayrollDraftFileField, File>>;

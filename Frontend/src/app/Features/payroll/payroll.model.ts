export interface PayrollDraftSummary {
    draftId: number;
    sourceCutoffId?: number | null;
    period: string;
    isFinalized: boolean;
}

export interface Attendance {
    regularHours: number,
    oTHours?: number,
    nDHours?: number,
    wDOHours?: number,
    bTRHours?: number,
    lHHours?: number,
    lHOTHours?: number,
    sHHour?: number,
    sHOTHours?: number,
}

export interface Deductions{
    sSSEYEE?: number,
    sSSEYER?: number,
    pHICEYEE?: number,
    pHICEYER?: number,
    sSSSalaryLoan?: number,
    sSSCalamityLoan?: number,
    sSSEmergencyLoan?: number,
    sSSConsolidatedLoan?: number,
    pagibigSalaryLoan?: number,
    pagibigCalamityLoan?: number,
    pagibigSafeLoan?: number,
    cashBond?: number,
    benlifeInsurance?: number,
    PHICContriAdditional?: number,
    sSSContriAddiditional?: number,
    groupInsurance?: number,
    paraphernalia?: number,
    uniform?: number,
    sogccLoan?: number,
    damageLoses?: number,
    familySupport?: number,
    trainingSchool?: number,
    training?: number,
    cashAdvance?: number,
    camatben?: number,
    overpayment?: number,
    rlm?: number,
    firing?: number,
    hmo?: number,
    basketballUniform?: number,
    christmasPartyContribution?: number,
    neuroDrugTest?: number,
    medical?: number,
    smertTraining?: number,
    smertUniform?: number,
    cmppTraining?: number,
    securityLicense?: number,
    lateAbsences?: number,
    rainCoatBoots?: number,
    trafficVest?: number,
    licenseVerification?: number,
    carLoan?: number,
    rf?: number,
    miscellaneous?: number,
    witholdingTax?: number,
}

export interface OtherDeductions{
    storeRF?: number,
    license?: number,
    sOGCC?: number,

}

export interface Allowance{
    mealAllowance?: number,
    allowance?: number,
    transportationAllowance?: number
}

export interface AttendanceAdjustment{

}

export interface Employee {
    employeeId: string,
    employeeName: string,
    detachment: string,
    attendance: Attendance,
    deductions: Deductions,
    
    allowance: Allowance
}

export interface CreatePayroll{
    period: string,
    isAttendanceAdjustment: boolean,
    employee: Employee[]
}
export interface CutoffWorkbookItem {
  label: string;
  category: 'Expense' | 'Allowance' | 'Adjustment';
  amount: string;
  sourceEmployeeId: string | null;
  sourceEmployeeName: string | null;
}

export interface CutoffPayrollWorkbooks {
  period: string;
  detachment: string;
  workbooks: {
    filename: string;
    matched: (CutoffWorkbookItem & { employeeId: string | null; employeeName: string; matchedBy: string })[];
    unmatched: (CutoffWorkbookItem & { reason: string })[];
  }[];
}

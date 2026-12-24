export interface PayrollCutoffEmployee{
    employeeNo: string;
    employeeName: string;
    detachment: string;
    incomeSource: payrollCutoffIncome;
    deductionSource: payrolCutoffDeduction;
    grossPay: number;
    totalDeductions: number;
    netPay:number;
    payrollPeriod: string;
    status: number;
    actions: number[];
    isFinalized: boolean;
}

export interface payrollCutoffIncome{
    regularHours: number;
    regularPay: number;
    allowance?: number;
    oTHours?: number;
    oTPay?: number | null;
    lHOTHours?: number | null;
    lHOTPay?: number | null;
    sHOTHours?: number | null;
    sHOTPay?: number | null;
    nDHours?: number | null;
    nDPay?: number | null;
    uniformAllowance?: number | null;
    wDOHours?: number | null;
    wDOPay?: number | null;
    sSSLoanRefund?: number | null;
    cBRefund?: number | null;
    sSSContRefund?: number | null;
}

export interface payrolCutoffDeduction{
    sSSEyee?: number | null;
    sSSEyer?: number | null;
    philHealthEyee?: number | null;
    philHealthEyer?: number | null;
    sSSLoanSalary?: number | null;
    sSSLoanCalamity?: number | null;
    cashBond?: number | null;
    benlifeInsurance?: number | null;
    groupInsurance?: number | null;
    uniformParaphernalia?: number | null;
    paraphernalia?: number | null;
    training?: number | null;
    additionalPhicContribution?: number | null;
    additionalSSSContribution?: number | null;
    pagibigContribution?: number | null;
    sSSCondonation?: number | null;
    familySupport?: number | null;
    trainingSchool?: number | null;
    license?: number | null;
    sogcc1creditcoop?: number | null;
    sogcc2creditcoop?: number | null;
}

export interface PayrollRowDetails extends Omit<PayrollCutoffEmployee,
    'incomeSource' | 'grossPay' | 'totalDeductions' | 'netPay'> {
    incomeSource: Omit<payrollCutoffIncome, 'regularHours' | 'regularPay'> & {
        regularHours: number | null;
        regularPay: number | null;
        btrHours?: number | null;
        legalHolidayHours?: number | null;
        specialHolidayHours?: number | null;
    };
    grossPay: number | null;
    totalDeductions: number | null;
    netPay: number | null;
}


export interface PayrollDetailSection {
    title: string;
    fields: {
        label: string;
        value: number | null;
        editLine?: { group?: 'earnings' | 'deductions'; label: string; allowNew?: boolean };
    }[];
    format?: 'decimal' | 'currency';
}

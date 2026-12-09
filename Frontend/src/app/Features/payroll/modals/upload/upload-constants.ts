import {Expenses} from './upload.models'
//File type list
export const fileTypeList = [
    {'value':'attendance', 'label':'Attendance'},
    {'value':'attendance_adjustment', 'label':'Attendance Adjustment'},
]

export const payrollFileTypeList = [
    ...fileTypeList,
    { value: 'expenses', label: 'Expense' },
    { value: 'allowances', label: 'Allowance' },
];
export const expenseTypeList =[
    {'value':'training', 'label':'Training'},
    {'value':'equipment', 'label':'Equipment'},
]

export const allowanceTypeList = [
    {'value':'allowance', 'label':'Allowance'},
    {'value':'uniformAllowance', 'label':'Uniform Allowance'},
]

export const fileTypeLabel: string = 'File Type';
export const expenseTypeLabel: string = 'Expense Type';
export const allowanceTypeLabel: string = 'Allowance Type';

export const monthMap: Record<string,number> = {
    january: 0, jan: 0,
    february: 1, feb: 1,
    march: 2, mar: 2,
    april: 3, apr: 3,
    may: 4,
    june: 5, jun: 5,
    july: 6, jul: 6,
    august: 7, aug: 7,
    september: 8, sep: 8, sept: 8,
    october: 9, oct: 9,
    november: 10, nov: 10,
    december: 11, dec: 11,
}

export const SHEET_TO_EXPENSE: Record<string, keyof Expenses> = {
    'SSS SALARY LOAN': 'sSSSalaryLoan',
    'SSS CALAMITY LOAN': 'sSSCalamityLoan',
    'SSS EMERGENCY LOAN': 'sSSEmergencyLoan',
    'SSS CONSOLIDATED LOAN': 'sSSConsolidatedLoan',
    'PAGIBIG SALARY LOAN': 'pagibigSalaryLoan',
    'PAGIBIG CALAMITY LOAN': 'pagibigCalamityLoan',
    'PAGIBIG SAFE LOAN': 'pagibigSafeLoan',
    'CASH BOND': 'cashBond',
    'BENLIFE INSURANCE': 'benlifeInsurance',
    'PHIC CONTRI ADDL': 'PHICContriAdditional',
    'SSS CONTRI ADDL': 'sSSContriAddiditional',
    'GROUP INSURANCE': 'groupInsurance',
    'PARAPHERNALIA': 'paraphernalia',
    'UNIFORM': 'uniform',
    'SOGCC LOAN': 'sogccLoan',
    'DAMAGES | LOSSES': 'damageLoses',
    'FAMILY SUPPORT': 'familySupport',
    'TRAINING SCHOOL': 'trainingSchool',
    'TRAINING': 'training',
    'CASH ADVANCE': 'cashAdvance',
    'CA - MATBEN': 'camatben',
    'OVERPAYMENT': 'overpayment',
    'RLM': 'rlm',
    'FIRING': 'firing',
    'HMO': 'hmo',
    'BASKETBALL UNIFORM': 'basketballUniform',
    'CHRISTMAS PARTY CONTRIBUTION': 'christmasPartyContribution',
    'NEURO | DRUG TEST': 'neuroDrugTest',
    'MEDICAL': 'medical',
    'SMERT TRAINING': 'smertTraining',
    'SMERT UNIFORM': 'smertUniform',
    'CMPP TRAINING': 'cmppTraining',
    'SECURITY LICENSE': 'securityLicense',
    'ABSENCES | LATE': 'lateAbsences',
    'RAIN COAT | BOOTS': 'rainCoatBoots',
    'TRAFFIC VEST': 'trafficVest',
    'LICENSE VERIFICATION': 'licenseVerification',
    'MOTORCYCLE | CAR LOAN': 'carLoan',
    'RF': 'rf',
    'MISC': 'miscellaneous'
  };
  
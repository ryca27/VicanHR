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
export const fileTypeLabel = 'Document type';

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
import { RouterLink } from '@angular/router';
import { Component, OnInit, OnChanges, signal, afterNextRender,inject, PLATFORM_ID } from '@angular/core';
import {FormControl, ReactiveFormsModule, Validators, FormGroup, FormBuilder} from '@angular/forms'
import { isPlatformBrowser } from '@angular/common';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { provideNativeDateAdapter } from '@angular/material/core';
import { FormField } from '@angular/forms/signals';
import { PayrollService } from './payroll.service';
import { Router } from '@angular/router';

// Components Import
import {TextboxComponent} from './../../Components/textbox/textbox'
import {DropdownComponent} from './../../Components/dropdown/dropdown'
import {ButtonComponent} from './../../Components/button/button'
import {TableComponent} from './../../Components/table/table'
import {DoubleDatePickerComponent} from './../../Components/double-date-picker/double-date-picker'
import {UploadModal} from './modals/upload/upload';
import {AcceptedRowsModal} from './modals/accepted-rows/accepted-rows';
import { AttendancePost, Upload } from './modals/upload/upload.models'
import { payrollDraft} from './payroll.model';
import {tableColumns} from './payroll-constants';


@Component({
  selector: 'app-payroll',
  imports: [RouterLink, TextboxComponent,
    DropdownComponent,
    TableComponent,
    DoubleDatePickerComponent,
    ButtonComponent,
    UploadModal,
    AcceptedRowsModal,
    MatFormFieldModule,
    MatInputModule,
    MatDatepickerModule,
    ReactiveFormsModule, FormField],
  providers:[provideNativeDateAdapter()],
  templateUrl: './payroll.html',
  styleUrl: './payroll.scss',
})
export class Payroll implements OnInit {
  savedCutoffs = signal<{cutoffId: number; period: string; detachment: string}[]>([]);
  readError = signal('');
  private payrollService = inject(PayrollService);
  private readonly platformId = inject(PLATFORM_ID);
  private router = inject(Router);


  constructor() {
    afterNextRender(() => this.loadCutoffs());
  }

  async loadCutoffs() {
    try {
      const response = await fetch('/api/attendance/');
      if (!response.ok) throw new Error('Sign in with an admin or finance account to view saved attendance.');
      this.savedCutoffs.set(await response.json());
    } catch (error) {
      this.readError.set(error instanceof Error ? error.message : 'Could not load attendance.');
    }
  }

  mockData: any = {}
  isUploadModalVisible: boolean = false;
  isAcceptedRowsModalVisible: boolean = false;
  isSubmitDisabled: boolean = true;
  tableRows: Array<any> = [];
  tableColumns!: Array<string>;
  tableRowsId: Array<string> = [];
  tableActions: Array<any> = [];
  dataUpload: Upload= {attendance: [], expense: [], allowance: []};
  createPayrollFormGroup = new FormGroup({
    startDate: new FormControl('', {
      validators: [Validators.required, Validators.minLength(2)]
    }),
    endDate : new FormControl('', {
      validators: [Validators.required, Validators.minLength(2)]
    }),
  })
  

  ngOnInit(){
    this.mockData = {
      tableColumns: ['Period', 'Detachment', 'Payroll Ready Employees', 'Payroll Status', 'Action'],
      tableRows:[
        {
          id: '1',
          cutoffDate:'2026 Jan 1-15',
          detachment: 'HQ',
          payrollReady: '10 out of 100',
          payrollStatus: 'Draft',
          action:'Continue'
        },
        {
          id: '2',
          cutoffDate:'2025 Dec 16-31',
          detachment: 'HQ',
          payrollReady: '100 out of 100',
          payrollStatus: 'Draft',
          action:'Continue'
        },
        {
          id: '3',
          cutoffDate:'2025 Dec 1-15',
          detachment: 'HQ',
          payrollReady: '50 out of 50',
          payrollStatus: 'Draft',
          action:'Continue'
        },
      ],
    };
    if (isPlatformBrowser(this.platformId)) {
      this.loadAttendance();
    }
    this.initializeTableColumns();
  }

  ngOnChanges(){
  }

  initializeTableRows(): void{
    this.tableRows.forEach(row => {
      this.tableRowsId.push(row.id)
      delete row.id
    })
  }

  initializeTableColumns(): void{
    this.tableColumns = tableColumns;
  }

  onSubmit(){
    console.log(this.createPayrollFormGroup.value)
    this.isUploadModalVisible = true
  }

  closeUploadModalListener(message: boolean){
    this.isUploadModalVisible = false;
    this.isAcceptedRowsModalVisible = false;
  }

  closeAcceptedRowsListener(message: boolean){
    this.isAcceptedRowsModalVisible = message
  }

  dataUploadOutputListener(message: Upload){
    this.dataUpload = message;
  }

  //Double date picker output listener
  startDateOutputListener(message:string): void{
    this.createPayrollFormGroup.controls.startDate.setValue(message)
  }
  endDateOutputListener(message:string): void{
    this.createPayrollFormGroup.controls.endDate.setValue(message)
  }
  idOutputListener(message: string): void{
    this.router.navigateByUrl(`/cutoff/${message}`)
  }

  //async functions

  
  
  loadAttendance(): void {
    this.payrollService.getAttendance().subscribe({
      next: (response: any[]) => {
        console.log('API response:', response);

        const rows: payrollDraft[] = response.map(r => ({
          id: r.draftId,
          period: r.period,
          payrollReady: '20 out of 50 employees',
          status: r.isFinalized ? 'Finalized' : 'Draft',
          action: r.isFinalized ? 'View' : 'Continue'
        }));

        // Update IDs separately
        this.tableRowsId = rows.map(row => String(row.id));
        // Remove IDs without mutating original objects
        this.tableRows = rows.map(({ id, ...row }) => row);
        debugger;
      },
      error: (error) => {
        console.error('Failed to load payroll draft:', error);
      }
    });
  }

}

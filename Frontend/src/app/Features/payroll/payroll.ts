import { RouterLink } from '@angular/router';
import { Component, computed, OnInit, signal, afterNextRender,inject, PLATFORM_ID } from '@angular/core';
import {FormControl, ReactiveFormsModule, Validators, FormGroup, FormBuilder} from '@angular/forms'
import { isPlatformBrowser } from '@angular/common';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { provideNativeDateAdapter } from '@angular/material/core';
import { PayrollService } from './payroll.service';
import type { PayrollDraftSummary } from './payroll.model';
import type { SavedPayrollCutoff } from './modals/upload/upload.models';
import { ActivatedRoute } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { groupPayrollPeriods, payrollPeriodTableRow } from './payroll-periods';
import { demoLedgerEmployee } from './payroll-cutoff/payroll-cutoff-constants';

// Components Import
import {ButtonComponent} from './../../Components/button/button'
import {TableComponent} from './../../Components/table/table'
import {DoubleDatePickerComponent} from './../../Components/double-date-picker/double-date-picker'
import {UploadModal} from './modals/upload/upload';
import { PayrollUploadTrigger } from './upload-trigger/upload-trigger';
import {AcceptedRowsModal} from './modals/accepted-rows/accepted-rows';
import { AttendancePost, Upload } from './modals/upload/upload.models'
import {tableColumns} from './payroll-constants';


@Component({
  selector: 'app-payroll',
  imports: [RouterLink,
    TableComponent,
    DoubleDatePickerComponent,
    ButtonComponent,
    UploadModal,
    PayrollUploadTrigger,
    AcceptedRowsModal,
    MatFormFieldModule,
    MatInputModule,
    MatDatepickerModule,
    ReactiveFormsModule],
  providers:[provideNativeDateAdapter()],
  templateUrl: './payroll.html',
  styleUrl: './payroll.scss',
})
export class Payroll implements OnInit {
  savedCutoffs = signal<SavedPayrollCutoff[]>([]);
  workbookStatus = signal('');
  loadingCutoffs = signal(true);
  readError = signal('');
  draftError = signal('');
  loadingDrafts = signal(true);
  private readonly route = inject(ActivatedRoute);
  private readonly query = toSignal(this.route.queryParamMap, { requireSync: true });
  readonly testing = this.route.snapshot.data['testing'] === true;
  readonly demoEmployeeId = demoLedgerEmployee.id;
  private payrollService = inject(PayrollService);
  private readonly platformId = inject(PLATFORM_ID);



  constructor() {
    afterNextRender(() => this.loadCutoffs());
  }

  async loadCutoffs() {
    this.loadingCutoffs.set(true);
    this.readError.set('');
    try {
      const response = await fetch(this.testing ? '/api/attendance/?scope=testing' : '/api/attendance/');
      if (!response.ok) throw new Error('Sign in with an admin or finance account to view saved attendance.');
      this.savedCutoffs.set(await response.json());
    } catch (error) {
      this.readError.set(error instanceof Error ? error.message : 'Could not load attendance.');
    } finally {
      this.loadingCutoffs.set(false);
    }
  }

  isUploadModalVisible: boolean = false;
  isAcceptedRowsModalVisible: boolean = false;
  isSubmitDisabled: boolean = true;
  readonly tableColumns = tableColumns;
  private readonly drafts = signal<PayrollDraftSummary[]>([]);
  readonly periods = computed(() => groupPayrollPeriods(this.savedCutoffs(), this.drafts(), this.testing));
  readonly selectedPeriod = computed(() => this.periods().find(period => period.id === this.query().get('period')));
  readonly tableRows = computed(() => this.periods().map(payrollPeriodTableRow));
  readonly tableRowsId = computed(() => this.periods().map(period => period.id));
  readonly tableLinks = computed(() => Object.fromEntries(this.periods().map(period =>
    [period.id, !this.testing && period.cutoffs.length
      ? { path: ['/cutoff/period', period.id] }
      : { path: this.testing ? '/payroll/testing' : '/payroll', queryParams: { period: period.id } }],
  )));
  dataUpload: Upload= {attendance: [], expense: [], allowance: []};
  createPayrollFormGroup = new FormGroup({
    startDate: new FormControl('', {
      validators: [Validators.required, Validators.minLength(2)]
    }),
    endDate : new FormControl('', {
      validators: [Validators.required, Validators.minLength(2)]
    }),
  })
  

  onWorkbooksSaved(message: string): void {
    this.workbookStatus.set(message);
    void this.loadCutoffs();
  }

  ngOnInit() {
    if (isPlatformBrowser(this.platformId)) this.loadDrafts();
  }

  onSubmit(): void {
    this.isUploadModalVisible = true;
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
  loadDrafts(): void {
    this.payrollService.getDraftRecords(this.testing ? 'testing' : 'live').subscribe({
      next: drafts => {
        this.drafts.set(drafts);
        this.loadingDrafts.set(false);
      },
      error: () => {
        this.draftError.set('Could not load payroll records. Sign in as Admin or Finance.');
        this.loadingDrafts.set(false);
      },
    });
  }
}

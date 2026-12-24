
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { CutoffPayrollWorkbooks, PayrollDraftSummary } from './payroll.model';

@Injectable({
  providedIn: 'root'
})
export class PayrollService {

  private http = inject(HttpClient);

  getDraftRecords(scope: 'live' | 'testing'): Observable<PayrollDraftSummary[]> {
    return this.http.get<PayrollDraftSummary[]>('/api/payroll/drafts/', {
      params: { scope },
      withCredentials: true,
    });
  }
  getCutoffWorkbooks(cutoffId: string, testing: boolean): Observable<CutoffPayrollWorkbooks> {
    return this.http.get<CutoffPayrollWorkbooks>(`/api/payroll/cutoffs/${encodeURIComponent(cutoffId)}/workbooks/`, {
      params: { scope: testing ? 'testing' : 'live' },
      withCredentials: true,
    });
  }
}


import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class PayrollService {

  private http = inject(HttpClient);

  private readonly draftUrl = '/api/payroll/drafts';

  constructor() {}

  // GET Draft RECORDS
  getDraftRecords(): Observable<any> {
    return this.http.get<any>(
      this.draftUrl,
      { withCredentials: true }
    );
  }

}

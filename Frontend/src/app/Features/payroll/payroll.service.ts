
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class PayrollService {

  private http = inject(HttpClient);

  private readonly apiUrl = '/api/payroll/drafts';

  constructor() {}

  // GET ATTENDANCE RECORDS
  getAttendance(): Observable<any> {
    return this.http.get<any>(
      this.apiUrl,
      { withCredentials: true }
    );
  }

}

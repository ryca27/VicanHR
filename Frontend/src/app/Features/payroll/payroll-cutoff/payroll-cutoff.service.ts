import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

@Injectable({
    providedIn: 'root'
  })

export class PayrollCutoffService {
    private http = inject(HttpClient);

    private readonly draftUrl = '/api/payroll/drafts';
    constructor() {}

    //Get Draft Record using ID
  getDraftRecordById(id: string): Observable<any>{
    return this.http.get<any>(
      `${this.draftUrl}/${id}`,
      { withCredentials: true }
    );
  }
    
}
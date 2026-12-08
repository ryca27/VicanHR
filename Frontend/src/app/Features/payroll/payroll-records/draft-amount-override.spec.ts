import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { DraftAmountOverride } from './draft-amount-override';

describe('DraftAmountOverride', () => {
  it('requires a reason and sends only the replacement fields to the draft API', async () => {
    const fixture = TestBed.createComponent(DraftAmountOverride);
    fixture.componentRef.setInput('draftId', 4);
    fixture.componentRef.setInput('registerRow', 8);
    fixture.componentRef.setInput('choices', [
      { group: 'deductions', key: 'SSS contribution', label: 'SSS contribution', amount: null },
    ]);
    fixture.detectChanges();

    const fetchMock = vi.fn(async (path: string) => Response.json(
      path === '/api/auth/csrf/' ? { csrfToken: 'test-token' } : { employee: { registerRow: 8, netPay: '940.00' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const component = fixture.componentInstance;
      const saved = vi.fn();
      component.saved.subscribe(saved);
      component.form.setValue({ line: 0, amount: '50.00', note: ' ' });
      await component.apply();
      expect(fetchMock).not.toHaveBeenCalled();

      component.form.controls.note.setValue('Confirmed with Payroll.');
      await component.apply();
      expect(fetchMock).toHaveBeenLastCalledWith('/api/payroll/drafts/4/amount-overrides/', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          registerRow: 8, revision: 0, group: 'deductions', key: 'SSS contribution',
          amount: '50.00', note: 'Confirmed with Payroll.',
        }),
      }));
      expect(saved).toHaveBeenCalledExactlyOnceWith({ registerRow: 8, netPay: '940.00' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

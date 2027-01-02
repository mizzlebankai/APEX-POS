export type OfflineSale = {
  saleId: string;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  lines: {
    product_id: string;
    selling_unit_id?: string;
    quantity: string;
  }[];
  payments: { method: "cash"; amount: string }[];
  createdAt: string;
  attemptCount: number;
  lastError: string | null;
};

export class SaleOutbox {
  constructor(options: {
    store: unknown;
    scope: {
      tenantId: string;
      branchId: string;
      deviceId: string;
    };
    lockManager?: LockManager;
  });
  load(): Promise<OfflineSale[]>;
  enqueue(sale: Partial<OfflineSale> & {
    saleId: string;
    tenantId: string;
    branchId: string;
    currencyCode: string;
    lines: {
      product_id: string;
      selling_unit_id?: string;
      quantity: string;
    }[];
    payments: { method: "cash"; amount: string }[];
  }): Promise<OfflineSale>;
  markError(saleId: string, errorMessage: string): Promise<OfflineSale | null>;
  remove(saleId: string): Promise<boolean>;
}

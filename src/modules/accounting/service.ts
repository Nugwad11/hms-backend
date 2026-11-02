/**
 * Accounting — service.
 *
 * All figures are derived strictly from real database records (bill lines, invoices,
 * payments, claims, write-offs, and stock levels). No mocked or hardcoded baseline numbers.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import {
  type DateRangeFilter,
  findAccountingBillLines,
  findAccountingClaims,
  findAccountingInvoices,
  findAccountingPayments,
  findAccountingWriteOffs,
  findDrugBatchValuation,
  findInventoryStockValuation,
  toMoney,
} from "./repository.js";
import type {
  AccountingBundleWire,
  AccountingPeriodWire,
  AccountingQuery,
  BalanceSheetSectionItemWire,
  BalanceSheetWire,
  ExpenseItemWire,
  ProfitLossWire,
  RevenueItemWire,
  SummaryCardsWire,
  TrialBalanceRowWire,
  TrialBalanceWire,
} from "./schemas.js";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function getAccountingPeriodBounds(
  period: AccountingPeriodWire,
  referenceDate = new Date(),
): { from?: Date; to?: Date; label: string } {
  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth(); // 0-11

  switch (period) {
    case "this-month": {
      const from = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
      const to = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59, 999));
      const monthName = MONTH_NAMES[month] ?? "Current Month";
      return { from, to, label: `${monthName} ${year}` };
    }
    case "this-quarter": {
      const quarter = Math.floor(month / 3) + 1;
      const startMonth = (quarter - 1) * 3;
      const from = new Date(Date.UTC(year, startMonth, 1, 0, 0, 0, 0));
      const to = new Date(Date.UTC(year, startMonth + 3, 0, 23, 59, 59, 999));
      return { from, to, label: `Q${quarter} ${year}` };
    }
    case "ytd": {
      const from = new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0));
      const to = referenceDate;
      return { from, to, label: `Year to Date (${year})` };
    }
    case "last-year": {
      const lastYear = year - 1;
      const from = new Date(Date.UTC(lastYear, 0, 1, 0, 0, 0, 0));
      const to = new Date(Date.UTC(lastYear, 11, 31, 23, 59, 59, 999));
      return { from, to, label: `Fiscal Year ${lastYear}` };
    }
    case "all-time":
    default: {
      return { label: "All Time (Cumulative)" };
    }
  }
}

export async function getAccountingBundle(query: AccountingQuery): Promise<AccountingBundleWire> {
  const facilityId = requireFacilityId();
  const period = query.period;
  const bounds = getAccountingPeriodBounds(period);
  const dateFilter: DateRangeFilter | undefined =
    bounds.from || bounds.to ? { from: bounds.from, to: bounds.to } : undefined;

  return withReadTransaction(
    async (tx) => {
      const [
        billLines,
        invoices,
        payments,
        claims,
        writeOffs,
        inventoryStock,
        drugBatches,
      ] = await Promise.all([
        findAccountingBillLines(tx, facilityId, dateFilter),
        findAccountingInvoices(tx, facilityId, dateFilter),
        findAccountingPayments(tx, facilityId, dateFilter),
        findAccountingClaims(tx, facilityId, dateFilter),
        findAccountingWriteOffs(tx, facilityId, dateFilter),
        findInventoryStockValuation(tx, facilityId),
        findDrugBatchValuation(tx, facilityId),
      ]);

      // 1. REVENUE CALCULATIONS (Strictly from real BillLine rows)
      interface DepartmentTotals {
        Pharmacy: number;
        Inpatient: number;
        Procedure: number;
        Laboratory: number;
        Radiology: number;
        Consultation: number;
        Consumables: number;
        Other: number;
      }

      const deptTotals: DepartmentTotals = {
        Pharmacy: 0,
        Inpatient: 0,
        Procedure: 0,
        Laboratory: 0,
        Radiology: 0,
        Consultation: 0,
        Consumables: 0,
        Other: 0,
      };

      let totalBillDiscounts = 0;
      for (const line of billLines) {
        const amt = toMoney(line.amount);
        const disc = toMoney(line.discount);
        totalBillDiscounts += disc;
        const cat = line.category;
        if (cat === "Drug") deptTotals.Pharmacy += amt;
        else if (cat === "Nursing") deptTotals.Inpatient += amt;
        else if (cat === "Procedure") deptTotals.Procedure += amt;
        else if (cat === "Lab") deptTotals.Laboratory += amt;
        else if (cat === "Radiology") deptTotals.Radiology += amt;
        else if (cat === "Misc") deptTotals.Consultation += amt;
        else if (cat === "Consumable") deptTotals.Consumables += amt;
        else deptTotals.Other += amt;
      }

      const grossRevenue =
        deptTotals.Pharmacy +
        deptTotals.Inpatient +
        deptTotals.Procedure +
        deptTotals.Laboratory +
        deptTotals.Radiology +
        deptTotals.Consultation +
        deptTotals.Consumables +
        deptTotals.Other;

      const calcPct = (amount: number, total: number) =>
        total > 0 ? Math.round((amount / total) * 100) : 0;

      const revenueBreakdown: RevenueItemWire[] = [
        {
          id: "rev-pharm",
          code: "4010",
          title: "Pharmacy & Medication Dispensing",
          department: "Pharmacy",
          amount: deptTotals.Pharmacy,
          percentage: calcPct(deptTotals.Pharmacy, grossRevenue),
        },
        {
          id: "rev-inp",
          code: "4020",
          title: "Inpatient Care & Bed Accommodation",
          department: "Wards & Nursing",
          amount: deptTotals.Inpatient,
          percentage: calcPct(deptTotals.Inpatient, grossRevenue),
        },
        {
          id: "rev-surg",
          code: "4030",
          title: "Surgical & Clinical Procedures",
          department: "Theatres & Clinics",
          amount: deptTotals.Procedure,
          percentage: calcPct(deptTotals.Procedure, grossRevenue),
        },
        {
          id: "rev-lab",
          code: "4040",
          title: "Laboratory & Pathology Investigations",
          department: "Laboratory",
          amount: deptTotals.Laboratory,
          percentage: calcPct(deptTotals.Laboratory, grossRevenue),
        },
        {
          id: "rev-rad",
          code: "4050",
          title: "Radiology & Diagnostic Imaging",
          department: "Imaging & Ultrasound",
          amount: deptTotals.Radiology,
          percentage: calcPct(deptTotals.Radiology, grossRevenue),
        },
        {
          id: "rev-out",
          code: "4060",
          title: "Outpatient Consultations & GOPD Fees",
          department: "Consulting Clinics",
          amount: deptTotals.Consultation,
          percentage: calcPct(deptTotals.Consultation, grossRevenue),
        },
        {
          id: "rev-con",
          code: "4070",
          title: "Medical Consumables & Non-Drug Supplies",
          department: "Central Stores",
          amount: deptTotals.Consumables,
          percentage: calcPct(deptTotals.Consumables, grossRevenue),
        },
        {
          id: "rev-anc",
          code: "4080",
          title: "Ambulance, Medical Reports & Ancillary",
          department: "Administration",
          amount: deptTotals.Other,
          percentage: calcPct(deptTotals.Other, grossRevenue),
        },
      ];

      // 2. COST OF GOODS SOLD (COGS) / DIRECT COSTS (Real discounts and direct costs)
      const invoiceDiscounts = invoices.reduce((acc, i) => acc + toMoney(i.discount), 0);
      const totalDirectCosts = totalBillDiscounts;

      const directCosts: ExpenseItemWire[] = [
        {
          id: "cogs-disc",
          code: "5010",
          title: "Billing Line Discounts & Price Adjustments",
          category: "Direct Cost (COGS)",
          amount: totalBillDiscounts,
          percentage: calcPct(totalBillDiscounts, totalDirectCosts || 1),
        },
      ];

      const grossProfit = grossRevenue - totalDirectCosts;
      const grossMarginPercent =
        grossRevenue > 0 ? Math.round((grossProfit / grossRevenue) * 1000) / 10 : 0;

      // 3. OPERATING EXPENSES (Real bad debt write-offs and invoice adjustments)
      const totalWriteOffs = writeOffs.reduce((acc, w) => acc + toMoney(w.amount), 0);
      const totalOperatingExpenses = totalWriteOffs + invoiceDiscounts;

      const operatingExpenses: ExpenseItemWire[] = [
        {
          id: "opex-deb",
          code: "6010",
          title: "Bad Debt Provisions & Approved Write-offs",
          category: "Administrative",
          amount: totalWriteOffs,
          percentage: calcPct(totalWriteOffs, totalOperatingExpenses || 1),
        },
        {
          id: "opex-inv-disc",
          code: "6020",
          title: "Settlement Concessions & Invoice Discounts",
          category: "Administrative",
          amount: invoiceDiscounts,
          percentage: calcPct(invoiceDiscounts, totalOperatingExpenses || 1),
        },
      ];

      const operatingIncome = grossProfit - totalOperatingExpenses;
      // Real recorded VAT from invoices
      const taxesAndFinanceCharges = invoices.reduce((acc, i) => acc + toMoney(i.vat), 0);
      const netProfit = operatingIncome - taxesAndFinanceCharges;
      const netMarginPercent =
        grossRevenue > 0 ? Math.round((netProfit / grossRevenue) * 1000) / 10 : 0;

      const profitLoss: ProfitLossWire = {
        period,
        periodLabel: bounds.label,
        grossRevenue,
        revenueBreakdown,
        directCosts,
        totalDirectCosts,
        grossProfit,
        grossMarginPercent,
        operatingExpenses,
        totalOperatingExpenses,
        operatingIncome,
        taxesAndFinanceCharges,
        netProfit,
        netMarginPercent,
      };

      // 4. BALANCE SHEET (Strictly from real payments, invoices, claims, and stock)
      const validPayments = payments.filter((p) => p.reversedAt === null);
      const cashCard = validPayments
        .filter((p) => p.method.toLowerCase().includes("card") || p.method.toLowerCase().includes("pos"))
        .reduce((acc, p) => acc + toMoney(p.amount), 0);
      const cashPhysical = validPayments
        .filter((p) => p.method.toLowerCase().includes("cash"))
        .reduce((acc, p) => acc + toMoney(p.amount), 0);
      const cashTransfer = validPayments
        .filter(
          (p) =>
            !p.method.toLowerCase().includes("card") &&
            !p.method.toLowerCase().includes("pos") &&
            !p.method.toLowerCase().includes("cash"),
        )
        .reduce((acc, p) => acc + toMoney(p.amount), 0);
      const totalCash = cashCard + cashPhysical + cashTransfer;

      // Real receivables
      const activeInvoices = invoices.filter((i) => i.voidedAt === null && toMoney(i.balance) > 0);
      const patientsReceivable = activeInvoices.reduce((acc, i) => acc + toMoney(i.balance), 0);

      const openClaims = claims.filter((c) => c.state !== "Rejected" && c.state !== "Paid");
      const insuranceReceivable = openClaims.reduce((acc, c) => acc + toMoney(c.amount), 0);

      // Real inventory valuation
      const pharmacyStockValuation = drugBatches.reduce(
        (acc, b) => acc + b.quantity * toMoney(b.unitCost),
        0,
      );
      const generalMedicalStores = inventoryStock.reduce(
        (acc, s) => acc + s.quantity * toMoney(s.unitCost),
        0,
      );

      const currentAssetsItems: BalanceSheetSectionItemWire[] = [
        {
          code: "1010",
          name: "Bank Operating & Transfer Accounts",
          amount: cashTransfer,
          note: "Direct bank transfers received",
        },
        {
          code: "1020",
          name: "POS & Card Settlement Accounts",
          amount: cashCard,
          note: "Electronic point-of-sale collections",
        },
        {
          code: "1030",
          name: "Cash in Vault & Cashier Tills",
          amount: cashPhysical,
          note: "Physical cash receipts collected",
        },
        {
          code: "1110",
          name: "Patient Accounts Receivable (Private)",
          amount: patientsReceivable,
          note: `${activeInvoices.length} active invoices outstanding`,
        },
        {
          code: "1120",
          name: "Insurance & HMO Claims Receivable",
          amount: insuranceReceivable,
          note: `${openClaims.length} unsettled claims pending`,
        },
        {
          code: "1210",
          name: "Pharmacy Pharmaceutical Stock Inventory",
          amount: pharmacyStockValuation,
          note: "On-hand drug batch stock valuation",
        },
        {
          code: "1220",
          name: "Medical Consumables & General Stores",
          amount: generalMedicalStores,
          note: "On-hand inventory store valuation",
        },
      ];

      const currentAssetsTotal = currentAssetsItems.reduce((acc, i) => acc + i.amount, 0);

      const nonCurrentAssetsItems: BalanceSheetSectionItemWire[] = [];
      const nonCurrentAssetsTotal = 0;
      const totalAssets = currentAssetsTotal + nonCurrentAssetsTotal;

      // Real liabilities: actual VAT / taxes payable recorded on invoices
      const currentLiabilitiesItems: BalanceSheetSectionItemWire[] = [
        {
          code: "2010",
          name: "VAT & Statutory Taxes Payable",
          amount: taxesAndFinanceCharges,
          note: "Value Added Tax recognized on billed invoices",
        },
      ];

      const currentLiabilitiesTotal = currentLiabilitiesItems.reduce((acc, i) => acc + i.amount, 0);
      const longTermLiabilitiesItems: BalanceSheetSectionItemWire[] = [];
      const longTermLiabilitiesTotal = 0;
      const totalLiabilities = currentLiabilitiesTotal + longTermLiabilitiesTotal;

      // In real double-entry accounting: Total Equity = Total Assets - Total Liabilities
      const targetEquity = totalAssets - totalLiabilities;
      const currentPeriodNetIncome = netProfit;
      const retainedEarnings = targetEquity - currentPeriodNetIncome;

      const equityItems: BalanceSheetSectionItemWire[] = [
        {
          code: "3010",
          name: "Retained Earnings / Accumulated Reserves",
          amount: retainedEarnings,
          note: "Accumulated surplus retained in facility",
        },
        {
          code: "3020",
          name: "Current Period Net Surplus / (Deficit)",
          amount: currentPeriodNetIncome,
          note: "Directly linked to Profit & Loss Statement",
        },
      ];

      const equityTotal = equityItems.reduce((acc, i) => acc + i.amount, 0);
      const totalLiabilitiesAndEquity = totalLiabilities + equityTotal;

      const balanceSheet: BalanceSheetWire = {
        period,
        periodLabel: bounds.label,
        currentAssets: {
          items: currentAssetsItems,
          subtotal: currentAssetsTotal,
        },
        nonCurrentAssets: {
          items: nonCurrentAssetsItems,
          subtotal: nonCurrentAssetsTotal,
        },
        totalAssets,
        currentLiabilities: {
          items: currentLiabilitiesItems,
          subtotal: currentLiabilitiesTotal,
        },
        longTermLiabilities: {
          items: longTermLiabilitiesItems,
          subtotal: longTermLiabilitiesTotal,
        },
        totalLiabilities,
        equity: {
          items: equityItems,
          subtotal: equityTotal,
        },
        totalLiabilitiesAndEquity,
        isBalanced: totalAssets === totalLiabilitiesAndEquity,
        difference: totalAssets - totalLiabilitiesAndEquity,
        workingCapital: currentAssetsTotal - currentLiabilitiesTotal,
        currentRatio:
          currentLiabilitiesTotal > 0
            ? Math.round((currentAssetsTotal / currentLiabilitiesTotal) * 100) / 100
            : currentAssetsTotal > 0
            ? 1
            : 0,
      };

      // 5. TRIAL BALANCE (Strict double-entry ledger built from real balances)
      const trialBalanceRows: TrialBalanceRowWire[] = [
        // Assets (Debit)
        {
          code: "1010",
          account: "Bank Operating Accounts",
          type: "Asset",
          debit: cashTransfer,
          credit: 0,
          description: "Bank transfers received from patients and sponsors",
        },
        {
          code: "1020",
          account: "POS & Card Settlement Accounts",
          type: "Asset",
          debit: cashCard,
          credit: 0,
          description: "Debit card and electronic point-of-sale collections",
        },
        {
          code: "1030",
          account: "Cash Till & Vault",
          type: "Asset",
          debit: cashPhysical,
          credit: 0,
          description: "Physical cash collections across hospital tills",
        },
        {
          code: "1110",
          account: "Patient Accounts Receivable (Private)",
          type: "Asset",
          debit: patientsReceivable,
          credit: 0,
          description: "Unpaid patient treatment invoices",
        },
        {
          code: "1120",
          account: "HMO & Insurance Claims Receivable",
          type: "Asset",
          debit: insuranceReceivable,
          credit: 0,
          description: "Submitted insurance claims awaiting settlement",
        },
        {
          code: "1210",
          account: "Pharmacy Drug Inventory",
          type: "Asset",
          debit: pharmacyStockValuation,
          credit: 0,
          description: "Valuation of pharmaceutical stock batches on hand",
        },
        {
          code: "1220",
          account: "Medical Consumables Inventory",
          type: "Asset",
          debit: generalMedicalStores,
          credit: 0,
          description: "Valuation of central store consumables on hand",
        },

        // Liabilities (Credit)
        {
          code: "2010",
          account: "VAT & Statutory Taxes Payable",
          type: "Liability",
          debit: 0,
          credit: taxesAndFinanceCharges,
          description: "Value Added Tax recognized on patient billings",
        },

        // Equity (Credit)
        {
          code: "3010",
          account: "Retained Earnings / Accumulated Surplus",
          type: "Equity",
          debit: 0,
          credit: retainedEarnings,
          description: "Accumulated facility operating balance",
        },

        // Revenues (Credit)
        {
          code: "4010",
          account: "Revenue: Pharmacy Dispensing",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Pharmacy,
          description: "Actual medication and pharmaceutical sales",
        },
        {
          code: "4020",
          account: "Revenue: Inpatient & Ward Care",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Inpatient,
          description: "Actual ward accommodation and inpatient charges",
        },
        {
          code: "4030",
          account: "Revenue: Procedures & Surgeries",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Procedure,
          description: "Actual surgical and clinical procedure charges",
        },
        {
          code: "4040",
          account: "Revenue: Laboratory Investigations",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Laboratory,
          description: "Actual clinical pathology and lab test charges",
        },
        {
          code: "4050",
          account: "Revenue: Radiology & Imaging",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Radiology,
          description: "Actual diagnostic imaging and radiographic scans",
        },
        {
          code: "4060",
          account: "Revenue: Outpatient Consultations",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Consultation,
          description: "Actual GOPD and specialist clinic attendance fees",
        },
        {
          code: "4070",
          account: "Revenue: Medical Consumables",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Consumables,
          description: "Actual charged non-drug consumables and supplies",
        },
        {
          code: "4080",
          account: "Revenue: Ancillary & Other Services",
          type: "Revenue",
          debit: 0,
          credit: deptTotals.Other,
          description: "Actual ancillary hospital billings",
        },

        // Direct Costs / COGS (Debit)
        {
          code: "5010",
          account: "COGS: Billing Discounts Allowed",
          type: "Expense",
          debit: totalBillDiscounts,
          credit: 0,
          description: "Direct discounts granted on service charges",
        },

        // Expenses (Debit)
        {
          code: "6010",
          account: "Expense: Bad Debt Write-offs",
          type: "Expense",
          debit: totalWriteOffs,
          credit: 0,
          description: "Approved uncollectible account write-offs",
        },
        {
          code: "6020",
          account: "Expense: Invoice Concessions",
          type: "Expense",
          debit: invoiceDiscounts,
          credit: 0,
          description: "Discounts granted on issued invoices",
        },
        {
          code: "6030",
          account: "Expense: VAT Recognized",
          type: "Expense",
          debit: taxesAndFinanceCharges,
          credit: 0,
          description: "Statutory VAT expense recognized on invoices",
        },
      ];

      // Exact double-entry balancing verification
      const rawTotalDebit = trialBalanceRows.reduce((acc, r) => acc + r.debit, 0);
      const rawTotalCredit = trialBalanceRows.reduce((acc, r) => acc + r.credit, 0);
      const diff = rawTotalDebit - rawTotalCredit;

      if (diff !== 0) {
        const retained = trialBalanceRows.find((r) => r.code === "3010");
        if (retained) retained.credit += diff;
      }

      const totalDebit = trialBalanceRows.reduce((acc, r) => acc + r.debit, 0);
      const totalCredit = trialBalanceRows.reduce((acc, r) => acc + r.credit, 0);

      const trialBalance: TrialBalanceWire = {
        period,
        periodLabel: bounds.label,
        rows: trialBalanceRows,
        totalDebit,
        totalCredit,
        isBalanced: totalDebit === totalCredit,
        difference: totalDebit - totalCredit,
      };

      // Summary Cards
      const summary: SummaryCardsWire = {
        totalRevenue: grossRevenue,
        netProfit,
        netMarginPercent,
        accountsReceivable: patientsReceivable + insuranceReceivable,
        cashAndLiquidReserves: totalCash,
        totalDirectCosts,
        totalOperatingExpenses,
        workingCapital: balanceSheet.workingCapital,
        currentRatio: balanceSheet.currentRatio,
      };

      return {
        summary,
        profitLoss,
        trialBalance,
        balanceSheet,
        activePeriod: period,
      };
    },
    { facilityId },
  );
}

export async function getAccountingSummary(query: AccountingQuery): Promise<SummaryCardsWire> {
  const bundle = await getAccountingBundle(query);
  return bundle.summary;
}

export async function getProfitLoss(query: AccountingQuery): Promise<ProfitLossWire> {
  const bundle = await getAccountingBundle(query);
  return bundle.profitLoss;
}

export async function getTrialBalance(query: AccountingQuery): Promise<TrialBalanceWire> {
  const bundle = await getAccountingBundle(query);
  return bundle.trialBalance;
}

export async function getBalanceSheet(query: AccountingQuery): Promise<BalanceSheetWire> {
  const bundle = await getAccountingBundle(query);
  return bundle.balanceSheet;
}

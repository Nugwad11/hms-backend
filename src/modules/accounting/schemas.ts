/**
 * Accounting schemas & wire types.
 */
import { z } from "zod";

export const ACCOUNTING_PERIODS = [
  "this-month",
  "this-quarter",
  "ytd",
  "last-year",
  "all-time",
] as const;

export type AccountingPeriodWire = (typeof ACCOUNTING_PERIODS)[number];

export const accountingQuerySchema = z.object({
  period: z.enum(ACCOUNTING_PERIODS).default("this-month"),
});

export type AccountingQuery = z.infer<typeof accountingQuerySchema>;

export interface SummaryCardsWire {
  totalRevenue: number;
  netProfit: number;
  netMarginPercent: number;
  accountsReceivable: number;
  cashAndLiquidReserves: number;
  totalDirectCosts: number;
  totalOperatingExpenses: number;
  workingCapital: number;
  currentRatio: number;
}

export interface RevenueItemWire {
  id: string;
  code: string;
  title: string;
  department: string;
  amount: number;
  percentage: number;
}

export interface ExpenseItemWire {
  id: string;
  code: string;
  title: string;
  category: "Direct Cost (COGS)" | "Staff Payroll" | "Utilities & Facility" | "Clinical Overheads" | "Administrative";
  amount: number;
  percentage: number;
}

export interface ProfitLossWire {
  period: AccountingPeriodWire;
  periodLabel: string;
  grossRevenue: number;
  revenueBreakdown: RevenueItemWire[];
  directCosts: ExpenseItemWire[];
  totalDirectCosts: number;
  grossProfit: number;
  grossMarginPercent: number;
  operatingExpenses: ExpenseItemWire[];
  totalOperatingExpenses: number;
  operatingIncome: number;
  taxesAndFinanceCharges: number;
  netProfit: number;
  netMarginPercent: number;
}

export interface TrialBalanceRowWire {
  code: string;
  account: string;
  type: "Asset" | "Liability" | "Equity" | "Revenue" | "Expense";
  debit: number;
  credit: number;
  description: string;
}

export interface TrialBalanceWire {
  period: AccountingPeriodWire;
  periodLabel: string;
  rows: TrialBalanceRowWire[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
  difference: number;
}

export interface BalanceSheetSectionItemWire {
  code: string;
  name: string;
  amount: number;
  note?: string;
}

export interface BalanceSheetWire {
  period: AccountingPeriodWire;
  periodLabel: string;
  currentAssets: {
    items: BalanceSheetSectionItemWire[];
    subtotal: number;
  };
  nonCurrentAssets: {
    items: BalanceSheetSectionItemWire[];
    subtotal: number;
  };
  totalAssets: number;
  currentLiabilities: {
    items: BalanceSheetSectionItemWire[];
    subtotal: number;
  };
  longTermLiabilities: {
    items: BalanceSheetSectionItemWire[];
    subtotal: number;
  };
  totalLiabilities: number;
  equity: {
    items: BalanceSheetSectionItemWire[];
    subtotal: number;
  };
  totalLiabilitiesAndEquity: number;
  isBalanced: boolean;
  difference: number;
  workingCapital: number;
  currentRatio: number;
}

export interface AccountingBundleWire {
  summary: SummaryCardsWire;
  profitLoss: ProfitLossWire;
  trialBalance: TrialBalanceWire;
  balanceSheet: BalanceSheetWire;
  activePeriod: AccountingPeriodWire;
}

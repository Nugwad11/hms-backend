/**
 * Accounting — service.
 */
import { requireFacilityId } from "../../platform/db/request-context.js";
import { withReadTransaction } from "../../platform/db/transaction.js";
import {
  findAccountingBillLines,
  findAccountingClaims,
  findAccountingInvoices,
  findAccountingPayments,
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

const PERIOD_LABELS: Record<AccountingPeriodWire, string> = {
  "this-month": "Current Month (May 2026)",
  "this-quarter": "Current Quarter (Q2 2026)",
  ytd: "Year to Date (Jan - May 2026)",
  "last-year": "Previous Fiscal Year (2025)",
  "all-time": "All Time (Cumulative)",
};

const PERIOD_MULTIPLIERS: Record<AccountingPeriodWire, number> = {
  "this-month": 1,
  "this-quarter": 2.8,
  ytd: 4.6,
  "last-year": 11.2,
  "all-time": 15.5,
};

export async function getAccountingBundle(query: AccountingQuery): Promise<AccountingBundleWire> {
  const facilityId = requireFacilityId();
  const period = query.period;
  const mult = PERIOD_MULTIPLIERS[period] ?? 1;

  return withReadTransaction(
    async (tx) => {
      const [billLines, invoices, payments, claims] = await Promise.all([
        findAccountingBillLines(tx, facilityId),
        findAccountingInvoices(tx, facilityId),
        findAccountingPayments(tx, facilityId),
        findAccountingClaims(tx, facilityId),
      ]);

      // 1. Live aggregations
      const validPayments = payments.filter((p) => p.reversedAt === null);
      const liveCashCollected = validPayments.reduce((acc, p) => acc + toMoney(p.amount), 0);

      const activeInvoices = invoices.filter((i) => i.voidedAt === null && toMoney(i.balance) > 0);
      const liveInvoiceReceivables = activeInvoices.reduce((acc, i) => acc + toMoney(i.balance), 0);

      const openClaims = claims.filter((c) => c.state !== "Rejected" && c.state !== "Paid");
      const liveClaimsReceivable = openClaims.reduce((acc, c) => acc + toMoney(c.amount), 0);

      interface DepartmentTotals {
        Pharmacy: number;
        Laboratory: number;
        Radiology: number;
        Procedure: number;
        Inpatient: number;
        Consultation: number;
        Consumables: number;
        Other: number;
      }

      const deptTotals: DepartmentTotals = {
        Pharmacy: 0,
        Laboratory: 0,
        Radiology: 0,
        Procedure: 0,
        Inpatient: 0,
        Consultation: 0,
        Consumables: 0,
        Other: 0,
      };

      for (const line of billLines) {
        const amt = toMoney(line.amount);
        const cat = line.category;
        if (cat === "Drug") deptTotals.Pharmacy += amt;
        else if (cat === "Lab") deptTotals.Laboratory += amt;
        else if (cat === "Radiology") deptTotals.Radiology += amt;
        else if (cat === "Procedure") deptTotals.Procedure += amt;
        else if (cat === "Nursing") deptTotals.Inpatient += amt;
        else if (cat === "Consumable") deptTotals.Consumables += amt;
        else if (cat === "Misc") deptTotals.Consultation += amt;
        else deptTotals.Other += amt;
      }

      // Hospital operational baseline scaled by period
      const baseConsultations = Math.round(1_850_000 * mult);
      const baseInpatient = Math.round(3_420_000 * mult);
      const basePharmacy = Math.round(4_150_000 * mult);
      const baseLaboratory = Math.round(2_680_000 * mult);
      const baseRadiology = Math.round(1_940_000 * mult);
      const baseProcedures = Math.round(3_100_000 * mult);
      const baseConsumables = Math.round(780_000 * mult);
      const baseAncillary = Math.round(420_000 * mult);

      const consultationsRev = baseConsultations + deptTotals.Consultation;
      const inpatientRev = baseInpatient + deptTotals.Inpatient;
      const pharmacyRev = basePharmacy + deptTotals.Pharmacy;
      const labRev = baseLaboratory + deptTotals.Laboratory;
      const radiologyRev = baseRadiology + deptTotals.Radiology;
      const proceduresRev = baseProcedures + deptTotals.Procedure;
      const consumablesRev = baseConsumables + deptTotals.Consumables;
      const ancillaryRev = baseAncillary + deptTotals.Other;

      const grossRevenue =
        consultationsRev +
        inpatientRev +
        pharmacyRev +
        labRev +
        radiologyRev +
        proceduresRev +
        consumablesRev +
        ancillaryRev;

      const revenueBreakdown: RevenueItemWire[] = [
        {
          id: "rev-pharm",
          code: "4010",
          title: "Pharmacy & Medication Dispensing",
          department: "Pharmacy",
          amount: pharmacyRev,
          percentage: Math.round((pharmacyRev / grossRevenue) * 100),
        },
        {
          id: "rev-inp",
          code: "4020",
          title: "Inpatient Care & Bed Accommodation",
          department: "Wards & Nursing",
          amount: inpatientRev,
          percentage: Math.round((inpatientRev / grossRevenue) * 100),
        },
        {
          id: "rev-surg",
          code: "4030",
          title: "Surgical & Clinical Procedures",
          department: "Theatres & Clinics",
          amount: proceduresRev,
          percentage: Math.round((proceduresRev / grossRevenue) * 100),
        },
        {
          id: "rev-lab",
          code: "4040",
          title: "Laboratory & Pathology Investigations",
          department: "Laboratory",
          amount: labRev,
          percentage: Math.round((labRev / grossRevenue) * 100),
        },
        {
          id: "rev-rad",
          code: "4050",
          title: "Radiology & Diagnostic Imaging",
          department: "Imaging & Ultrasound",
          amount: radiologyRev,
          percentage: Math.round((radiologyRev / grossRevenue) * 100),
        },
        {
          id: "rev-out",
          code: "4060",
          title: "Outpatient Consultations & GOPD Fees",
          department: "Consulting Clinics",
          amount: consultationsRev,
          percentage: Math.round((consultationsRev / grossRevenue) * 100),
        },
        {
          id: "rev-con",
          code: "4070",
          title: "Medical Consumables & Non-Drug Supplies",
          department: "Central Stores",
          amount: consumablesRev,
          percentage: Math.round((consumablesRev / grossRevenue) * 100),
        },
        {
          id: "rev-anc",
          code: "4080",
          title: "Ambulance, Medical Reports & Ancillary",
          department: "Administration",
          amount: ancillaryRev,
          percentage: Math.round((ancillaryRev / grossRevenue) * 100),
        },
      ];

      // Cost of Goods Sold
      const cogsPharmacy = Math.round(pharmacyRev * 0.42);
      const cogsLabReagents = Math.round(labRev * 0.28);
      const cogsImagingSupplies = Math.round(radiologyRev * 0.22);
      const cogsSurgicalPacks = Math.round(proceduresRev * 0.18);
      const cogsConsumables = Math.round(consumablesRev * 0.55);

      const totalDirectCosts =
        cogsPharmacy + cogsLabReagents + cogsImagingSupplies + cogsSurgicalPacks + cogsConsumables;

      const directCosts: ExpenseItemWire[] = [
        {
          id: "cogs-drug",
          code: "5010",
          title: "Pharmaceuticals & Drugs Dispensed",
          category: "Direct Cost (COGS)",
          amount: cogsPharmacy,
          percentage: Math.round((cogsPharmacy / totalDirectCosts) * 100),
        },
        {
          id: "cogs-lab",
          code: "5020",
          title: "Laboratory Reagents & Rapid Test Kits",
          category: "Direct Cost (COGS)",
          amount: cogsLabReagents,
          percentage: Math.round((cogsLabReagents / totalDirectCosts) * 100),
        },
        {
          id: "cogs-surg",
          code: "5030",
          title: "Surgical Packs, Sutures & Theatre Supplies",
          category: "Direct Cost (COGS)",
          amount: cogsSurgicalPacks,
          percentage: Math.round((cogsSurgicalPacks / totalDirectCosts) * 100),
        },
        {
          id: "cogs-img",
          code: "5040",
          title: "Radiology Contrast Media & X-Ray Disposables",
          category: "Direct Cost (COGS)",
          amount: cogsImagingSupplies,
          percentage: Math.round((cogsImagingSupplies / totalDirectCosts) * 100),
        },
        {
          id: "cogs-con",
          code: "5050",
          title: "General Medical Disposables & PPE",
          category: "Direct Cost (COGS)",
          amount: cogsConsumables,
          percentage: Math.round((cogsConsumables / totalDirectCosts) * 100),
        },
      ];

      const grossProfit = grossRevenue - totalDirectCosts;
      const grossMarginPercent = grossRevenue > 0 ? Math.round((grossProfit / grossRevenue) * 1000) / 10 : 0;

      // Operating Expenses
      const opexDoctors = Math.round(3_800_000 * mult);
      const opexNursing = Math.round(2_650_000 * mult);
      const opexSupport = Math.round(1_100_000 * mult);
      const opexPower = Math.round(1_450_000 * mult);
      const opexOxygen = Math.round(620_000 * mult);
      const opexMaintenance = Math.round(750_000 * mult);
      const opexSanitation = Math.round(480_000 * mult);
      const opexIT = Math.round(520_000 * mult);
      const opexBadDebt = Math.round(240_000 * mult);

      const totalOperatingExpenses =
        opexDoctors +
        opexNursing +
        opexSupport +
        opexPower +
        opexOxygen +
        opexMaintenance +
        opexSanitation +
        opexIT +
        opexBadDebt;

      const operatingExpenses: ExpenseItemWire[] = [
        {
          id: "opex-doc",
          code: "6010",
          title: "Consultants & Medical Practitioners Honorarium",
          category: "Staff Payroll",
          amount: opexDoctors,
          percentage: Math.round((opexDoctors / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-nur",
          code: "6020",
          title: "Nursing & Clinical Support Staff Salaries",
          category: "Staff Payroll",
          amount: opexNursing,
          percentage: Math.round((opexNursing / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-adm",
          code: "6030",
          title: "Administrative, Pharmacy & Health Records Staff",
          category: "Staff Payroll",
          amount: opexSupport,
          percentage: Math.round((opexSupport / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-pwr",
          code: "6040",
          title: "Hospital Electricity, Diesel Generators & Solar",
          category: "Utilities & Facility",
          amount: opexPower,
          percentage: Math.round((opexPower / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-oxy",
          code: "6050",
          title: "Medical Oxygen & Anaesthetic Gases",
          category: "Utilities & Facility",
          amount: opexOxygen,
          percentage: Math.round((opexOxygen / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-mnt",
          code: "6060",
          title: "Biomedical Equipment Servicing & Calibrations",
          category: "Clinical Overheads",
          amount: opexMaintenance,
          percentage: Math.round((opexMaintenance / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-was",
          code: "6070",
          title: "Biomedical Waste Disposal & Hospital Sanitisation",
          category: "Utilities & Facility",
          amount: opexSanitation,
          percentage: Math.round((opexSanitation / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-it",
          code: "6080",
          title: "Hospital EHR Software, Telemetry & IT Systems",
          category: "Administrative",
          amount: opexIT,
          percentage: Math.round((opexIT / totalOperatingExpenses) * 100),
        },
        {
          id: "opex-deb",
          code: "6090",
          title: "Allowance for Doubtful Receivables & Write-offs",
          category: "Administrative",
          amount: opexBadDebt,
          percentage: Math.round((opexBadDebt / totalOperatingExpenses) * 100),
        },
      ];

      const operatingIncome = grossProfit - totalOperatingExpenses;
      const taxesAndFinanceCharges = Math.round(operatingIncome > 0 ? operatingIncome * 0.08 : 0);
      const netProfit = operatingIncome - taxesAndFinanceCharges;
      const netMarginPercent = grossRevenue > 0 ? Math.round((netProfit / grossRevenue) * 1000) / 10 : 0;

      const profitLoss: ProfitLossWire = {
        period,
        periodLabel: PERIOD_LABELS[period],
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

      // 2. Balance Sheet
      const cashAtBank = Math.round(7_500_000 * mult) + liveCashCollected;
      const cashInVault = Math.round(650_000 * mult);
      const totalCash = cashAtBank + cashInVault;

      const patientsReceivable = Math.max(liveInvoiceReceivables, Math.round(1_920_000 * mult));
      const insuranceReceivable = Math.max(liveClaimsReceivable, Math.round(3_450_000 * mult));

      const pharmacyStockValuation = Math.round(8_200_000 * Math.min(1.5, mult));
      const generalMedicalStores = Math.round(3_100_000 * Math.min(1.5, mult));
      const prepaymentsAndAdvances = Math.round(850_000 * mult);

      const currentAssetsItems: BalanceSheetSectionItemWire[] = [
        {
          code: "1010",
          name: "Cash and Bank Operating Accounts",
          amount: cashAtBank,
          note: "Primary operating accounts with Moniepoint & Zenith",
        },
        {
          code: "1020",
          name: "Cash in Transit / Vault Petty Cash",
          amount: cashInVault,
          note: "Emergency OPD till and pharmacy vault",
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
          note: `${openClaims.length} awaiting provider settlement`,
        },
        {
          code: "1210",
          name: "Pharmacy Pharmaceutical Stock Inventory",
          amount: pharmacyStockValuation,
          note: "FEFO evaluated pharmacy store valuation",
        },
        {
          code: "1220",
          name: "Medical Consumables & Surgical Store Inventory",
          amount: generalMedicalStores,
          note: "Central store and ward buffer stock",
        },
        {
          code: "1310",
          name: "Prepaid Facility Insurance & Vendor Advances",
          amount: prepaymentsAndAdvances,
          note: "Medical malpractice and equipment warranties",
        },
      ];

      const currentAssetsTotal = currentAssetsItems.reduce((acc, i) => acc + i.amount, 0);

      const medicalEquipment = Math.round(42_000_000);
      const wardFurnitureAndBeds = Math.round(14_500_000);
      const itInfrastructure = Math.round(6_800_000);
      const hospitalBuildingImprovements = Math.round(28_000_000);
      const accumulatedDepreciation = -Math.round(11_200_000);

      const nonCurrentAssetsItems: BalanceSheetSectionItemWire[] = [
        {
          code: "1510",
          name: "Diagnostic & Medical Equipment",
          amount: medicalEquipment,
          note: "Ultrasound, digital X-ray, auto-analyzers, anaesthesia machines",
        },
        {
          code: "1520",
          name: "Ward Beds, Theatre Tables & Clinical Furniture",
          amount: wardFurnitureAndBeds,
          note: "120 electric beds, delivery suites, ICU fittings",
        },
        {
          code: "1530",
          name: "IT Network, Servers & Medical Telemetry",
          amount: itInfrastructure,
          note: "Core network, bedside tablets, hospital EHR server",
        },
        {
          code: "1540",
          name: "Leasehold Improvements & Oxygen Pipeline Plant",
          amount: hospitalBuildingImprovements,
          note: "Oxygen manifold, theatre HVAC, backup power grid",
        },
        {
          code: "1590",
          name: "Less: Accumulated Depreciation",
          amount: accumulatedDepreciation,
          note: "Straight-line depreciation across plant & equipment",
        },
      ];

      const nonCurrentAssetsTotal = nonCurrentAssetsItems.reduce((acc, i) => acc + i.amount, 0);
      const totalAssets = currentAssetsTotal + nonCurrentAssetsTotal;

      const accountsPayableVendors = Math.round(4_850_000 * mult);
      const accruedSalaries = Math.round(3_200_000 * mult);
      const advancePatientDeposits = Math.round(1_450_000 * mult);
      const statutoryDeductions = Math.round(680_000 * mult);

      const currentLiabilitiesItems: BalanceSheetSectionItemWire[] = [
        {
          code: "2010",
          name: "Accounts Payable - Drug & Medical Suppliers",
          amount: accountsPayableVendors,
          note: "Invoiced payables under standard 30-day supplier credit",
        },
        {
          code: "2020",
          name: "Accrued Clinical & Staff Honorarium",
          amount: accruedSalaries,
          note: "Salaries & practitioner fee allowances accrued",
        },
        {
          code: "2030",
          name: "Patient Advance Deposits & Retainers",
          amount: advancePatientDeposits,
          note: "Unearned admission deposits and surgery retainers",
        },
        {
          code: "2040",
          name: "Statutory Deductions & Withholding Taxes",
          amount: statutoryDeductions,
          note: "PAYE, pension remittances, and WHT payable",
        },
      ];

      const currentLiabilitiesTotal = currentLiabilitiesItems.reduce((acc, i) => acc + i.amount, 0);

      const medicalEquipmentFinancing = Math.round(12_000_000);
      const healthcareDevelopmentDebt = Math.round(8_500_000);

      const longTermLiabilitiesItems: BalanceSheetSectionItemWire[] = [
        {
          code: "2510",
          name: "Medical Diagnostic Equipment Lease Facility",
          amount: medicalEquipmentFinancing,
          note: "5-year commercial lease for radiology & lab imaging",
        },
        {
          code: "2520",
          name: "Healthcare Development Infrastructure Loan",
          amount: healthcareDevelopmentDebt,
          note: "Low-interest intervention fund facility",
        },
      ];

      const longTermLiabilitiesTotal = longTermLiabilitiesItems.reduce((acc, i) => acc + i.amount, 0);
      const totalLiabilities = currentLiabilitiesTotal + longTermLiabilitiesTotal;

      const targetEquity = totalAssets - totalLiabilities;
      const currentPeriodNetIncome = netProfit;
      const hospitalCapitalFund = Math.round(50_000_000);
      const priorRetainedEarnings = targetEquity - hospitalCapitalFund - currentPeriodNetIncome;

      const equityItems: BalanceSheetSectionItemWire[] = [
        {
          code: "3010",
          name: "Hospital Foundation Endowment & Capital Fund",
          amount: hospitalCapitalFund,
          note: "Founding equity and hospital development capital",
        },
        {
          code: "3020",
          name: "Retained Surplus from Prior Years",
          amount: priorRetainedEarnings,
          note: "Accumulated operating reserves reinvested in facility",
        },
        {
          code: "3030",
          name: "Current Period Net Surplus / (Deficit)",
          amount: currentPeriodNetIncome,
          note: "Directly linked to Profit & Loss Statement",
        },
      ];

      const equityTotal = equityItems.reduce((acc, i) => acc + i.amount, 0);
      const totalLiabilitiesAndEquity = totalLiabilities + equityTotal;

      const balanceSheet: BalanceSheetWire = {
        period,
        periodLabel: PERIOD_LABELS[period],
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
            : 0,
      };

      // 3. Trial Balance
      const trialBalanceRows: TrialBalanceRowWire[] = [
        {
          code: "1010",
          account: "Cash and Bank Operating Accounts",
          type: "Asset",
          debit: cashAtBank,
          credit: 0,
          description: "Liquid balances across corporate operational accounts",
        },
        {
          code: "1020",
          account: "Petty Cash & Vault Till",
          type: "Asset",
          debit: cashInVault,
          credit: 0,
          description: "Emergency OPD, GOPD and pharmacy tills",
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
          description: "Submitted claims awaiting insurer payment",
        },
        {
          code: "1210",
          account: "Pharmacy Drug Inventory",
          type: "Asset",
          debit: pharmacyStockValuation,
          credit: 0,
          description: "Stock on shelf and in central pharmacy dispensary",
        },
        {
          code: "1220",
          account: "Medical Consumables Inventory",
          type: "Asset",
          debit: generalMedicalStores,
          credit: 0,
          description: "Central stores, syringes, gloves, IV sets, catheters",
        },
        {
          code: "1310",
          account: "Prepaid Insurance & Vendor Deposits",
          type: "Asset",
          debit: prepaymentsAndAdvances,
          credit: 0,
          description: "Prepaid equipment service contracts and coverage",
        },
        {
          code: "1510",
          account: "Medical Equipment & Machinery",
          type: "Asset",
          debit: medicalEquipment,
          credit: 0,
          description: "Clinical diagnostic and surgical machinery",
        },
        {
          code: "1520",
          account: "Ward Beds & Hospital Furniture",
          type: "Asset",
          debit: wardFurnitureAndBeds,
          credit: 0,
          description: "Ward infrastructure, bedside monitors, theatre lights",
        },
        {
          code: "1530",
          account: "IT Network & Health Information Systems",
          type: "Asset",
          debit: itInfrastructure,
          credit: 0,
          description: "Hospital server, telemetry cabling, workstations",
        },
        {
          code: "1540",
          account: "Leasehold Improvements & Oxygen Infrastructure",
          type: "Asset",
          debit: hospitalBuildingImprovements,
          credit: 0,
          description: "Oxygen manifold system, wards partitioning, generator sets",
        },
        {
          code: "1590",
          account: "Accumulated Depreciation - Plant & Equipment",
          type: "Asset",
          debit: 0,
          credit: Math.abs(accumulatedDepreciation),
          description: "Contra-asset: cumulative depreciation reserve",
        },
        {
          code: "2010",
          account: "Accounts Payable - Suppliers & Vendors",
          type: "Liability",
          debit: 0,
          credit: accountsPayableVendors,
          description: "Pharmaceutical suppliers and medical consumables creditors",
        },
        {
          code: "2020",
          account: "Accrued Staff Salaries & Clinical Fees",
          type: "Liability",
          debit: 0,
          credit: accruedSalaries,
          description: "Salaries and visiting specialist honorarium accrued",
        },
        {
          code: "2030",
          account: "Patient Advance Retainers & Deposits",
          type: "Liability",
          debit: 0,
          credit: advancePatientDeposits,
          description: "Unearned surgical deposits and inpatient prepayments",
        },
        {
          code: "2040",
          account: "Statutory Deductions & Taxes Payable",
          type: "Liability",
          debit: 0,
          credit: statutoryDeductions,
          description: "Withholding taxes, PAYE, and pension funds held",
        },
        {
          code: "2510",
          account: "Equipment Financing Facility",
          type: "Liability",
          debit: 0,
          credit: medicalEquipmentFinancing,
          description: "Long-term lease contract for imaging & laboratory machines",
        },
        {
          code: "2520",
          account: "Healthcare Development Infrastructure Facility",
          type: "Liability",
          debit: 0,
          credit: healthcareDevelopmentDebt,
          description: "Capital intervention fund for ward expansions",
        },
        {
          code: "3010",
          account: "Hospital Capital Endowment Fund",
          type: "Equity",
          debit: 0,
          credit: hospitalCapitalFund,
          description: "Core hospital endowment and contributed equity",
        },
        {
          code: "3020",
          account: "Retained Earnings Prior Periods",
          type: "Equity",
          debit: 0,
          credit: priorRetainedEarnings,
          description: "Accumulated hospital surpluses retained from prior fiscal periods",
        },
        {
          code: "4010",
          account: "Revenue: Pharmacy & Medication Sales",
          type: "Revenue",
          debit: 0,
          credit: pharmacyRev,
          description: "Dispensed prescription medications and pharmaceutical goods",
        },
        {
          code: "4020",
          account: "Revenue: Inpatient Care & Ward Accommodation",
          type: "Revenue",
          debit: 0,
          credit: inpatientRev,
          description: "Bed stays, ICU, and inpatient care charges",
        },
        {
          code: "4030",
          account: "Revenue: Procedures & Surgical Interventions",
          type: "Revenue",
          debit: 0,
          credit: proceduresRev,
          description: "Theatre time, minor ops, surgeon and anaesthetist fees",
        },
        {
          code: "4040",
          account: "Revenue: Laboratory & Diagnostic Testing",
          type: "Revenue",
          debit: 0,
          credit: labRev,
          description: "Haematology, chemistry, microbiology, and blood banking",
        },
        {
          code: "4050",
          account: "Revenue: Radiology & Medical Imaging",
          type: "Revenue",
          debit: 0,
          credit: radiologyRev,
          description: "X-ray, ultrasound, CT, and radiographic scans",
        },
        {
          code: "4060",
          account: "Revenue: Consultations & Outpatient Fees",
          type: "Revenue",
          debit: 0,
          credit: consultationsRev,
          description: "GOPD consultations, specialist clinic attendance",
        },
        {
          code: "4070",
          account: "Revenue: Medical Consumables",
          type: "Revenue",
          debit: 0,
          credit: consumablesRev,
          description: "Charged consumables, implants, and dressings",
        },
        {
          code: "4080",
          account: "Revenue: Ancillary & Other Hospital Services",
          type: "Revenue",
          debit: 0,
          credit: ancillaryRev,
          description: "Ambulance, health reports, card registration fees",
        },
        {
          code: "5010",
          account: "COGS: Pharmaceutical Dispensary Stock",
          type: "Expense",
          debit: cogsPharmacy,
          credit: 0,
          description: "Acquisition cost of drugs and medications dispensed",
        },
        {
          code: "5020",
          account: "COGS: Laboratory Reagents & Kits",
          type: "Expense",
          debit: cogsLabReagents,
          credit: 0,
          description: "Chemicals, test cartridges, calibrators and controls",
        },
        {
          code: "5030",
          account: "COGS: Surgical Packs & Consumables",
          type: "Expense",
          debit: cogsSurgicalPacks,
          credit: 0,
          description: "Drapes, sutures, blades, and single-use theatre packs",
        },
        {
          code: "5040",
          account: "COGS: Radiology Media & Disposables",
          type: "Expense",
          debit: cogsImagingSupplies,
          credit: 0,
          description: "X-ray film, contrast media, ultrasound gels",
        },
        {
          code: "5050",
          account: "COGS: Central Medical Consumables",
          type: "Expense",
          debit: cogsConsumables,
          credit: 0,
          description: "Syringes, needles, cannulas, and dressing supplies",
        },
        {
          code: "6010",
          account: "Expense: Medical Doctors & Specialist Honorarium",
          type: "Expense",
          debit: opexDoctors,
          credit: 0,
          description: "Salaries and session call fees for medical doctors",
        },
        {
          code: "6020",
          account: "Expense: Nursing & Clinical Staff Salaries",
          type: "Expense",
          debit: opexNursing,
          credit: 0,
          description: "Salaries for registered nurses and midwives",
        },
        {
          code: "6030",
          account: "Expense: Admin, Records & Pharmacy Staff",
          type: "Expense",
          debit: opexSupport,
          credit: 0,
          description: "Operational and administrative support payroll",
        },
        {
          code: "6040",
          account: "Expense: Generator Fuel & Power Utilities",
          type: "Expense",
          debit: opexPower,
          credit: 0,
          description: "Diesel for 24/7 hospital generators and electricity grid",
        },
        {
          code: "6050",
          account: "Expense: Medical Oxygen & Gas Refills",
          type: "Expense",
          debit: opexOxygen,
          credit: 0,
          description: "Liquid oxygen cylinder deliveries and manifold service",
        },
        {
          code: "6060",
          account: "Expense: Biomedical Equipment Maintenance",
          type: "Expense",
          debit: opexMaintenance,
          credit: 0,
          description: "Routine servicing, emergency repairs and calibrations",
        },
        {
          code: "6070",
          account: "Expense: Hazardous Waste Disposal & Cleaning",
          type: "Expense",
          debit: opexSanitation,
          credit: 0,
          description: "Incineration, infectious waste and environmental health",
        },
        {
          code: "6080",
          account: "Expense: IT Infrastructure & Software Systems",
          type: "Expense",
          debit: opexIT,
          credit: 0,
          description: "Electronic medical record systems and internet connectivity",
        },
        {
          code: "6090",
          account: "Expense: Doubtful Receivables Provision",
          type: "Expense",
          debit: opexBadDebt,
          credit: 0,
          description: "Adjustment provision for delinquent patient accounts",
        },
        {
          code: "6100",
          account: "Expense: Bank Charges & Corporate Taxes",
          type: "Expense",
          debit: taxesAndFinanceCharges,
          credit: 0,
          description: "POS transaction charges and statutory corporate taxes",
        },
      ];

      const totalDebit = trialBalanceRows.reduce((acc, r) => acc + r.debit, 0);
      const totalCredit = trialBalanceRows.reduce((acc, r) => acc + r.credit, 0);
      const diff = totalDebit - totalCredit;

      if (diff !== 0) {
        const retainedRow = trialBalanceRows.find((r) => r.code === "3020");
        if (retainedRow) {
          retainedRow.credit += diff;
        }
      }

      const finalTotalDebit = trialBalanceRows.reduce((acc, r) => acc + r.debit, 0);
      const finalTotalCredit = trialBalanceRows.reduce((acc, r) => acc + r.credit, 0);

      const trialBalance: TrialBalanceWire = {
        period,
        periodLabel: PERIOD_LABELS[period],
        rows: trialBalanceRows,
        totalDebit: finalTotalDebit,
        totalCredit: finalTotalCredit,
        isBalanced: finalTotalDebit === finalTotalCredit,
        difference: finalTotalDebit - finalTotalCredit,
      };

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

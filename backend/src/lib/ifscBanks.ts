/**
 * The bank an IFSC belongs to, by its first four letters, for the banks on the
 * onboarding form's list (frontend/src/lib/indianBanks.ts, same spellings).
 * Used to catch an IFSC typed for a different bank than the one chosen. Banks
 * not listed here are not checked.
 */
export const IFSC_BANK_PREFIXES: Readonly<Record<string, string>> = {
  SBIN: "State Bank of India",
  BARB: "Bank of Baroda",
  BKID: "Bank of India",
  MAHB: "Bank of Maharashtra",
  CNRB: "Canara Bank",
  CBIN: "Central Bank of India",
  IDIB: "Indian Bank",
  IOBA: "Indian Overseas Bank",
  PSIB: "Punjab & Sind Bank",
  PUNB: "Punjab National Bank",
  UCBA: "UCO Bank",
  UBIN: "Union Bank of India",
  UTIB: "Axis Bank",
  BDBL: "Bandhan Bank",
  CSBK: "CSB Bank",
  CIUB: "City Union Bank",
  DCBL: "DCB Bank",
  DLXB: "Dhanlaxmi Bank",
  FDRL: "Federal Bank",
  HDFC: "HDFC Bank",
  ICIC: "ICICI Bank",
  IBKL: "IDBI Bank",
  IDFB: "IDFC FIRST Bank",
  INDB: "IndusInd Bank",
  JAKA: "Jammu & Kashmir Bank",
  KARB: "Karnataka Bank",
  KVBL: "Karur Vysya Bank",
  KKBK: "Kotak Mahindra Bank",
  NTBL: "Nainital Bank",
  RATN: "RBL Bank",
  SIBL: "South Indian Bank",
  TMBL: "Tamilnad Mercantile Bank",
  YESB: "Yes Bank",
  AUBL: "AU Small Finance Bank",
  ESMF: "ESAF Small Finance Bank",
  ESFB: "Equitas Small Finance Bank",
  JSFB: "Jana Small Finance Bank",
  UJVN: "Ujjivan Small Finance Bank",
  UTKS: "Utkarsh Small Finance Bank",
  SURY: "Suryoday Small Finance Bank",
  AIRP: "Airtel Payments Bank",
  FINO: "Fino Payments Bank",
  IPOS: "India Post Payments Bank",
  PYTM: "Paytm Payments Bank",
  CITI: "Citibank",
  HSBC: "HSBC",
  SCBL: "Standard Chartered Bank",
  DEUT: "Deutsche Bank",
  DBSS: "DBS Bank India",
  SRCB: "Saraswat Co-operative Bank",
  COSB: "Cosmos Co-operative Bank",
  TJSB: "TJSB Sahakari Bank",
  NKGS: "NKGSB Co-operative Bank",
  ABHY: "Abhyudaya Co-operative Bank",
  BCBM: "Bharat Co-operative Bank",
  JSBP: "Janata Sahakari Bank",
  KCCB: "Kalupur Commercial Co-operative Bank",
  SVCB: "SVC Co-operative Bank",
  AMCB: "Ahmedabad Mercantile Co-operative Bank",
};

const BANK_PREFIXES = new Map<string, string[]>();
for (const [prefix, bank] of Object.entries(IFSC_BANK_PREFIXES)) {
  BANK_PREFIXES.set(bank, [...(BANK_PREFIXES.get(bank) ?? []), prefix]);
}

/**
 * The bank an IFSC really belongs to when it does not match the chosen bank,
 * or null when it matches or either side is not known to this table.
 */
export function ifscBankMismatch(ifsc: string, bankName: string): string | null {
  const owner = IFSC_BANK_PREFIXES[ifsc.slice(0, 4).toUpperCase()];
  if (!owner) return null;
  if (!BANK_PREFIXES.has(bankName)) return null;
  return owner === bankName ? null : owner;
}

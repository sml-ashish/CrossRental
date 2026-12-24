/**
 * Per-km mobilisation rates by crane category and capacity band (BPD 5.5, P2
 * section 2).
 *
 * The rate/pre-km model is the brief's: estimated mobilisation cost is road
 * distance multiplied by the rate for the crane's category and size. The real
 * values are the owner's to supply (open item 4); until Admin Configuration (P5)
 * exists they are seeded into `mobilisation_rates` from the table below. Every
 * figure here is fabricated demo data.
 *
 * Bands are half-open: `[min, max]`, with a null max meaning "no upper bound".
 */

export interface MobilisationRateSeed {
  craneTypeCode: string;
  capacityMinT: number;
  capacityMaxT: number | null;
  ratePerKm: number;
}

/** ₹ per km, before the category multiplier. Fabricated values. */
const BANDS: Array<{ min: number; max: number | null; multiplier: number }> = [
  { min: 0, max: 50, multiplier: 0.5 },
  { min: 50, max: 150, multiplier: 0.8 },
  { min: 150, max: 400, multiplier: 1.2 },
  { min: 400, max: 1000, multiplier: 2 },
  { min: 1000, max: null, multiplier: 3.5 },
];

/** ₹ per km, before the category multiplier. Fabricated placeholder values — review in Settings. */
const BASE_BY_TYPE: Record<string, number> = {
  FORKLIFT: 250,
  JCB: 300,
  TMC: 320,
  TELEHANDLER: 350,
  HYDRA: 400,
  FARANA: 450,
  PALFINGER: 500,
  CC: 600,
};

export const MOBILISATION_RATES: MobilisationRateSeed[] = Object.entries(
  BASE_BY_TYPE,
).flatMap(([craneTypeCode, base]) =>
  BANDS.map((band) => ({
    craneTypeCode,
    capacityMinT: band.min,
    capacityMaxT: band.max,
    ratePerKm: Math.round(base * band.multiplier),
  })),
);

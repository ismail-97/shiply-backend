export interface BaggageTypeView {
  id: string;
  name: string;
  defaultMaxWeightKg: number | null;
  defaultEmptyWeightKg: number | null;
  archivedAt: Date | null;
}

export interface FlightView {
  id: string;
  airline: { id: string; name: string; iataCode: string | null };
  flightNumber: string;
  originCountry: string;
  originCity: string;
  originAirport: string | null;
  destinationCountry: string;
  destinationCity: string;
  destinationAirport: string | null;
  /** Airport wall-clock times, `YYYY-MM-DDTHH:mm`. */
  departsAt: string;
  arrivesAt: string;
  notes: string | null;
  /** Totals over the legs of tickets that are not archived. */
  travelers: number;
  piecesTotal: number;
  piecesMine: number;
  capacityKg: number;
  /** Weight of the live shipments riding this flight. */
  loadKg: number;
  archivedAt: Date | null;
}

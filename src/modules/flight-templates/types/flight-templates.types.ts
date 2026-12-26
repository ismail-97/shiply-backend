export interface FlightTemplateView {
  id: string;
  airline: { id: string; name: string; iataCode: string | null };
  flightNumber: string;
  originCountry: string;
  originCity: string;
  originAirport: string | null;
  destinationCountry: string;
  destinationCity: string;
  destinationAirport: string | null;
  /** Times of day at the airport, `HH:mm`. */
  departsTime: string;
  arrivesTime: string;
  /** Days after departure that it lands. */
  arrivalDayOffset: number;
  archivedAt: Date | null;
}

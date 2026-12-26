import {
  BelongsTo,
  Column,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import type { Relation } from './relation.js';
import { Airline } from './airline.model.js';

/** RLS: tenant-scoped. Fills in a new flight's form; flights never point back at it. */
@Table({ tableName: 'flight_templates', underscored: true })
export class FlightTemplate extends Model {
  @PrimaryKey
  @Column({ type: DataType.UUID, defaultValue: DataType.UUIDV4 })
  id: string;

  @Column({ field: 'tenant_id', type: DataType.UUID })
  tenantId: string;

  @ForeignKey(() => Airline)
  @Column({ field: 'airline_id', type: DataType.UUID })
  airlineId: string;

  @BelongsTo(() => Airline)
  airline: Relation<Airline>;

  @Column({ field: 'flight_number', type: DataType.TEXT })
  flightNumber: string;

  @Column({ field: 'origin_country', type: DataType.CHAR(2) })
  originCountry: string;

  @Column({ field: 'origin_city', type: DataType.TEXT })
  originCity: string;

  @Column({ field: 'origin_airport', type: DataType.CHAR(3) })
  originAirport: string | null;

  @Column({ field: 'destination_country', type: DataType.CHAR(2) })
  destinationCountry: string;

  @Column({ field: 'destination_city', type: DataType.TEXT })
  destinationCity: string;

  @Column({ field: 'destination_airport', type: DataType.CHAR(3) })
  destinationAirport: string | null;

  /** Time of day, `HH:mm`, at the airport. */
  @Column({ field: 'departs_time', type: DataType.TEXT })
  departsTime: string;

  @Column({ field: 'arrives_time', type: DataType.TEXT })
  arrivesTime: string;

  @Column({ field: 'arrival_day_offset', type: DataType.SMALLINT })
  arrivalDayOffset: number;

  @Column({ field: 'archived_at', type: DataType.DATE })
  archivedAt: Date | null;
}

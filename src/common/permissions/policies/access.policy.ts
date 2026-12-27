import { Policy } from '@nestjs/authorization';
import type { Principal } from '../../../modules/auth/auth.types.js';
import type { Ability } from '../types/ability.types.js';
import { roleAllows } from '../utils/role-allows.js';

const can = (user: Principal | null, ability: Ability) => !!user && roleAllows(user.role, ability);

/** Role-based route checks: `@Can(AccessPolicy, 'manageTeam')`. Routes that declare nothing are denied. */
@Policy()
export class AccessPolicy {
  viewMoney(user: Principal | null) {
    return can(user, 'viewMoney');
  }
  viewShipmentPrice(user: Principal | null) {
    return can(user, 'viewShipmentPrice');
  }
  importData(user: Principal | null) {
    return can(user, 'importData');
  }
  manageTeam(user: Principal | null) {
    return can(user, 'manageTeam');
  }
  manageSettings(user: Principal | null) {
    return can(user, 'manageSettings');
  }
  manageMasterData(user: Principal | null) {
    return can(user, 'manageMasterData');
  }
  readMasterData(user: Principal | null) {
    return can(user, 'readMasterData');
  }
  operate(user: Principal | null) {
    return can(user, 'operate');
  }
  viewAllShipments(user: Principal | null) {
    return can(user, 'viewAllShipments');
  }
  usePortal(user: Principal | null) {
    return can(user, 'usePortal');
  }
}

import type { AppRouter } from '../../core/http/routerFactory';
import type { ADb } from '../../core/database/adb';
import type { SequenceRepository } from '../../core/database/coreRepositories';
import type { AsyncTxManager } from '../../core/database/adb';
import { DevicesController } from './devices.controller';
import type { CustomerPort, InventoryPort, TreasuryPort } from './devices.ports';
import {
  QuickRequestRepository, RepairItemRepository, RepairPaymentRepository, RepairRepository, RepairStatusHistoryRepository,
} from './devices.repository';
import { createDevicesRouter } from './devices.routes';
import { DevicesService } from './devices.service';
import { DuplicateRepository } from './duplicate.repository';
import type { DeviceCodePrefix } from '../../../../shared/deviceCode';

export interface DevicesModuleDeps {
  db: ADb; tx: AsyncTxManager; sequences: SequenceRepository;
  /** Prefix stamped on NEW device codes: MB on Android, PC on Windows (existing DV- rows are never touched). */
  codePrefix: DeviceCodePrefix;
  inventory: InventoryPort; treasury: TreasuryPort; customers: CustomerPort;
}
export interface DevicesModule { service: DevicesService; router: AppRouter }

/** Module entry point: the only thing the composition root needs to know about devices. */
export function createDevicesModule(deps: DevicesModuleDeps): DevicesModule {
  const service = new DevicesService({
    tx: deps.tx,
    duplicates: new DuplicateRepository(deps.db),
    codePrefix: deps.codePrefix,
    repairs: new RepairRepository(deps.db, deps.sequences, deps.codePrefix),
    repairItems: new RepairItemRepository(deps.db),
    payments: new RepairPaymentRepository(deps.db),
    history: new RepairStatusHistoryRepository(deps.db),
    quickRequests: new QuickRequestRepository(deps.db),
    inventory: deps.inventory, treasury: deps.treasury, customers: deps.customers,
  });
  return { service, router: createDevicesRouter(new DevicesController(service)) };
}

import { Module } from '@nestjs/common';
import { AccountCleanupService } from './services/account-cleanup.service.js';

@Module({ providers: [AccountCleanupService] })
export class MaintenanceModule {}

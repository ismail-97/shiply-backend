import { Module } from '@nestjs/common';
import { WhatsappImportController } from './controllers/whatsapp-import.controller.js';
import { WhatsappImportService } from './services/whatsapp-import.service.js';

@Module({
  controllers: [WhatsappImportController],
  providers: [WhatsappImportService],
})
export class ImportsModule {}

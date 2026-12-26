import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiError } from '../../../common/api-error.js';
import { AccessPolicy } from '../../../common/permissions/policies/access.policy.js';
import { WhatsappImportService } from '../services/whatsapp-import.service.js';

const MAX_ZIP = 40 * 1024 * 1024;

interface Upload {
  buffer: Buffer;
  originalname: string;
}

@Controller('imports')
export class WhatsappImportController {
  constructor(private readonly service: WhatsappImportService) {}

  // An import creates money records, so it needs the right to see them.
  @Can(AccessPolicy, 'importData')
  @Post('whatsapp')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_ZIP, files: 1, fields: 0 } }))
  read(@UploadedFile() file: Upload | undefined) {
    if (!file) throw new ApiError(HttpStatus.BAD_REQUEST, 'IMPORT_INVALID');
    // Multer reads the name as Latin-1; browsers send UTF-8.
    const name = Buffer.from(file.originalname, 'latin1').toString('utf8');
    return this.service.read(file.buffer, name);
  }
}

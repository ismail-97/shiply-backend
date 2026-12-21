import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';

export type Locale = 'en' | 'ar' | 'tr';

interface Recipient {
  to: string;
  fullName: string;
  locale: Locale;
}

/**
 * Transactional email through Loops.so (https://loops.so/docs/transactional).
 * The email content/design lives in Loops; we only send the template id and data variables.
 * Delivery problems are logged, never thrown: auth flows must not fail (or leak timing) because of email.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  sendVerifyEmail(r: Recipient & { verifyUrl: string }): Promise<void> {
    return this.send('LOOPS_TEMPLATE_VERIFY_EMAIL', r, { verifyUrl: r.verifyUrl });
  }

  sendResetPassword(r: Recipient & { resetUrl: string }): Promise<void> {
    return this.send('LOOPS_TEMPLATE_RESET_PASSWORD', r, { resetUrl: r.resetUrl });
  }

  sendPasswordChanged(r: Recipient): Promise<void> {
    return this.send('LOOPS_TEMPLATE_PASSWORD_CHANGED', r, {});
  }

  /** The invitee has no name yet, so this goes to a bare address. */
  sendInvitation(r: {
    to: string;
    inviterName: string;
    companyName: string;
    role: string;
    acceptUrl: string;
    locale: Locale;
  }): Promise<void> {
    return this.send(
      'LOOPS_TEMPLATE_INVITATION',
      { to: r.to, fullName: '', locale: r.locale },
      {
        inviterName: r.inviterName,
        companyName: r.companyName,
        role: r.role,
        acceptUrl: r.acceptUrl,
      },
    );
  }

  private async send(
    templateKey:
      | 'LOOPS_TEMPLATE_VERIFY_EMAIL'
      | 'LOOPS_TEMPLATE_RESET_PASSWORD'
      | 'LOOPS_TEMPLATE_PASSWORD_CHANGED'
      | 'LOOPS_TEMPLATE_INVITATION',
    r: Recipient,
    vars: Record<string, string>,
  ): Promise<void> {
    const apiKey = this.config.get('LOOPS_API_KEY', { infer: true });
    const transactionalId = this.config.get(templateKey, { infer: true });

    if (!apiKey || !transactionalId) {
      // Dev fallback only. Production config validation guarantees both are set there.
      this.logger.warn(`[dev mail] ${templateKey} -> ${r.to} ${JSON.stringify(vars)}`);
      return;
    }

    try {
      const res = await fetch('https://app.loops.so/api/v1/transactional', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: r.to,
          transactionalId,
          dataVariables: { fullName: r.fullName, locale: r.locale, ...vars },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) this.logger.error(`Loops responded ${res.status} for ${templateKey}`);
    } catch (err) {
      this.logger.error(`Loops request failed for ${templateKey}`, err as Error);
    }
  }
}

import nodemailer, { type SendMailOptions, type SentMessageInfo, type Transporter } from 'nodemailer';
import { escapeHtml } from '../../../shared/security.ts';
import { env, resolveEmailEnvironment } from '../config/env.ts';
import { StoreSettingsModel } from '../modules/cms/cms.model.ts';
import { NotificationRecordModel, type INotificationRecord } from '../modules/users/user.model.ts';

export type SmtpFailureCategory =
  | 'accepted'
  | 'verified'
  | 'unconfigured'
  | 'disabled'
  | 'auth_error'
  | 'connection_error'
  | 'rejected'
  | 'unknown';

export type SmtpRuntimeConfig = ReturnType<typeof resolveEmailEnvironment>;

export interface EmailSendResult {
  delivered: boolean;
  status: INotificationRecord['status'];
  category: SmtpFailureCategory;
  messageId?: string;
  accepted?: string[];
  rejected?: string[];
  errorMessage?: string;
}

export interface SmtpVerificationResult {
  ok: boolean;
  configured: boolean;
  category: SmtpFailureCategory;
  host?: string;
  port?: number;
  secure?: boolean;
  missingFields?: string[];
  message: string;
}

function getEffectiveEmailConfig(override?: SmtpRuntimeConfig): SmtpRuntimeConfig {
  if (override) return override;
  const hasExplicitSmtpOverrides =
    Boolean(process.env.SMTP_HOST?.trim()) ||
    Boolean(process.env.SMTP_USER?.trim()) ||
    Boolean(process.env.SMTP_PASS?.trim()) ||
    Boolean(process.env.SMTP_FROM_EMAIL?.trim()) ||
    Boolean(process.env.EMAIL_PROVIDER?.trim());
  if (hasExplicitSmtpOverrides) {
    return resolveEmailEnvironment(process.env);
  }
  return env.email;
}

export function createSmtpTransporter(cfg: SmtpRuntimeConfig = getEffectiveEmailConfig()): Transporter {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: cfg.user,
      pass: cfg.pass,
    },
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
    connectionTimeout: cfg.connectionTimeoutMs,
    greetingTimeout: cfg.greetingTimeoutMs,
    socketTimeout: cfg.socketTimeoutMs,
  });
}

export function htmlToPlainText(html: string): string {
  if (!html) return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<a\b[^>]*href=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, href, label) => {
      const cleanLabel = String(label).replace(/<[^>]+>/g, '').trim();
      const cleanHref = String(href).trim();
      if (!cleanHref) return cleanLabel;
      return cleanLabel && cleanLabel !== cleanHref ? `${cleanLabel} (${cleanHref})` : cleanHref;
    })
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|hr)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function wrapTransactionalEmailHtml(params: {
  subject: string;
  bodyHtml: string;
  storeName?: string;
  supportEmail?: string;
}): string {
  const trimmed = params.bodyHtml.trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }

  const brandName = escapeHtml(params.storeName?.trim() || 'NOVARA COMMERCE');
  const supportEmail = params.supportEmail?.trim();
  const safeSubject = escapeHtml(params.subject);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeSubject}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0;">
            <tr>
              <td style="background-color:#0b1a2b;padding:20px 24px;color:#ffffff;">
                <span style="font-size:18px;font-weight:800;letter-spacing:0.04em;">${brandName}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:24px;font-size:15px;line-height:1.6;color:#1e293b;">
                ${trimmed}
              </td>
            </tr>
            <tr>
              <td style="background-color:#f8fafc;padding:16px 24px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.5;color:#64748b;">
                <div>${brandName} — Transactional Notification</div>
                ${
                  supportEmail
                    ? `<div>Need help? Contact <a href="mailto:${escapeHtml(supportEmail)}" style="color:#15803d;text-decoration:underline;">${escapeHtml(supportEmail)}</a></div>`
                    : ''
                }
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function classifySmtpError(err: unknown): {
  category: Exclude<SmtpFailureCategory, 'accepted' | 'verified' | 'unconfigured' | 'disabled'>;
  message: string;
  retryable: boolean;
} {
  const errObj = err as {
    code?: string;
    responseCode?: number;
    command?: string;
    message?: string;
  };
  const code = String(errObj?.code || '').toUpperCase();
  const responseCode = Number(errObj?.responseCode || 0);
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown SMTP error');
  const lower = rawMessage.toLowerCase();

  if (
    code === 'EAUTH' ||
    responseCode === 535 ||
    responseCode === 534 ||
    responseCode === 530 ||
    /authentication failed|invalid login|username and password not accepted|auth/i.test(lower)
  ) {
    return {
      category: 'auth_error',
      message: `SMTP authentication failed: ${rawMessage}`,
      retryable: false,
    };
  }

  if (
    code === 'EENVELOPE' ||
    code === 'EMESSAGE' ||
    responseCode === 550 ||
    responseCode === 551 ||
    responseCode === 552 ||
    responseCode === 553 ||
    responseCode === 554
  ) {
    return {
      category: 'rejected',
      message: `SMTP server rejected message or recipient: ${rawMessage}`,
      retryable: false,
    };
  }

  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EHOSTUNREACH' ||
    code === 'ECONNRESET' ||
    code === 'ESOCKET' ||
    code.startsWith('ERR_TLS') ||
    code.includes('CERT') ||
    /timeout|econnrefused|enotfound|greeting never received|certificate|self[- ]signed/i.test(lower)
  ) {
    return {
      category: 'connection_error',
      message: `SMTP connection failed: ${rawMessage}`,
      retryable: !code.startsWith('ERR_TLS') && !code.includes('CERT'),
    };
  }

  return {
    category: 'unknown',
    message: rawMessage,
    retryable: true,
  };
}

function formatFromAddress(params: { fromEmail: string; fromName?: string }): string {
  const email = params.fromEmail.replace(/[\r\n<>]/g, '').trim();
  const name = params.fromName?.replace(/[\r\n"]/g, '').trim();
  if (!name) return email;
  return `"${name}" <${email}>`;
}

async function safeRecordNotification(doc: {
  userId?: string;
  email: string;
  type: INotificationRecord['type'];
  subject: string;
  status: INotificationRecord['status'];
  providerMessageId?: string;
  errorMessage?: string;
  attempts: number;
}): Promise<void> {
  try {
    await NotificationRecordModel.create(doc);
  } catch {
    // Non-fatal: notification logging must never break order, payment, or refund workflows.
  }
}

export async function verifySmtpConnection(options?: {
  config?: SmtpRuntimeConfig;
  transporter?: Pick<Transporter, 'verify'>;
}): Promise<SmtpVerificationResult> {
  const cfg = getEffectiveEmailConfig(options?.config);
  if (!cfg.isConfigured) {
    return {
      ok: false,
      configured: false,
      category: 'unconfigured',
      missingFields: cfg.missingFields,
      message: `SMTP is not configured. Missing: ${cfg.missingFields.join(', ')}.`,
    };
  }

  const transporter = options?.transporter || createSmtpTransporter(cfg);
  try {
    await transporter.verify();
    return {
      ok: true,
      configured: true,
      category: 'verified',
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      message: `SMTP server verified (${cfg.host}:${cfg.port}, ${cfg.secure ? 'TLS' : 'STARTTLS/plain'}).`,
    };
  } catch (err) {
    const classified = classifySmtpError(err);
    return {
      ok: false,
      configured: true,
      category: classified.category,
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      message: classified.message,
    };
  }
}

export async function sendTransactionalEmail(params: {
  userId?: string;
  email: string;
  type: INotificationRecord['type'];
  subject: string;
  html: string;
  text?: string;
  configOverride?: SmtpRuntimeConfig;
  transporterOverride?: Pick<Transporter, 'sendMail'>;
}): Promise<EmailSendResult> {
  let settings: {
    storeName?: string;
    supportEmail?: string;
    emailSettings?: {
      senderName?: string;
      senderEmail?: string;
      replyToEmail?: string;
      orderConfirmationEnabled?: boolean;
      shipmentUpdateEnabled?: boolean;
      lowStockAlertEnabled?: boolean;
    };
    notificationSettings?: {
      customerOrderUpdates?: boolean;
      adminLowStock?: boolean;
    };
  } | null;

  try {
    settings = await StoreSettingsModel.findOne({ key: 'primary' })
      .select('storeName supportEmail emailSettings notificationSettings')
      .lean();
  } catch {
    settings = null;
  }

  const emailCfg = settings?.emailSettings;
  const notifCfg = settings?.notificationSettings;
  const disabledBySettings =
    (params.type === 'order_confirmation' &&
      (emailCfg?.orderConfirmationEnabled === false || notifCfg?.customerOrderUpdates === false)) ||
    (params.type === 'shipment_update' &&
      (emailCfg?.shipmentUpdateEnabled === false || notifCfg?.customerOrderUpdates === false));

  if (disabledBySettings) {
    const reason = 'Disabled in Store Notification / Email Settings.';
    await safeRecordNotification({
      userId: params.userId || undefined,
      email: params.email,
      type: params.type,
      subject: params.subject,
      status: 'skipped_unconfigured',
      errorMessage: reason,
      attempts: 0,
    });
    return { delivered: false, status: 'skipped_unconfigured', category: 'disabled', errorMessage: reason };
  }

  const cfg = getEffectiveEmailConfig(params.configOverride);
  if (!cfg.isConfigured) {
    const reason = `SMTP email service is not configured. Missing: ${cfg.missingFields.join(', ')}.`;
    await safeRecordNotification({
      userId: params.userId || undefined,
      email: params.email,
      type: params.type,
      subject: params.subject,
      status: 'skipped_unconfigured',
      errorMessage: reason,
      attempts: 0,
    });
    return {
      delivered: false,
      status: 'skipped_unconfigured',
      category: 'unconfigured',
      errorMessage: reason,
    };
  }

  const senderEmail = cfg.fromEmail || emailCfg?.senderEmail?.trim() || cfg.user;
  const senderName = emailCfg?.senderName?.trim() || cfg.fromName || settings?.storeName || 'NOVARA COMMERCE';
  const replyToCandidate = emailCfg?.replyToEmail?.trim() || settings?.supportEmail?.trim();
  const replyTo = replyToCandidate && replyToCandidate.includes('@') ? replyToCandidate : undefined;

  const fullHtml = wrapTransactionalEmailHtml({
    subject: params.subject,
    bodyHtml: params.html,
    storeName: settings?.storeName || senderName,
    supportEmail: settings?.supportEmail || replyTo || senderEmail,
  });
  const plainText = params.text?.trim() || htmlToPlainText(fullHtml);

  const mailOptions: SendMailOptions = {
    from: formatFromAddress({ fromEmail: senderEmail, fromName: senderName }),
    to: params.email.trim(),
    replyTo,
    subject: params.subject,
    html: fullHtml,
    text: plainText,
  };

  const transporter = params.transporterOverride || createSmtpTransporter(cfg);

  let lastError: string | undefined;
  let lastCategory: SmtpFailureCategory = 'unknown';
  let attemptsMade = 0;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attemptsMade = attempt;
    try {
      const info: SentMessageInfo = await transporter.sendMail(mailOptions);
      const accepted = Array.isArray(info?.accepted) ? info.accepted.map(String) : [];
      const rejected = Array.isArray(info?.rejected) ? info.rejected.map(String) : [];

      if (rejected.length > 0 && accepted.length === 0) {
        lastCategory = 'rejected';
        lastError = `SMTP server rejected recipient(s): ${rejected.join(', ')}`;
        break;
      }

      if (accepted.length === 0 && !info?.messageId) {
        lastCategory = 'rejected';
        lastError = 'SMTP server did not accept the message for delivery.';
        break;
      }

      await safeRecordNotification({
        userId: params.userId || undefined,
        email: params.email,
        type: params.type,
        subject: params.subject,
        status: 'sent',
        providerMessageId: info.messageId,
        attempts: attempt,
      });

      return {
        delivered: true,
        status: 'sent',
        category: 'accepted',
        messageId: info.messageId,
        accepted,
        rejected,
      };
    } catch (err) {
      const classified = classifySmtpError(err);
      lastCategory = classified.category;
      lastError = classified.message;
      if (!classified.retryable) {
        break;
      }
    }
  }

  await safeRecordNotification({
    userId: params.userId || undefined,
    email: params.email,
    type: params.type,
    subject: params.subject,
    status: 'failed',
    errorMessage: lastError || 'SMTP send failed',
    attempts: attemptsMade,
  });

  return {
    delivered: false,
    status: 'failed',
    category: lastCategory,
    errorMessage: lastError || 'SMTP send failed',
  };
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { validateImageUploadMeta } from '../shared/wishlistHelpers.ts';
import { resolveEmailEnvironment } from './src/config/env.ts';
import { StoreSettingsModel } from './src/modules/cms/cms.model.ts';
import { NotificationRecordModel } from './src/modules/users/user.model.ts';
import {
  classifySmtpError,
  htmlToPlainText,
  sendTransactionalEmail,
  verifySmtpConnection,
  wrapTransactionalEmailHtml,
} from './src/services/email.service.ts';

const createdNotifications: Array<Record<string, unknown>> = [];
let mockStoreSettings: Record<string, unknown> | null = null;

const origStoreFindOne = StoreSettingsModel.findOne;
const origNotifCreate = NotificationRecordModel.create;

StoreSettingsModel.findOne = (() => ({
  select: () => ({
    lean: async () => mockStoreSettings,
  }),
})) as unknown as typeof StoreSettingsModel.findOne;

NotificationRecordModel.create = (async (doc: Record<string, unknown>) => {
  createdNotifications.push(doc);
  return doc;
}) as unknown as typeof NotificationRecordModel.create;

beforeEach(() => {
  createdNotifications.length = 0;
  mockStoreSettings = {
    storeName: 'NOVARA COMMERCE',
    supportEmail: 'support@novara.test',
    emailSettings: {
      senderName: 'NOVARA Test',
      senderEmail: 'no-reply@novara.test',
      replyToEmail: 'support@novara.test',
      orderConfirmationEnabled: true,
      shipmentUpdateEnabled: true,
      lowStockAlertEnabled: true,
    },
    notificationSettings: {
      customerOrderUpdates: true,
    },
  };
});

after(() => {
  StoreSettingsModel.findOne = origStoreFindOne;
  NotificationRecordModel.create = origNotifCreate;
});

function startMockSmtpServer(options: {
  mode: 'accept' | 'auth_fail' | 'reject_recipient';
}): Promise<{
  port: number;
  receivedData: string[];
  close: () => Promise<void>;
}> {
  const receivedData: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let readingData = false;
    let currentData = '';

    const writeLine = (line: string) => {
      if (!socket.destroyed) socket.write(`${line}\r\n`);
    };

    writeLine('220 localhost ESMTP TestServer');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (buffer.includes('\r\n')) {
        const idx = buffer.indexOf('\r\n');
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);

        if (readingData) {
          if (line === '.') {
            readingData = false;
            receivedData.push(currentData);
            currentData = '';
            writeLine('250 2.0.0 OK accepted for delivery');
          } else {
            currentData += `${line}\r\n`;
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          writeLine('250-localhost');
          writeLine('250-AUTH PLAIN LOGIN');
          writeLine('250 OK');
        } else if (upper.startsWith('AUTH PLAIN')) {
          if (options.mode === 'auth_fail') {
            writeLine('535 5.7.8 Authentication credentials invalid');
          } else {
            writeLine('235 2.7.0 Authentication successful');
          }
        } else if (upper.startsWith('AUTH LOGIN')) {
          writeLine('334 VXNlcm5hbWU6');
        } else if (upper.startsWith('MAIL FROM:')) {
          writeLine('250 2.1.0 Originator OK');
        } else if (upper.startsWith('RCPT TO:')) {
          if (options.mode === 'reject_recipient') {
            writeLine('550 5.1.1 Recipient address rejected: User unknown');
          } else {
            writeLine('250 2.1.5 Recipient OK');
          }
        } else if (upper === 'DATA') {
          readingData = true;
          writeLine('354 End data with <CR><LF>.<CR><LF>');
        } else if (upper === 'QUIT') {
          writeLine('221 2.0.0 Bye');
          socket.end();
        } else if (upper === 'NOOP' || upper === 'RSET') {
          writeLine('250 OK');
        } else {
          // Handle base64 step inside AUTH LOGIN
          if (options.mode === 'auth_fail') {
            writeLine('535 5.7.8 Authentication credentials invalid');
          } else {
            writeLine('235 2.7.0 Authentication successful');
          }
        }
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo;
      resolve({
        port: address.port,
        receivedData,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

test('resolveEmailEnvironment parses SMTP STARTTLS/TLS defaults and missing credentials safely', () => {
  const unconfigured = resolveEmailEnvironment({});
  assert.equal(unconfigured.provider, 'smtp');
  assert.equal(unconfigured.port, 587);
  assert.equal(unconfigured.secure, false);
  assert.equal(unconfigured.isConfigured, false);
  assert.ok(unconfigured.missingFields.includes('SMTP_HOST'));
  assert.ok(unconfigured.missingFields.includes('SMTP_PASS'));

  const implicitTls = resolveEmailEnvironment({
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '465',
    SMTP_USER: 'mailer@example.com',
    SMTP_PASS: 'app-password',
    SMTP_FROM_EMAIL: 'no-reply@example.com',
    SMTP_FROM_NAME: 'NOVARA Store',
  });
  assert.equal(implicitTls.port, 465);
  assert.equal(implicitTls.secure, true);
  assert.equal(implicitTls.isConfigured, true);
  assert.equal(implicitTls.missingFields.length, 0);

  const startTls = resolveEmailEnvironment({
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'mailer@example.com',
    SMTP_PASS: 'app-password',
    SMTP_FROM_EMAIL: 'no-reply@example.com',
  });
  assert.equal(startTls.port, 587);
  assert.equal(startTls.secure, false);
  assert.equal(startTls.isConfigured, true);
});

test('sendTransactionalEmail and verifySmtpConnection accurately report unconfigured state without fake success', async () => {
  const cfg = resolveEmailEnvironment({});
  const verify = await verifySmtpConnection({ config: cfg });
  assert.equal(verify.ok, false);
  assert.equal(verify.configured, false);
  assert.equal(verify.category, 'unconfigured');

  const res = await sendTransactionalEmail({
    email: 'customer@example.com',
    type: 'verification',
    subject: 'Verify email',
    html: '<p>Verify</p>',
    configOverride: cfg,
  });
  assert.equal(res.delivered, false);
  assert.equal(res.status, 'skipped_unconfigured');
  assert.equal(res.category, 'unconfigured');
  assert.equal(createdNotifications.length, 1);
  assert.equal(createdNotifications[0].status, 'skipped_unconfigured');
});

test('Nodemailer SMTP sends HTML + plain-text via real SMTP socket, handles auth fail, rejection, and connection error', async () => {
  const acceptServer = await startMockSmtpServer({ mode: 'accept' });
  try {
    const cfg = resolveEmailEnvironment({
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(acceptServer.port),
      SMTP_SECURE: 'false',
      SMTP_USER: 'smtp-user@novara.test',
      SMTP_PASS: 'super-secret-smtp-pass',
      SMTP_FROM_EMAIL: 'no-reply@novara.test',
      SMTP_FROM_NAME: 'NOVARA COMMERCE',
    });

    const verify = await verifySmtpConnection({ config: cfg });
    assert.equal(verify.ok, true);
    assert.equal(verify.category, 'verified');

    const sendRes = await sendTransactionalEmail({
      email: 'buyer@novara.test',
      type: 'order_confirmation',
      subject: 'Order #NVR-1001 Confirmed',
      html: '<p>Hello <script>alert(1)</script> Buyer</p><p><a href="https://novara.test/verify-email?token=abc">Verify Email</a></p>',
      configOverride: cfg,
    });

    assert.equal(sendRes.delivered, true);
    assert.equal(sendRes.status, 'sent');
    assert.equal(sendRes.category, 'accepted');
    assert.ok(sendRes.messageId);
    assert.equal(acceptServer.receivedData.length, 1);

    const rawMime = acceptServer.receivedData[0];
    const decodedMime = rawMime.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
    assert.ok(rawMime.includes('multipart/alternative') || rawMime.includes('text/plain'));
    assert.ok(decodedMime.includes('Verify Email (https://novara.test/verify-email?token=abc)'));
    assert.equal(rawMime.includes('super-secret-smtp-pass'), false);
    assert.equal(createdNotifications[0].status, 'sent');
  } finally {
    await acceptServer.close();
  }

  const authFailServer = await startMockSmtpServer({ mode: 'auth_fail' });
  try {
    const authCfg = resolveEmailEnvironment({
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(authFailServer.port),
      SMTP_SECURE: 'false',
      SMTP_USER: 'bad-user@novara.test',
      SMTP_PASS: 'wrong-pass',
      SMTP_FROM_EMAIL: 'no-reply@novara.test',
    });

    const authVerify = await verifySmtpConnection({ config: authCfg });
    assert.equal(authVerify.ok, false);
    assert.equal(authVerify.category, 'auth_error');

    const authRes = await sendTransactionalEmail({
      email: 'buyer@novara.test',
      type: 'password_reset',
      subject: 'Password reset',
      html: '<p>Reset</p>',
      configOverride: authCfg,
    });
    assert.equal(authRes.delivered, false);
    assert.equal(authRes.status, 'failed');
    assert.equal(authRes.category, 'auth_error');
    const lastRecord = createdNotifications[createdNotifications.length - 1];
    assert.equal(lastRecord.status, 'failed');
    assert.equal(lastRecord.attempts, 1, 'Auth error must not retry');
  } finally {
    await authFailServer.close();
  }

  const rejectServer = await startMockSmtpServer({ mode: 'reject_recipient' });
  try {
    const rejectCfg = resolveEmailEnvironment({
      EMAIL_PROVIDER: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(rejectServer.port),
      SMTP_SECURE: 'false',
      SMTP_USER: 'smtp-user@novara.test',
      SMTP_PASS: 'valid-pass',
      SMTP_FROM_EMAIL: 'no-reply@novara.test',
    });
    const rejRes = await sendTransactionalEmail({
      email: 'missing@invalid.test',
      type: 'marketing',
      subject: 'Rejected test',
      html: '<p>Hi</p>',
      configOverride: rejectCfg,
    });
    assert.equal(rejRes.delivered, false);
    assert.equal(rejRes.status, 'failed');
    assert.equal(rejRes.category, 'rejected');
  } finally {
    await rejectServer.close();
  }

  const unreachableCfg = resolveEmailEnvironment({
    EMAIL_PROVIDER: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1',
    SMTP_SECURE: 'false',
    SMTP_USER: 'smtp-user@novara.test',
    SMTP_PASS: 'valid-pass',
    SMTP_FROM_EMAIL: 'no-reply@novara.test',
    SMTP_CONNECTION_TIMEOUT_MS: '2000',
  });
  const connRes = await sendTransactionalEmail({
    email: 'buyer@novara.test',
    type: 'verification',
    subject: 'Connection error test',
    html: '<p>Hi</p>',
    configOverride: unreachableCfg,
  });
  assert.equal(connRes.delivered, false);
  assert.equal(connRes.status, 'failed');
  assert.equal(connRes.category, 'connection_error');
});

test('Email layout escaping, plain-text generation, and error classification work properly', () => {
  const wrapped = wrapTransactionalEmailHtml({
    subject: 'Order <Test>',
    bodyHtml: '<p>Hello Buyer</p>',
    storeName: 'NOVARA <Store>',
    supportEmail: 'help@novara.test',
  });
  assert.ok(wrapped.includes('<!DOCTYPE html>'));
  assert.ok(wrapped.includes('NOVARA &lt;Store&gt;'));
  assert.ok(wrapped.includes('Order &lt;Test&gt;'));

  const text = htmlToPlainText(
    '<div><p>Line 1</p><p>Click <a href="https://novara.test/reset">Reset Link</a></p></div>'
  );
  assert.ok(text.includes('Line 1'));
  assert.ok(text.includes('Reset Link (https://novara.test/reset)'));

  assert.equal(classifySmtpError({ code: 'EAUTH', message: 'Invalid login' }).category, 'auth_error');
  assert.equal(
    classifySmtpError({ code: 'ETIMEDOUT', message: 'Connection timeout' }).category,
    'connection_error'
  );
  assert.equal(
    classifySmtpError({ responseCode: 550, message: 'Mailbox unavailable' }).category,
    'rejected'
  );
});

test('validateImageUploadMeta enforces MIME type and size limits accurately', () => {
  assert.equal(
    validateImageUploadMeta({ mimeType: 'image/webp', sizeBytes: 1024 * 500 }).valid,
    true
  );
  assert.equal(
    validateImageUploadMeta({ mimeType: 'application/pdf', sizeBytes: 1024 }).valid,
    false
  );
  assert.equal(
    validateImageUploadMeta({ mimeType: 'image/png', sizeBytes: 7 * 1024 * 1024, maxBytes: 6 * 1024 * 1024 })
      .valid,
    false
  );
  assert.equal(validateImageUploadMeta({ mimeType: 'image/jpeg', sizeBytes: 0 }).valid, false);
});

test('Image upload forms removed manual image URL inputs and package.json/render.yaml migrated cleanly off Resend', () => {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.ok(pkg.dependencies?.nodemailer, 'nodemailer must be a production dependency');
  assert.equal(pkg.dependencies?.resend, undefined, 'resend dependency must be removed');

  const filesWithoutManualImageUrls = [
    'src/components/admin/footer/FooterSocialNewsletterTab.tsx',
    'src/components/admin/navigation/MegaMenuSlideModal.tsx',
    'src/components/admin/navigation/IconPickerModal.tsx',
    'src/pages/admin/AdminWishlistSlidesTab.tsx',
    'src/pages/admin/AdminBannerCreatorPage.tsx',
    'src/components/admin/slideshow/SlideCreatorModal.tsx',
    'src/pages/admin/AdminCartBannersTab.tsx',
    'src/pages/admin/AdminFooterManagerPage.tsx',
  ];
  for (const rel of filesWithoutManualImageUrls) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(
      /placeholder=".*(image URL|image path\/URL|Icon Image URL|https:\/\/\.\.\.)"/i.test(content),
      false,
      `${rel} must not contain manual image URL input placeholders`
    );
  }
});

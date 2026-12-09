import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { validateCustomerRegistrationInput, validatePasswordAgainstPolicy } from '../shared/security.ts';

test('environment template defines non-secret defaults for SSLCommerz sandbox, port, and app URL', () => {
  const root = process.cwd();
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.match(envExample, /^SSLCOMMERZ_IS_LIVE=false$/m);
  assert.match(envExample, /^PORT=3000$/m);
  assert.match(envExample, /^APP_URL=http:\/\/localhost:3000$/m);
  assert.match(envExample, /^MONGODB_URI=$/m);
  assert.match(envExample, /^EMAIL_PROVIDER=smtp$/m);
  assert.match(envExample, /^SMTP_HOST=$/m);
  assert.match(envExample, /^SMTP_PORT=587$/m);
  assert.match(envExample, /^SMTP_SECURE=false$/m);
  assert.match(envExample, /^SMTP_FROM_EMAIL=$/m);
  assert.match(envExample, /^SMTP_FROM_NAME=NOVARA COMMERCE$/m);
});

test('vite config uses import.meta.dirname and strips dist/assets/aistudio during production builds', () => {
  const root = process.cwd();
  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  assert.equal(viteCfg.includes('__dirname'), false);
  assert.ok(viteCfg.includes('import.meta.dirname'));
  assert.ok(viteCfg.includes("path.resolve(distDir, 'assets/aistudio')"));
});

test('storefront and admin UI files do not retain hardcoded legacy ShopVista brand strings', () => {
  const root = process.cwd();
  const files = [
    'src/components/layout/StorefrontHeader.tsx',
    'src/pages/admin/AdminLayout.tsx',
    'src/components/admin/footer/FooterLivePreviewPanel.tsx',
    'src/components/admin/navigation/LiveMenuPreviewPanel.tsx',
  ];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.equal(
      content.includes('ShopVista'),
      false,
      `${rel} must not contain legacy ShopVista fallback branding`
    );
  }
});

test('frontend password inputs and default policy align with backend 12-character strong password default', () => {
  const root = process.cwd();
  const registerSrc = fs.readFileSync(path.join(root, 'src/pages/RegisterPage.tsx'), 'utf8');
  const authActionSrc = fs.readFileSync(path.join(root, 'src/pages/AuthActionPage.tsx'), 'utf8');
  const accountSrc = fs.readFileSync(path.join(root, 'src/pages/AccountPage.tsx'), 'utf8');
  const staffSrc = fs.readFileSync(path.join(root, 'src/pages/admin/AdminStaffCustomersPage.tsx'), 'utf8');
  const authModalSrc = fs.readFileSync(path.join(root, 'src/components/auth/AuthModal.tsx'), 'utf8');
  const websiteSettingsSrc = fs.readFileSync(path.join(root, 'src/pages/admin/AdminWebsiteSettingsPage.tsx'), 'utf8');

  assert.ok(registerSrc.includes('minLength={12}'));
  assert.ok(authActionSrc.includes('minLength={12}'));
  assert.equal(authActionSrc.includes('Minimum 8 characters'), false);
  assert.ok(accountSrc.includes('minLength={12}'));
  assert.ok(staffSrc.includes('minLength={12}'));
  assert.ok(authModalSrc.includes('Minimum 12 characters'));
  assert.ok(websiteSettingsSrc.includes('minPasswordLength: 12'));

  assert.equal(validatePasswordAgainstPolicy('Abcdef1!xyz').valid, false);
  assert.equal(validatePasswordAgainstPolicy('Abcdef1!xyzQ').valid, true);

  const regShort = validateCustomerRegistrationInput(
    {
      name: 'Mahim Hasan',
      email: 'mahim@example.com',
      phone: '+8801712345678',
      password: 'Abcdef1!xyz',
      confirmPassword: 'Abcdef1!xyz',
      termsAccepted: true,
    },
    () => true
  );
  assert.equal(regShort.valid, false);
  assert.ok(regShort.errors.password?.includes('12'));
});

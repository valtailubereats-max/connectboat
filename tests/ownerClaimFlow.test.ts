import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const adDetailsSource = readFileSync(new URL('../src/pages/AdDetails.tsx', import.meta.url), 'utf8');
const loginSource = readFileSync(new URL('../src/pages/Login.tsx', import.meta.url), 'utf8');

test('public claim button goes straight to the claim flow without Contact Unavailable', () => {
  assert.match(adDetailsSource, /'Claim This Listing'/);
  assert.doesNotMatch(adDetailsSource, /Awaiting Owner Claim/);
  assert.doesNotMatch(adDetailsSource, /Contact Unavailable/);
  assert.doesNotMatch(adDetailsSource, /showUnclaimedContactModal/);
  assert.match(adDetailsSource, /onClick=\{handleOpenClaimModal\}/);
});

test('unauthenticated visitors go to free registration preserving the listing claim', () => {
  assert.match(adDetailsSource, /sessionStorage\.setItem\('pendingClaimAdId', ad\.id\)/);
  assert.match(adDetailsSource, /const claimRedirect = `\$\{location\.pathname\}\?claim=1`;/);
  assert.match(adDetailsSource, /\/login\?mode=register&message=/);
  assert.match(adDetailsSource, /redirect=\$\{encodeURIComponent\(claimRedirect\)\}/);
  // Return after email or Google authentication opens the claim form;
  // registration alone does not transfer ownership.
  assert.match(adDetailsSource, /params\.get\('claim'\) === '1' \|\| pendingClaimAdId === ad\.id/);
  assert.match(adDetailsSource, /Ownership is verified before the listing is transferred/);
  assert.match(loginSource, /Already have an account\?/);
  assert.match(loginSource, /onClick=\{\(\) => handleModeChange\('login'\)\}/);
  // Redirect is preserved across mode changes and used after Google login.
  assert.match(loginSource, /if \(currentRedirect\) params\.redirect = currentRedirect;/);
  assert.match(loginSource, /await handleRedirectAfterAuth\(true\);/);
});

test('authenticated owners open the claim process directly with boat/business wording', () => {
  assert.match(adDetailsSource, /const claimSubject = isService \? 'business' : 'boat';/);
  assert.match(adDetailsSource, /Are you the owner of this \{claimSubject\}\?/);
  assert.match(adDetailsSource, /Is this your \{claimSubject\}\?/);
  assert.match(adDetailsSource, /Claim this \{claimSubject\}/);
  assert.match(adDetailsSource, /setShowClaimModal\(true\);/);
  // Existing verification payload remains a pending claim request.
  assert.match(adDetailsSource, /collection|businessClaimRequests/);
  assert.match(adDetailsSource, /status: 'pending',/);
});

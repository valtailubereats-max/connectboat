import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  applyAdminListingCreationOptions,
  buildOwnerClaimFields,
  buildPriceOnRequestFields,
  DEFAULT_ADMIN_LISTING_CREATION_OPTIONS,
  isAdminCreatedStandardBoatListing,
  readAdminListingCreationOptions,
} from '../src/utils/adminListingOptions.ts';

const createAdSource = readFileSync(new URL('../src/pages/CreateAd.tsx', import.meta.url), 'utf8');
const adminAdsSource = readFileSync(new URL('../src/pages/AdminAds.tsx', import.meta.url), 'utf8');
const listingSaveSource = readFileSync(
  new URL('../api/stripe/create-checkout-session.ts', import.meta.url),
  'utf8',
);
const firestoreRules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

const settings = { planDurations: { standard: 90, featured: 90, premium: 90, marketplace: 90, service: 90 } };
const now = new Date('2027-01-01T12:00:00.000Z');

const baseListing = () => ({
  id: 'ad-1',
  title: 'Boat',
  category: 'Boats for Sale',
  plan: 'standard',
  status: 'pending',
  sellerPhone: '+447700900123',
  sellerEmail: 'admin@example.com',
  userEmail: 'admin@example.com',
  contactWhatsapp: '+447700900123',
  contactPhone: '+447700900123',
  contactEmail: 'admin@example.com',
  showWhatsapp: true,
  showPhone: true,
  showEmail: true,
  showEnquiry: true,
});

test('the three administrator options start unticked', () => {
  assert.deepEqual(DEFAULT_ADMIN_LISTING_CREATION_OPTIONS, {
    enableOwnerClaim: false,
    priceOnRequest: false,
    automaticallyApproveListing: false,
  });
  assert.match(createAdSource, /useState<AdminListingCreationOptions>\(\{\s*\.\.\.DEFAULT_ADMIN_LISTING_CREATION_OPTIONS,/);
});

test('options are only shown to administrators creating a new listing', () => {
  assert.match(createAdSource, /\{!id && isAdministrator && \(/);
  assert.match(createAdSource, /const isAdministrator = isAdmin \|\| profile\?\.role === 'admin';/);
  assert.match(createAdSource, />Enable Owner Claim</);
  assert.match(createAdSource, />Price on Request</);
  assert.match(createAdSource, />Automatically Approve Listing</);
  // Moderators keep their existing staff tools, but do not get these options.
  assert.doesNotMatch(createAdSource, /isAdministrator = isAdmin \|\| isModerator/);
});

test('unchecked options keep the current default listing state', () => {
  const result = applyAdminListingCreationOptions(
    { ...baseListing(), adminEnableOwnerClaim: false, adminPriceOnRequest: false, adminAutomaticallyApproveListing: false },
    { ...DEFAULT_ADMIN_LISTING_CREATION_OPTIONS },
    { isAdministrator: true, isNewListing: true, settings, now },
  );
  assert.equal(result.status, 'pending');
  assert.equal('isClaimableBusiness' in result, false);
  assert.equal('claimStatus' in result, false);
  assert.equal('priceOnRequest' in result, false);
  assert.equal(result.contactWhatsapp, '+447700900123');
  assert.equal('adminEnableOwnerClaim' in result, false);
});

test('Enable Owner Claim writes the Manage Listings fields and hides direct contact', () => {
  const result = applyAdminListingCreationOptions(
    baseListing(),
    { enableOwnerClaim: true, priceOnRequest: false, automaticallyApproveListing: false },
    { isAdministrator: true, isNewListing: true, settings, now },
  );
  assert.deepEqual(
    {
      isClaimableBusiness: result.isClaimableBusiness,
      claimStatus: result.claimStatus,
      businessViews: result.businessViews,
      invitationStatus: result.invitationStatus,
      invitationCount: result.invitationCount,
    },
    buildOwnerClaimFields(),
  );
  for (const field of ['sellerPhone', 'sellerEmail', 'userEmail', 'contactWhatsapp', 'contactPhone', 'contactEmail']) {
    assert.equal(result[field], '', field);
  }
  for (const field of ['showWhatsapp', 'showPhone', 'showEmail', 'showEnquiry', 'useProfilePhone']) {
    assert.equal(result[field], false, field);
  }
});

test('Price on Request writes the Manage Listings field', () => {
  const result = applyAdminListingCreationOptions(
    baseListing(),
    { enableOwnerClaim: false, priceOnRequest: true, automaticallyApproveListing: false },
    { isAdministrator: true, isNewListing: true, settings, now },
  );
  assert.deepEqual({ priceOnRequest: result.priceOnRequest }, buildPriceOnRequestFields(true));
  assert.equal(result.status, 'pending');
});

test('Automatically Approve Listing activates the selected plan for its configured duration', () => {
  const result = applyAdminListingCreationOptions(
    { ...baseListing(), plan: 'featured' },
    { enableOwnerClaim: false, priceOnRequest: false, automaticallyApproveListing: true },
    { isAdministrator: true, isNewListing: true, settings, now, timestamp: () => now },
  );
  assert.equal(result.status, 'approved');
  assert.equal(result.adStatus, 'active');
  assert.equal(result.awaitingAdminApproval, false);
  assert.equal(result.awaitingAdminActivation, false);
  assert.equal(result.planType, 'featured');
  assert.equal(result.isFeatured, true);
  assert.equal(result.featuredLevel, 'featured');
  // addPlanDuration keeps the local time of day, so the UTC instant shifts
  // by an hour when the 90 days cross into British Summer Time.
  assert.equal(result.expirationDate.getDate(), 1);
  assert.equal(result.expirationDate.getMonth(), 3);
  assert.equal(result.planExpiresAt.getTime(), result.expirationDate.getTime());
  assert.equal(result.featuredUntil.getTime(), result.expirationDate.getTime());
});

test('auto-approval keeps a voucher duration instead of the plan duration', () => {
  const result = applyAdminListingCreationOptions(
    baseListing(),
    { enableOwnerClaim: true, priceOnRequest: true, automaticallyApproveListing: true },
    { isAdministrator: true, isNewListing: true, settings, explicitDurationDays: 14, now, timestamp: () => now },
  );
  assert.equal(result.status, 'approved');
  assert.equal(result.isClaimableBusiness, true);
  assert.equal(result.priceOnRequest, true);
  assert.equal(result.expirationDate.getTime() - now.getTime(), 14 * 24 * 60 * 60 * 1000);
});

test('a non-administrator cannot claim, reprice or self-approve by manipulating the payload', () => {
  const manipulated = {
    ...baseListing(),
    status: 'approved',
    adminEnableOwnerClaim: true,
    adminPriceOnRequest: true,
    adminAutomaticallyApproveListing: true,
    isClaimableBusiness: true,
    claimStatus: 'unclaimed',
    businessViews: 0,
    invitationStatus: 'not_sent',
    invitationCount: 0,
    listingMode: 'claimable',
    priceOnRequest: true,
    priceOnApplication: true,
  };
  const result = applyAdminListingCreationOptions(
    manipulated,
    readAdminListingCreationOptions(manipulated),
    { isAdministrator: false, isNewListing: true, settings, now },
  );
  for (const field of [
    'adminEnableOwnerClaim', 'adminPriceOnRequest', 'adminAutomaticallyApproveListing',
    'isClaimableBusiness', 'claimStatus', 'businessViews', 'invitationStatus',
    'invitationCount', 'listingMode', 'priceOnRequest', 'priceOnApplication',
  ]) {
    assert.equal(field in result, false, field);
  }
  // The server forces new listings back to pending before this helper runs;
  // the helper itself must never turn a manipulated payload approved.
  assert.notEqual(result.isFeatured, true);
  assert.equal('expirationDate' in result, false);
});

test('existing listings are not changed by the creation options', () => {
  const existingSave = {
    ...baseListing(),
    status: 'approved',
    adminEnableOwnerClaim: true,
    adminPriceOnRequest: true,
    adminAutomaticallyApproveListing: true,
    isClaimableBusiness: true,
    claimStatus: 'unclaimed',
    priceOnRequest: true,
  };
  const result = applyAdminListingCreationOptions(
    existingSave,
    readAdminListingCreationOptions(existingSave),
    { isAdministrator: true, isNewListing: false, settings, now },
  );
  // Canonical fields are removed from the payload, so the merge write keeps
  // whatever is already stored on the existing listing.
  assert.equal('isClaimableBusiness' in result, false);
  assert.equal('priceOnRequest' in result, false);
  assert.equal(result.contactWhatsapp, '+447700900123');
  assert.equal('expirationDate' in result, false);
});

test('Manage Listings and creation share the same field builders', () => {
  assert.match(adminAdsSource, /buildOwnerClaimFields\(adToUpdate/);
  assert.match(adminAdsSource, /buildRemoveOwnerClaimFields\(\)/);
  assert.match(adminAdsSource, /buildPriceOnRequestFields\(newValue\)/);
  assert.match(adminAdsSource, /buildListingApprovalActivationFields\(\{/);
});

test('the server verifies the administrator role before applying the options', () => {
  assert.match(listingSaveSource, /isListingAdministrator\(db, uid, email\)/);
  assert.match(listingSaveSource, /userSnapshot\.data\(\)\?\.role === 'admin'/);
  assert.match(listingSaveSource, /applyAdminListingCreationOptions\(adData, adminListingOptions/);
  assert.match(listingSaveSource, /isNewListing: !existing\.exists/);
  // Payment and voucher handling stays in place around the new options.
  assert.match(listingSaveSource, /partnerVoucherDurationDays: adData\.partnerVoucherDurationDays|explicitDurationDays: adData\.partnerVoucherDurationDays/);
  assert.match(listingSaveSource, /marketplaceIdentityPhone/);
});

test('Firestore rules stop normal users setting the admin-controlled fields directly', () => {
  for (const field of ['isClaimableBusiness', 'claimStatus', 'priceOnRequest', 'adminEnableOwnerClaim']) {
    assert.match(firestoreRules, new RegExp(`!\\('${field}' in request\\.resource\\.data\\)`), field);
    assert.match(firestoreRules, new RegExp(`'${field}',`), field);
  }
});


test('pending administrative Standard boat listings are marked for manual-approval duration', () => {
  const pending = applyAdminListingCreationOptions(
    baseListing(),
    { ...DEFAULT_ADMIN_LISTING_CREATION_OPTIONS },
    { isAdministrator: true, isNewListing: true, settings, now },
  );
  assert.equal(pending.status, 'pending');
  assert.equal(pending.adminCreatedStandardListing, true);
  assert.equal(isAdminCreatedStandardBoatListing(pending), true);
  assert.equal('expirationDate' in pending, false);

  const autoApproved = applyAdminListingCreationOptions(
    baseListing(),
    { enableOwnerClaim: false, priceOnRequest: false, automaticallyApproveListing: true },
    { isAdministrator: true, isNewListing: true, settings, now, timestamp: () => now },
  );
  assert.equal('adminCreatedStandardListing' in autoApproved, false);
  assert.equal(autoApproved.expirationDate.getDate(), 1);
  assert.equal(autoApproved.expirationDate.getMonth(), 3);

  for (const listing of [
    { ...baseListing(), plan: 'featured' },
    { ...baseListing(), category: 'Boat Services' },
    { ...baseListing(), category: 'Boat Parts', plan: 'free' },
  ]) {
    const result = applyAdminListingCreationOptions(
      listing,
      { ...DEFAULT_ADMIN_LISTING_CREATION_OPTIONS },
      { isAdministrator: true, isNewListing: true, settings, now },
    );
    assert.equal('adminCreatedStandardListing' in result, false, listing.category);
  }

  const manipulated = applyAdminListingCreationOptions(
    { ...baseListing(), adminCreatedStandardListing: true },
    { ...DEFAULT_ADMIN_LISTING_CREATION_OPTIONS },
    { isAdministrator: false, isNewListing: true, settings, now },
  );
  assert.equal('adminCreatedStandardListing' in manipulated, false);
});

test('manual approval activates only marked administrative Standard listings', () => {
  assert.match(adminAdsSource, /isAdminStandardManualApproval/);
  assert.match(adminAdsSource, /isAdminCreatedStandardBoatListing\(adToUpdate/);
  assert.match(adminAdsSource, /!isPaidPendingApproval &&\s*!isCourtesyPendingApproval/);
  assert.match(adminAdsSource, /!\(adToUpdate as any\)\?\.expirationDate/);
  assert.match(adminAdsSource, /isPermanentFeatured !== true/);
  assert.match(adminAdsSource, /updatePayload\.adminCreatedStandardListing = false/);
  // Voucher duration still wins over the global Standard setting.
  assert.match(adminAdsSource, /explicitDurationDays: voucherDuration > 0 \? voucherDuration : undefined/);
});

test('Create Prospect Listing button is administrator-only and presets the form', () => {
  assert.match(adminAdsSource, /\{\(isAdmin \|\| profile\?\.role === 'admin'\) && \(/);
  assert.match(adminAdsSource, /\+ Create Prospect Listing/);
  assert.match(adminAdsSource, /navigate\('\/create-ad\?prospect=1'\)/);
  // Preset applies once, only for administrators, on a new listing.
  assert.match(createAdSource, /const isProspectPreset = !id && new URLSearchParams\(location\.search\)\.get\('prospect'\) === '1';/);
  assert.match(createAdSource, /if \(!isProspectPreset \|\| !isAdministrator \|\| prospectPresetAppliedRef\.current\) return;/);
  assert.match(createAdSource, /enableOwnerClaim: true,\s*priceOnRequest: true,\s*automaticallyApproveListing: true,/);
  assert.match(createAdSource, /plan: 'standard',\s*showWhatsapp: false,\s*showPhone: false,\s*showEmail: false,\s*showEnquiry: false,\s*useProfilePhone: false,\s*externalPromotionConsent: false,/);
});

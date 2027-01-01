import type { Request, Response } from 'express';
import Stripe from 'stripe';
import { cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { GoogleGenAI } from '@google/genai';
import sharp from 'sharp';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { getBrokerState, brokerMoney } from '../../src/server/brokerProgram.js';
import brokerHandler from '../../src/server/brokerHandler.js';
import { normalisePartnerCode, resolvePartnerPromotion } from '../../src/lib/partnerPromotion.js';
import { isValidGA4Context, updateGA4ConsentState } from '../../src/server/ga4Measurement.js';
import { prepareServerAdTimestampFields } from '../../src/server/adTimestampPersistence.js';
import {
  applyAdminListingCreationOptions,
  hasAdminListingCreationOptionIntent,
  readAdminListingCreationOptions,
} from '../../src/utils/adminListingOptions.js';

let stripeClient: Stripe | null = null;

const FIRESTORE_DATABASE_ID = 'ai-studio-boatmarket-b1c69205-2a63-42a8-922c-14b64e4cb382';


const PAID_BOAT_LISTING_CATEGORIES = new Set(['Boats for Sale', 'Boats for Hire']);
const MARKETPLACE_LISTING_CATEGORIES = new Set([
  'Boat Parts', 'Boat Engines', 'Marine Electronics', 'Trailers',
  'Marinas', 'Accessories', 'Wanted',
]);
const SERVICE_LISTING_CATEGORY = 'Boat Services';

type PartnerVoucher = {
  code: string;
  partnerName: string;
  usageCount: number;
  maxUses?: number;
  allowedCategories?: string[];
  durationDays?: number;
};

async function getValidPartnerVoucher(db: FirebaseFirestore.Firestore, rawCode: unknown, category?: string): Promise<PartnerVoucher | null> {
  const code = normalisePartnerCode(rawCode);
  if (!code) return null;
  const snapshot = await db.collection('partnerVouchers').doc(code).get();
  if (!snapshot.exists) return null;
  const data = snapshot.data() || {};
  if (data.active !== true) return null;
  const now = Date.now();
  const startsAt = data.startsAt?.toMillis?.();
  const expiresAt = data.expiresAt?.toMillis?.();
  if ((startsAt && startsAt > now) || (expiresAt && expiresAt < now)) return null;
  const usageCount = Math.max(0, Number(data.usageCount || 0));
  const maxUses = Number(data.maxUses);
  if (Number.isFinite(maxUses) && maxUses >= 0 && usageCount >= maxUses) return null;
  const allowedCategories = Array.isArray(data.allowedCategories) ? data.allowedCategories.map(String) : undefined;
  if (category && allowedCategories?.length && !allowedCategories.includes(category)) return null;
  const partnerName = String(data.partnerName || data.name || '').trim();
  if (!partnerName) return null;
  const durationDays = Number(data.durationDays);
  return { code, partnerName, usageCount, maxUses, allowedCategories,
    ...(Number.isInteger(durationDays) && durationDays > 0 && durationDays <= 365 ? { durationDays } : {}),
  };
}

async function validatePartnerVoucher(req: Request, res: Response) {
  getAdminDb();
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
  try {
    await getAuth(getApp()).verifyIdToken(match[1]);
  } catch {
    return res.status(401).json({ success: false, error: 'INVALID_AUTH_TOKEN' });
  }
  const category = String(req.body?.category || '').trim();
  const voucher = await getValidPartnerVoucher(getAdminDb(), req.body?.partnerCode, category);
  if (!voucher) {
    return res.status(404).json({ success: false, error: 'INVALID_PARTNER_VOUCHER', errorMessage: 'This partner voucher is invalid, expired or not available for this category.' });
  }
  return res.status(200).json({ success: true, partnerCode: voucher.code, partnerName: voucher.partnerName });
}

const ADMINISTRATOR_EMAILS = new Set([
  'valtailubereats@gmail.com',
  'valtail@gmail.com',
  'generalsales2021@gmail.com',
]);

async function isListingAdministrator(
  db: FirebaseFirestore.Firestore,
  uid: string,
  email: string,
): Promise<boolean> {
  if (ADMINISTRATOR_EMAILS.has(email)) return true;
  const userSnapshot = await db.collection('users').doc(uid).get();
  return userSnapshot.exists && userSnapshot.data()?.role === 'admin';
}

function normaliseListingPlan(plan: unknown): 'standard' | 'featured' | 'premium' {
  const value = String(plan || 'standard').toLowerCase();
  if (value === 'premium' || value === 'national') return 'premium';
  if (['featured', 'highlight', 'local', 'intermediate'].includes(value)) return 'featured';
  return 'standard';
}

function normaliseListingPhone(value: unknown): string {
  return String(value || '').replace(/[^0-9+]/g, '').replace(/^00/, '+');
}

function marketplaceIdentityKey(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

function looksLikeCompleteBoatOffer(category: string, title: string, description: string): boolean {
  if (category === 'Wanted') return false;
  const text = `${title || ''} ${description || ''}`.toLowerCase();
  const explicitBoatOffer = /\bboat\s+(for\s+sale|for\s+hire|for\s+rent)\b/.test(text);
  const vesselWords = /\b(yacht|motorboat|speedboat|sailboat|catamaran|cruiser|narrowboat|houseboat|jet\s*ski|rib)\b/.test(text);
  const offerWords = /\b(for\s+sale|for\s+hire|for\s+rent|selling|charter)\b/.test(text);
  return explicitBoatOffer || (vesselWords && offerWords);
}

async function handleListingSave(req: Request, res: Response) {
  // Initialise Firebase Admin before attempting to verify the user's ID token.
  // Without this, getApp() can fail on a cold serverless invocation and the
  // error is incorrectly reported to the user as an expired login session.
  getAdminDb();

  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ success: false, error: 'UNAUTHENTICATED', errorMessage: 'Please sign in again.' });
  }

  let decoded: any;
  try {
    decoded = await getAuth(getApp()).verifyIdToken(match[1]);
  } catch (error) {
    console.error('[Listing Save Auth] Token verification failed:', error);
    return res.status(401).json({ success: false, error: 'INVALID_AUTH_TOKEN', errorMessage: 'Your login session is invalid or expired. Please sign in again.' });
  }

  const uid = decoded.uid;
  const email = String(decoded.email || '').trim().toLowerCase();
  const { adId, adData: rawAdData } = req.body || {};

  if (!adId || typeof adId !== 'string' || !rawAdData || typeof rawAdData !== 'object') {
    return res.status(400).json({ success: false, error: 'INVALID_LISTING_PAYLOAD', errorMessage: 'A valid listing is required.' });
  }
  let adData = { ...rawAdData };
  if (String(adData.sellerId || '') !== uid) {
    return res.status(403).json({ success: false, error: 'SELLER_MISMATCH', errorMessage: 'You can only create listings for your own account.' });
  }
  const requestedPartnerCode = normalisePartnerCode(adData.partnerVoucherCode);
  const adminListingOptions = readAdminListingCreationOptions(adData);
  const hasAdminListingOptionIntent = hasAdminListingCreationOptionIntent(adData);
  // Captured before a claimable listing's stored contact fields are cleared,
  // so the existing free Marketplace identity check keeps working.
  const marketplaceIdentityPhone = adData.sellerPhone;
  // This endpoint uses the Admin SDK, so browser payloads must not carry
  // payment, moderation or broker state into Firestore.
  for (const key of [
    'paymentStatus', 'paymentProductType', 'amountPaid', 'paidAt',
    'stripeCheckoutSessionId', 'stripePaymentIntentId', 'brokerId',
    'brokerTier', 'brokerDiscountPercent', 'brokerNormalPrice',
    'brokerDiscountAmount', 'brokerFinalPlanPrice', 'brokerPaymentVerified',
    'acquisitionSource', 'partnerCode', 'partnerName', 'promotionSource',
    'partnerAttributionOnly', 'partnerFundedFreeStandard', 'partnerUsageRecorded',
    'partnerVoucherDurationDays',
    'isCourtesy', 'courtesyCreditId', 'courtesyGrantedBy', 'courtesyReason',
    'courtesyGrantedAt', 'courtesyUsedAt', 'paymentSource', 'paymentFlow',
    'awaitingAdminApproval', 'awaitingAdminActivation', 'planStartedAt',
    'planExpiresAt', 'featuredActivatedAt', 'featuredUntil', 'activatedAt',
    'expirationDate', 'isFeatured', 'featuredLevel',
  ]) delete adData[key];

  const db = getAdminDb();
  const settingsSnap = await db.collection('settings').doc('global').get();
  const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};
  const category = String(adData.category || '').trim();
  const images = Array.isArray(adData.images) ? adData.images : [];
  const isBoat = PAID_BOAT_LISTING_CATEGORIES.has(category);
  const isMarketplace = MARKETPLACE_LISTING_CATEGORIES.has(category);
  const isService = category === SERVICE_LISTING_CATEGORY;
  const partnerVoucher = requestedPartnerCode
    ? await getValidPartnerVoucher(db, requestedPartnerCode, category)
    : null;
  if (requestedPartnerCode && !partnerVoucher) {
    return res.status(409).json({ success: false, error: 'INVALID_PARTNER_VOUCHER', errorMessage: 'This partner voucher is no longer valid for this listing.' });
  }
  const firstMarketplaceFree = isMarketplace && String(adData.marketplaceListingType || '') === 'free_first';
  const promotion = resolvePartnerPromotion({
    hasValidPartnerVoucher: !!partnerVoucher,
    isFirstMarketplaceListingFree: firstMarketplaceFree,
    isPaidBoatListing: isBoat,
    isPaidMarketplaceListing: isMarketplace && !firstMarketplaceFree,
    plan: adData.plan,
  });
  const isBasicListingPlan = ['standard', 'free'].includes(String(adData.plan || 'standard').trim().toLowerCase());
  delete adData.partnerVoucherCode;
  if (partnerVoucher) {
    adData.acquisitionSource = 'partner';
    adData.partnerCode = partnerVoucher.code;
    adData.partnerName = partnerVoucher.partnerName;
    adData.partnerAttributionOnly = promotion.partnerAttributionOnly;
    adData.partnerFundedFreeStandard = promotion.partnerFundsStandard;
    if (partnerVoucher.durationDays && (
      promotion.partnerFundsStandard || firstMarketplaceFree || (isService && isBasicListingPlan)
    )) {
      adData.partnerVoucherDurationDays = partnerVoucher.durationDays;
    }
  }
  if (promotion.promotionSource) adData.promotionSource = promotion.promotionSource;

  if (isBoat) {
    const plan = normaliseListingPlan(adData.plan);
    const fallback = plan === 'premium' ? 25 : plan === 'featured' ? 15 : 8;
    const configured = Number(settings?.maxImages?.[plan]);
    const maxPhotos = Number.isFinite(configured) && configured > 0 ? configured : fallback;
    if (images.length > maxPhotos) {
      return res.status(400).json({ success: false, error: 'PHOTO_LIMIT', errorMessage: `Your ${plan} plan allows up to ${maxPhotos} photos.` });
    }
    adData.plan = plan;
  } else if (isService) {
    const plan = normaliseListingPlan(adData.plan);
    const maxPhotos = plan === 'premium' ? 10 : plan === 'featured' ? 6 : 3;
    if (images.length > maxPhotos) {
      return res.status(400).json({
        success: false,
        error: 'PHOTO_LIMIT',
        errorMessage: `Boat Services ${plan} allows up to ${maxPhotos} photos.`,
      });
    }
    adData.plan = plan;
  } else if (isMarketplace) {
    if (images.length > 3) {
      return res.status(400).json({ success: false, error: 'PHOTO_LIMIT', errorMessage: 'Marketplace listings allow up to 3 photos.' });
    }
  }

  if (isMarketplace && looksLikeCompleteBoatOffer(category, String(adData.title || ''), String(adData.description || ''))) {
    return res.status(400).json({
      success: false,
      error: 'BOAT_MISCATEGORISED',
      errorMessage: 'This appears to be a complete boat or yacht for sale/hire. Please use Boats for Sale or Boats for Hire and select a boat listing plan.',
    });
  }

  const adRef = db.collection('ads').doc(adId);
  const existing = await adRef.get();
  if (existing.exists && existing.data()?.sellerId !== uid) {
    return res.status(403).json({ success: false, error: 'AD_OWNERSHIP_MISMATCH' });
  }

  try {
    adData = prepareServerAdTimestampFields(adData, existing.exists ? (existing.data() || {}) : null, {
      serverTimestamp: () => FieldValue.serverTimestamp(),
      fromDate: (date) => Timestamp.fromDate(date),
      isTimestamp: (value) => value instanceof Timestamp,
    });
  } catch (timestampError: any) {
    if (timestampError?.code === 'INVALID_LEGACY_CREATED_AT') {
      return res.status(409).json({
        success: false,
        error: timestampError.code,
        errorMessage: timestampError.message,
      });
    }
    if (String(timestampError?.message || '').startsWith('INVALID_AD_TIMESTAMP:')) {
      return res.status(400).json({
        success: false,
        error: 'INVALID_AD_TIMESTAMP',
        errorMessage: `Invalid timestamp value for ${String(timestampError.message).split(':')[1] || 'listing'}.`,
      });
    }
    throw timestampError;
  }
  if (!existing.exists || existing.data()?.status !== 'approved') adData.status = 'pending';

  // Administrator-only creation options (Enable Owner Claim, Price on
  // Request, Automatically Approve Listing). The browser only sends intent;
  // the role is verified here and the canonical Manage Listings fields are
  // written by the shared helper. For anyone else, and for existing
  // listings, the helper strips the intent and every admin-controlled field
  // from the payload, so form manipulation cannot claim, reprice or
  // self-approve a listing. Payment, voucher and plan handling above and
  // below is unchanged: a voucher duration already recorded on adData is
  // passed through so auto-approval starts that same duration.
  const isAdministrator = hasAdminListingOptionIntent && !existing.exists
    ? await isListingAdministrator(db, uid, email)
    : false;
  adData = applyAdminListingCreationOptions(adData, adminListingOptions, {
    isAdministrator,
    isNewListing: !existing.exists,
    settings,
    explicitDurationDays: adData.partnerVoucherDurationDays,
    timestamp: () => FieldValue.serverTimestamp(),
  });

  if (isMarketplace && String(adData.marketplaceListingType || '') === 'free_first') {
    const phone = normaliseListingPhone(marketplaceIdentityPhone);
    if (!email || !phone || phone.length < 7) {
      return res.status(400).json({
        success: false,
        error: 'FREE_LISTING_IDENTITY_REQUIRED',
        errorMessage: 'A valid account email and phone number are required to use the one-time free Marketplace listing.',
      });
    }

    const userRef = db.collection('users').doc(uid);
    const phoneRef = db.collection('marketplaceFreePhones').doc(marketplaceIdentityKey(phone));
    const emailRef = db.collection('marketplaceFreeEmails').doc(marketplaceIdentityKey(email));

    try {
      await db.runTransaction(async (tx) => {
        const [userSnap, phoneSnap, emailSnap, adSnap] = await Promise.all([
          tx.get(userRef), tx.get(phoneRef), tx.get(emailRef), tx.get(adRef),
        ]);
        const userData = userSnap.exists ? userSnap.data() || {} : {};
        if (userData.marketplaceFreeListingUsed === true) throw new Error('FREE_MARKETPLACE_LISTING_ALREADY_USED');
        if (phoneSnap.exists && phoneSnap.data()?.uid !== uid) throw new Error('FREE_MARKETPLACE_PHONE_ALREADY_USED');
        if (emailSnap.exists && emailSnap.data()?.uid !== uid) throw new Error('FREE_MARKETPLACE_EMAIL_ALREADY_USED');
        if (adSnap.exists && adSnap.data()?.sellerId !== uid) throw new Error('AD_OWNERSHIP_MISMATCH');

        tx.set(adRef, {
          ...adData,
          marketplaceListingType: 'free_first',
          marketplaceFreeBenefitConsumed: true,
          marketplaceListingFee: 0,
          promotionSource: 'first_free_listing',
          ...(partnerVoucher ? { partnerUsageRecorded: true } : {}),
        }, { merge: true });
        tx.set(userRef, {
          marketplaceFreeListingUsed: true,
          marketplaceFreeListingUsedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        tx.set(phoneRef, { uid, createdAt: FieldValue.serverTimestamp() }, { merge: false });
        tx.set(emailRef, { uid, createdAt: FieldValue.serverTimestamp() }, { merge: false });
        if (partnerVoucher && adSnap.data()?.partnerUsageRecorded !== true) {
          const voucherRef = db.collection('partnerVouchers').doc(partnerVoucher.code);
          const usageRef = db.collection('partnerVoucherUsages').doc(`${partnerVoucher.code}_${adId}`);
          tx.update(voucherRef, {
            usageCount: FieldValue.increment(1),
            attributedListingsCount: FieldValue.increment(1),
            firstFreeAttributedCount: FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          });
          tx.set(usageRef, {
            partnerCode: partnerVoucher.code, partnerName: partnerVoucher.partnerName,
            adId, userId: uid, category, promotionSource: 'first_free_listing',
            attributionOnly: true, createdAt: FieldValue.serverTimestamp(),
          }, { merge: false });
        }
      });
    } catch (error: any) {
      const code = String(error?.message || '');
      if (code === 'FREE_MARKETPLACE_LISTING_ALREADY_USED') {
        return res.status(409).json({ success: false, error: code, errorMessage: 'Your one-time free Marketplace listing has already been used. Additional listings are charged at the current Marketplace listing fee.' });
      }
      if (code === 'FREE_MARKETPLACE_PHONE_ALREADY_USED' || code === 'FREE_MARKETPLACE_EMAIL_ALREADY_USED') {
        return res.status(409).json({ success: false, error: code, errorMessage: 'This phone number or email has already been used for a free Marketplace listing on another account.' });
      }
      throw error;
    }

    return res.status(200).json({ success: true, adId, marketplaceListingType: 'free_first', status: adData.status });
  }

  if (isMarketplace) {
    const userSnap = await db.collection('users').doc(uid).get();
    const freeUsed = userSnap.exists && userSnap.data()?.marketplaceFreeListingUsed === true;
    if (!freeUsed) {
      return res.status(409).json({
        success: false,
        error: 'FIRST_MARKETPLACE_LISTING_IS_FREE',
        errorMessage: 'Your first Marketplace listing is free. Refresh your profile and try again.',
      });
    }
    adData.marketplaceListingType = 'paid_additional';
    adData.marketplaceFreeBenefitConsumed = false;
    adData.marketplaceListingFee = Number(settings?.planPrices?.marketplaceAdditional ?? 1.99);
  }

  if (partnerVoucher) {
    await db.runTransaction(async (tx) => {
      const currentAd = await tx.get(adRef);
      const alreadyRecorded = currentAd.data()?.partnerUsageRecorded === true;
      tx.set(adRef, { ...adData, partnerUsageRecorded: true }, { merge: true });
      if (!alreadyRecorded) {
        const voucherRef = db.collection('partnerVouchers').doc(partnerVoucher.code);
        const usageRef = db.collection('partnerVoucherUsages').doc(`${partnerVoucher.code}_${adId}`);
        tx.update(voucherRef, {
          usageCount: FieldValue.increment(1),
          attributedListingsCount: FieldValue.increment(1),
          ...(promotion.partnerFundsStandard ? { fundedFreeStandardCount: FieldValue.increment(1) } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
        tx.set(usageRef, {
          partnerCode: partnerVoucher.code, partnerName: partnerVoucher.partnerName,
          adId, userId: uid, category, promotionSource: promotion.promotionSource,
          attributionOnly: promotion.partnerAttributionOnly,
          partnerFundedFreeStandard: promotion.partnerFundsStandard,
          createdAt: FieldValue.serverTimestamp(),
        }, { merge: false });
      }
    });
  } else {
    await adRef.set(adData, { merge: true });
  }
  return res.status(200).json({ success: true, adId, marketplaceListingType: adData.marketplaceListingType || null, status: adData.status });
}

async function authenticateCourtesyRequest(req: Request, requireAdmin = false) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) throw Object.assign(new Error('Please sign in again.'), { statusCode: 401, code: 'UNAUTHENTICATED' });
  getAdminDb();
  let decoded: any;
  try {
    decoded = await getAuth(getApp()).verifyIdToken(match[1]);
  } catch {
    throw Object.assign(new Error('Your login session is invalid or expired.'), { statusCode: 401, code: 'INVALID_AUTH_TOKEN' });
  }
  const db = getAdminDb();
  const userSnapshot = await db.collection('users').doc(decoded.uid).get();
  const role = String(userSnapshot.data()?.role || decoded.role || 'user');
  if (requireAdmin && role !== 'admin') {
    throw Object.assign(new Error('Only administrators can manage Courtesy Listing Credits.'), { statusCode: 403, code: 'ADMIN_REQUIRED' });
  }
  return { db, decoded };
}

async function handleCourtesyCredit(req: Request, res: Response) {
  const action = String(req.body?.action || '');
  const adminAction = ['courtesy_credit_grant', 'courtesy_credit_revoke', 'courtesy_credit_admin_get', 'courtesy_credit_approve'].includes(action);
  const { db, decoded } = await authenticateCourtesyRequest(req, adminAction);
  const requestedUid = String(req.body?.userId || '').trim();
  const targetUid = adminAction ? requestedUid : decoded.uid;
  if (!targetUid) return res.status(400).json({ success: false, error: 'USER_ID_REQUIRED', errorMessage: 'A valid user UID is required.' });

  const creditRef = db.collection('courtesyListingCredits').doc(targetUid);
  if (action === 'courtesy_credit_get' || action === 'courtesy_credit_admin_get') {
    const snapshot = await creditRef.get();
    return res.status(200).json({ success: true, credit: snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null });
  }

  if (action === 'courtesy_credit_grant') {
    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    const targetUser = await db.collection('users').doc(targetUid).get();
    if (!targetUser.exists) return res.status(404).json({ success: false, error: 'USER_NOT_FOUND', errorMessage: 'The selected user no longer exists.' });
    const creditId = randomUUID();
    await db.runTransaction(async tx => {
      const current = await tx.get(creditRef);
      const currentData = current.data() || {};
      if (current.exists && currentData.status === 'available') throw new Error('COURTESY_CREDIT_ALREADY_AVAILABLE');
      if (current.exists && currentData.creditId) tx.set(creditRef.collection('history').doc(String(currentData.creditId)), currentData, { merge: false });
      tx.set(creditRef, {
        creditId, userId: targetUid, status: 'available', scope: 'eligible_paid_listing', price: 0,
        reason: reason || 'Other', grantedByAdminUid: decoded.uid, grantedByAdminEmail: String(decoded.email || ''),
        grantedAt: FieldValue.serverTimestamp(), usedAt: null, listingId: null, activatedAt: null, expiresAt: null,
        revokedAt: null, revokedByAdminUid: null,
      }, { merge: false });
    });
    return res.status(200).json({ success: true, creditId });
  }

  if (action === 'courtesy_credit_revoke') {
    await db.runTransaction(async tx => {
      const current = await tx.get(creditRef);
      if (!current.exists || current.data()?.status !== 'available') throw new Error('COURTESY_CREDIT_NOT_AVAILABLE');
      tx.update(creditRef, { status: 'revoked', revokedAt: FieldValue.serverTimestamp(), revokedByAdminUid: decoded.uid });
    });
    return res.status(200).json({ success: true });
  }

  if (action === 'courtesy_credit_consume') {
    const adId = String(req.body?.adId || '').trim();
    if (!adId) return res.status(400).json({ success: false, error: 'AD_ID_REQUIRED' });
    const adRef = db.collection('ads').doc(adId);
    const settingsRef = db.collection('settings').doc('global');
    const userRef = db.collection('users').doc(decoded.uid);
    await db.runTransaction(async tx => {
      const [credit, ad, settingsSnapshot, userSnapshot] = await Promise.all([
        tx.get(creditRef), tx.get(adRef), tx.get(settingsRef), tx.get(userRef),
      ]);
      const creditData = credit.data() || {};
      const adData = ad.data() || {};
      const settingsData = settingsSnapshot.data() || {};
      const userData = userSnapshot.data() || {};
      if (!credit.exists || creditData.status !== 'available') throw new Error('COURTESY_CREDIT_NOT_AVAILABLE');
      if (!ad.exists || String(adData.sellerId || '') !== decoded.uid) throw new Error('AD_OWNERSHIP_MISMATCH');
      if (adData.status !== 'pending') throw new Error('COURTESY_LISTING_MUST_BE_PENDING');
      if (adData.mediaBoostEnabled === true && adData.videoPaid !== true) throw new Error('COURTESY_MEDIA_BOOST_NOT_INCLUDED');
      if (adData.paidAt || adData.paymentCompletedAt || ['paid', 'completed'].includes(String(adData.paymentStatus || ''))) throw new Error('LISTING_ALREADY_PAID');

      const category = String(adData.category || '');
      const plan = normaliseListingPlan(adData.plan);
      const prices = settingsData.planPrices || {};
      const isBoatListing = PAID_BOAT_LISTING_CATEGORIES.has(category);
      const isServiceListing = category === SERVICE_LISTING_CATEGORY;
      const isMarketplaceListing = MARKETPLACE_LISTING_CATEGORIES.has(category);
      const isPartnerFunded = adData.partnerFundedFreeStandard === true && adData.promotionSource === 'partner_promotion';
      let courtesyOriginalAmount = 0;
      let paymentProductType = '';

      if (isBoatListing && plan === 'premium') {
        courtesyOriginalAmount = getValidConfiguredPrice(prices.premium, 12.99);
        paymentProductType = 'boat_listing';
      } else if (isServiceListing && plan === 'featured') {
        courtesyOriginalAmount = getValidConfiguredPrice(prices.serviceFeatured, 7.99);
        paymentProductType = 'boat_service_listing';
      } else if (isServiceListing && plan === 'premium') {
        courtesyOriginalAmount = getValidConfiguredPrice(prices.servicePremium, 14.99);
        paymentProductType = 'boat_service_listing';
      } else if (
        isMarketplaceListing &&
        userData.marketplaceFreeListingUsed === true &&
        adData.marketplaceListingType === 'paid_additional' &&
        adData.marketplaceFreeBenefitConsumed !== true &&
        !isPartnerFunded
      ) {
        courtesyOriginalAmount = getValidConfiguredPrice(prices.marketplaceAdditional, 1.99);
        paymentProductType = 'marketplace_additional';
      } else {
        throw new Error('COURTESY_CATEGORY_OR_PLAN_NOT_ELIGIBLE');
      }

      tx.update(creditRef, { status: 'used', usedAt: FieldValue.serverTimestamp(), listingId: adId });
      tx.set(adRef, {
        ...(isBoatListing ? { plan: 'premium', planType: 'premium' } : {}),
        status: 'pending', paymentStatus: 'courtesy',
        paymentProductType, paymentSource: 'admin_courtesy_credit',
        paymentFlow: 'courtesy_listing_credit', amountPaid: 0, isCourtesy: true,
        courtesyOriginalAmount,
        courtesyCreditId: creditData.creditId, courtesyGrantedBy: creditData.grantedByAdminUid,
        courtesyReason: creditData.reason || 'Other', courtesyGrantedAt: creditData.grantedAt,
        courtesyUsedAt: FieldValue.serverTimestamp(), awaitingAdminApproval: true,
        awaitingAdminActivation: true, isFeatured: false, updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    return res.status(200).json({ success: true, adId });
  }

  if (action === 'courtesy_credit_approve') {
    const adId = String(req.body?.adId || '').trim();
    if (!adId) return res.status(400).json({ success: false, error: 'AD_ID_REQUIRED' });
    const adRef = db.collection('ads').doc(adId);
    const settingsRef = db.collection('settings').doc('global');
    let approvedExpiresAt = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await db.runTransaction(async tx => {
      const [credit, ad, settingsSnapshot] = await Promise.all([tx.get(creditRef), tx.get(adRef), tx.get(settingsRef)]);
      const creditData = credit.data() || {};
      const adData = ad.data() || {};
      if (!ad.exists || adData.status !== 'pending' || adData.isCourtesy !== true || adData.courtesyCreditId !== creditData.creditId) throw new Error('INVALID_COURTESY_LISTING');
      if (!credit.exists || creditData.status !== 'used' || creditData.listingId !== adId) throw new Error('COURTESY_CREDIT_LISTING_MISMATCH');
      const category = String(adData.category || '');
      const plan = normaliseListingPlan(adData.plan);
      const isBoatListing = PAID_BOAT_LISTING_CATEGORIES.has(category);
      const isServiceListing = category === SERVICE_LISTING_CATEGORY;
      const isMarketplaceListing = MARKETPLACE_LISTING_CATEGORIES.has(category);
      if (!isBoatListing && !isServiceListing && !isMarketplaceListing) throw new Error('COURTESY_CATEGORY_NOT_ELIGIBLE');
      const configuredDurations = settingsSnapshot.data()?.planDurations || {};
      const categoryDuration = Number(category === 'Boat Services' ? configuredDurations.service : MARKETPLACE_LISTING_CATEGORIES.has(category) ? configuredDurations.marketplace : NaN);
      const configuredDuration = Number(configuredDurations[plan]);
      const customCourtesyDays = Number(creditData.durationDays || creditData.customDurationDays || adData.courtesyDurationDays || adData.durationDays);
      const durationDays = Number.isFinite(customCourtesyDays) && customCourtesyDays > 0
        ? Math.round(customCourtesyDays)
        : Number.isFinite(categoryDuration) && categoryDuration > 0
          ? Math.round(categoryDuration)
          : Number.isFinite(configuredDuration) && configuredDuration > 0 ? Math.round(configuredDuration) : 30;
      const expiresAt = Timestamp.fromMillis(Date.now() + durationDays * 24 * 60 * 60 * 1000);
      approvedExpiresAt = expiresAt;
      const isFeatured = (isBoatListing && (plan === 'featured' || plan === 'premium')) || (isServiceListing && (plan === 'featured' || plan === 'premium'));
      tx.update(adRef, {
        status: 'approved', adStatus: 'active', awaitingAdminApproval: false, awaitingAdminActivation: false,
        activatedAt: FieldValue.serverTimestamp(), expirationDate: expiresAt, isFeatured,
        featuredLevel: isFeatured ? plan : 'standard',
        featuredReason: 'admin_courtesy_listing_credit',
        ...(isFeatured ? { featuredActivatedAt: FieldValue.serverTimestamp(), featuredUntil: expiresAt } : {}),
        planType: plan,
        ...(isBoatListing ? { plan } : {}),
        planStartedAt: FieldValue.serverTimestamp(),
        planExpiresAt: expiresAt, updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(creditRef, { activatedAt: FieldValue.serverTimestamp(), expiresAt });
    });
    return res.status(200).json({ success: true, expiresAt: approvedExpiresAt.toDate().toISOString() });
  }
  return res.status(400).json({ success: false, error: 'UNKNOWN_COURTESY_ACTION' });
}

function getStripe(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY environment variable is missing.');
  }
  if (!stripeClient) {
    stripeClient = new Stripe(secretKey);
  }
  return stripeClient;
}

function getAdminDb() {
  if (!getApps().length) {
    const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!rawServiceAccount) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT environment variable is missing.');
    }

    const serviceAccount = JSON.parse(rawServiceAccount);

    if (typeof serviceAccount.private_key === 'string') {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
    }

    initializeApp({
      credential: cert(serviceAccount),
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || 'navlink-489413.firebasestorage.app',
    });
  }

  return getFirestore(getApp(), FIRESTORE_DATABASE_ID);
}

function getValidConfiguredPrice(value: unknown, fallback: number): number {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue) || numericValue < 0) {
    return fallback;
  }
  return numericValue;
}


const ADVERTISING_EXPOSURE_SECONDS = new Set([4, 6, 8, 10]);
const ADVERTISING_DURATION_DAYS = new Set([7, 14, 30]);

const ADVERTISING_CATEGORIES = new Set([
  'Boats & Yachts', 'Marine Services', 'Marinas', 'Boat Equipment & Electronics',
  'Fishing & Watersports', 'Coastal Hotels & Resorts', 'Waterfront Restaurants & Hospitality',
  'Luxury Travel & Tourism', 'Aviation & Helicopters', 'Marine Property & Real Estate',
  'Insurance & Finance', 'Automotive & Towing', 'Other Marine-Related Business',
]);

function getAdvertisingPrice(settings: any, seconds: number, days: number): number {
  const map: Record<number, number> = {
    4: Number(settings?.price4s30d || 0),
    6: Number(settings?.price6s30d || 0),
    8: Number(settings?.price8s30d || 0),
    10: Number(settings?.price10s30d || 0),
  };

  const thirtyDayPrice = map[seconds] || 0;
  return Math.round((thirtyDayPrice * days / 30) * 100) / 100;
}

function stripDataUrl(value: string) {
  if (!value) return null;
  const match = value.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function xmlEscape(value: string) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  }[character] as string));
}

async function saveAdvertisingImage(orderId: string, option: number, pngBuffer: Buffer) {
  const bucket = getStorage(getApp()).bucket(
    process.env.FIREBASE_STORAGE_BUCKET || 'navlink-489413.firebasestorage.app'
  );

  const token = randomUUID();
  const filePath = `advertising/generated/${orderId}/option-${Date.now()}-${option}.png`;
  const file = bucket.file(filePath);

  await file.save(pngBuffer, {
    resumable: false,
    metadata: {
      contentType: 'image/png',
      metadata: {
        firebaseStorageDownloadTokens: token,
      },
    },
  });

  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(filePath)}?alt=media&token=${token}`;
}

async function advertisingCreateCheckout(req: Request, res: Response) {
  const {
    advertiserName,
    contactEmail,
    targetUrl,
    businessCategory,
    displaySeconds,
    durationDays,
    successUrl,
    cancelUrl,
  } = req.body || {};

  const seconds = Number(displaySeconds);
  const days = Number(durationDays);

  if (!advertiserName || !contactEmail || !targetUrl) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_FIELDS',
      errorMessage: 'Business name, email and destination website are required.',
    });
  }

  if (!businessCategory || !ADVERTISING_CATEGORIES.has(String(businessCategory))) {
    return res.status(400).json({ success: false, error: 'INVALID_ADVERTISING_CATEGORY', errorMessage: 'Choose a business category relevant to the ConnectBoat audience.' });
  }

  if (!/^https?:\/\//i.test(String(targetUrl))) {
    return res.status(400).json({
      success: false,
      error: 'INVALID_URL',
      errorMessage: 'Destination website must start with http:// or https://',
    });
  }

  if (!ADVERTISING_EXPOSURE_SECONDS.has(seconds) || !ADVERTISING_DURATION_DAYS.has(days)) {
    return res.status(400).json({
      success: false,
      error: 'INVALID_ADVERTISING_PACKAGE',
      errorMessage: 'Invalid advertising exposure or duration.',
    });
  }

  const db = getAdminDb();
  const settingsSnapshot = await db.collection('settings').doc('advertisingSales').get();
  const settings = settingsSnapshot.exists ? settingsSnapshot.data() || {} : {};

  if (settings.enabled !== true) {
    return res.status(400).json({
      success: false,
      error: 'ADVERTISING_SALES_DISABLED',
      errorMessage: 'Online advertising sales are currently disabled.',
    });
  }

  const amount = getAdvertisingPrice(settings, seconds, days);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({
      success: false,
      error: 'ADVERTISING_PRICE_NOT_CONFIGURED',
      errorMessage: 'This advertising package has no configured price.',
    });
  }

  const accessToken = randomBytes(24).toString('hex');
  const orderRef = db.collection('advertisingOrders').doc();

  await orderRef.set({
    advertiserName: String(advertiserName).trim(),
    contactEmail: String(contactEmail).trim().toLowerCase(),
    targetUrl: String(targetUrl).trim(),
    businessCategory: String(businessCategory),
    displaySeconds: seconds,
    durationDays: days,
    amountExpected: amount,
    currency: 'GBP',
    paymentStatus: 'pending',
    workflowStatus: 'awaiting_payment',
    accessToken,
    aiGenerationsIncluded: Math.max(1, Math.min(5, Number(settings.aiGenerationsIncluded || 3))),
    generationCount: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  const origin = String(successUrl || 'https://connectboat.co.uk/advertise?payment=success').split('?')[0];
  const cancelOrigin = String(cancelUrl || 'https://connectboat.co.uk/advertise?payment=cancelled').split('?')[0];

  const success = `${origin}?payment=success&order_id=${encodeURIComponent(orderRef.id)}&access_token=${encodeURIComponent(accessToken)}`;
  const cancel = `${cancelOrigin}?payment=cancelled&order_id=${encodeURIComponent(orderRef.id)}&access_token=${encodeURIComponent(accessToken)}`;

  const stripe = getStripe();
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: String(contactEmail).trim().toLowerCase(),
    payment_intent_data: {
      receipt_email: String(contactEmail).trim().toLowerCase(),
    },
    line_items: [{
      price_data: {
        currency: 'gbp',
        product_data: {
          name: `ConnectBoat Advertising — ${seconds}s exposure`,
          description: `${days}-day rotating banner campaign with AI Banner Creator and ConnectBoat approval`,
        },
        unit_amount: Math.round(amount * 100),
      },
      quantity: 1,
    }],
    managed_payments: {
      enabled: false,
    } as any,
    metadata: {
      itemType: 'advertising_campaign',
      advertisingOrderId: orderRef.id,
      displaySeconds: String(seconds),
      durationDays: String(days),
    },
    success_url: success,
    cancel_url: cancel,
  });

  await orderRef.set({
    stripeCheckoutSessionId: session.id,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return res.status(200).json({
    success: true,
    url: session.url,
    checkoutUrl: session.url,
    sessionId: session.id,
    orderId: orderRef.id,
  });
}

async function advertisingGetOrder(req: Request, res: Response) {
  const { orderId, accessToken } = req.body || {};

  if (!orderId || !accessToken) {
    return res.status(400).json({ success: false, error: 'Missing advertising order access details.' });
  }

  const snapshot = await getAdminDb().collection('advertisingOrders').doc(String(orderId)).get();

  if (!snapshot.exists) {
    return res.status(404).json({ success: false, error: 'Advertising order not found.' });
  }

  const data = snapshot.data() || {};
  if (data.accessToken !== accessToken) {
    return res.status(403).json({ success: false, error: 'Invalid advertising order access token.' });
  }

  return res.status(200).json({
    success: true,
    order: {
      id: snapshot.id,
      paymentStatus: data.paymentStatus || 'pending',
      workflowStatus: data.workflowStatus || 'awaiting_payment',
      advertiserName: data.advertiserName || '',
      targetUrl: data.targetUrl || '',
      businessCategory: data.businessCategory || '',
      displaySeconds: Number(data.displaySeconds || 4),
      durationDays: Number(data.durationDays || 30),
      amountPaid: typeof data.amountPaid === 'number' ? data.amountPaid : null,
      currency: data.currency || 'GBP',
      generatedBanners: Array.isArray(data.generatedBanners) ? data.generatedBanners : [],
      selectedBannerUrl: data.selectedBannerUrl || '',
      adminProposalUrl: data.adminProposalUrl || '',
      adminProposalMessage: data.adminProposalMessage || '',
      customerNote: data.customerNote || '',
      adminIntervened: data.adminIntervened === true,
      generationCount: Number(data.generationCount || 0),
      aiGenerationsIncluded: Number(data.aiGenerationsIncluded || 3),
      adminNote: data.adminNote || '',
    },
  });
}

async function generateAiBackground(
  ai: GoogleGenAI,
  prompt: string,
  reference: { mimeType: string; data: string } | null
) {
  const contents: any = reference
    ? {
        parts: [
          { inlineData: { mimeType: reference.mimeType, data: reference.data } },
          { text: prompt },
        ],
      }
    : prompt;

  const response = await ai.models.generateContent({
    model: 'gemini-3.1-flash-image',
    contents,
    config: {
      responseModalities: ['IMAGE'],
      responseFormat: {
        image: {
          aspectRatio: '21:9',
          imageSize: '2K',
        },
      },
    } as any,
  });

  const parts = response?.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((part: any) => part?.inlineData?.data);

  if (!imagePart?.inlineData?.data) {
    throw new Error('Gemini did not return an image.');
  }

  return Buffer.from(imagePart.inlineData.data, 'base64');
}

async function advertisingGenerateBanner(req: Request, res: Response) {
  const {
    orderId,
    accessToken,
    advertiserName,
    headline,
    subheadline,
    cta,
    style,
    brief,
    logoDataUrl,
    referenceDataUrl,
  } = req.body || {};

  if (!orderId || !accessToken || !headline) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_DESIGN_FIELDS',
      errorMessage: 'Order access and a main headline are required.',
    });
  }

  const db = getAdminDb();
  const orderRef = db.collection('advertisingOrders').doc(String(orderId));
  const snapshot = await orderRef.get();

  if (!snapshot.exists) {
    return res.status(404).json({ success: false, error: 'Advertising order not found.' });
  }

  const order = snapshot.data() || {};
  if (order.accessToken !== accessToken) {
    return res.status(403).json({ success: false, error: 'Invalid advertising order access token.' });
  }

  if (order.paymentStatus !== 'paid') {
    return res.status(402).json({
      success: false,
      error: 'PAYMENT_REQUIRED',
      errorMessage: 'Payment must be confirmed before AI banner generation.',
    });
  }

  const allowedRounds = Math.max(1, Math.min(5, Number(order.aiGenerationsIncluded || 3)));
  const usedRounds = Number(order.generationCount || 0);

  if (usedRounds >= allowedRounds) {
    return res.status(400).json({
      success: false,
      error: 'AI_GENERATION_ALLOWANCE_USED',
      errorMessage: `This campaign includes ${allowedRounds} AI generation round${allowedRounds === 1 ? '' : 's'}.`,
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }

  const ai = new GoogleGenAI({ apiKey });
  const reference = stripDataUrl(String(referenceDataUrl || ''));
  const logo = stripDataUrl(String(logoDataUrl || ''));

  const brand = String(advertiserName || order.advertiserName || 'Advertiser').trim().slice(0, 50);
  const mainHeadline = String(headline).trim().slice(0, 60);
  const supportingText = String(subheadline || '').trim().slice(0, 88);
  const callToAction = String(cta || 'Learn More').trim().slice(0, 24);
  const visualStyle = String(style || 'Premium Marine').trim().slice(0, 40);
  const businessBrief = String(brief || '').trim().slice(0, 400);

  const variants = [
    'premium marine photography, calm clean composition, refined blue tones',
    'high-end minimalist commercial photography, elegant negative space and premium lighting',
    'bold modern advertising photography, dynamic professional composition and strong visual impact',
  ];

  const urls: string[] = [];

  for (let index = 0; index < 3; index += 1) {
    const backgroundPrompt = `
Create only the photographic or illustrative BACKGROUND for a very wide professional website advertising banner.
Do not add any words, letters, logos, numbers, buttons, watermarks, UI or branding.
Business: ${brand}
Style: ${visualStyle}
Brief: ${businessBrief || 'Professional business advertising to UK boat owners and marine customers.'}
Visual direction: ${variants[index]}
Keep the important visual subject mainly on the RIGHT HALF.
Keep the LEFT HALF calmer and darker because large readable text will be added there later.
Premium, commercial, realistic, clean and suitable for the ConnectBoat UK marine marketplace.
`;

    const rawBackground = await generateAiBackground(ai, backgroundPrompt, reference);

    const background = await sharp(rawBackground)
      .resize(1600, 240, { fit: 'cover', position: 'centre' })
      .modulate({ brightness: 0.96, saturation: 0.92 })
      .png()
      .toBuffer();

    const buttonWidth = Math.max(150, Math.min(310, callToAction.length * 12 + 48));

    const overlaySvg = Buffer.from(`
      <svg width="1600" height="240" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <linearGradient id="shade" x1="0" x2="1">
            <stop offset="0%" stop-color="#071426" stop-opacity="0.96"/>
            <stop offset="48%" stop-color="#071426" stop-opacity="0.78"/>
            <stop offset="75%" stop-color="#071426" stop-opacity="0.16"/>
            <stop offset="100%" stop-color="#071426" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <rect width="1600" height="240" fill="url(#shade)"/>
        <text x="54" y="48" font-family="Arial, Helvetica, sans-serif" font-size="20" font-weight="700" fill="#7dd3fc">${xmlEscape(brand.toUpperCase())}</text>
        <text x="54" y="104" font-family="Arial, Helvetica, sans-serif" font-size="40" font-weight="900" fill="#ffffff">${xmlEscape(mainHeadline)}</text>
        ${supportingText ? `<text x="54" y="143" font-family="Arial, Helvetica, sans-serif" font-size="20" font-weight="500" fill="#dbeafe">${xmlEscape(supportingText)}</text>` : ''}
        <rect x="54" y="171" width="${buttonWidth}" height="44" rx="12" fill="#2563eb"/>
        <text x="76" y="199" font-family="Arial, Helvetica, sans-serif" font-size="18" font-weight="800" fill="#ffffff">${xmlEscape(callToAction)}</text>
      </svg>
    `);

    const overlays = [
      { input: overlaySvg, top: 0, left: 0 },
    ];

    if (logo) {
      try {
        const logoBuffer = await sharp(Buffer.from(logo.data, 'base64'))
          .resize({ width: 180, height: 62, fit: 'inside', withoutEnlargement: true })
          .png()
          .toBuffer();

        overlays.push({
          input: logoBuffer,
          top: 18,
          left: 1385,
        });
      } catch (logoError) {
        console.warn('[Advertising AI] Logo could not be added:', logoError);
      }
    }

    const finalBanner = await sharp(background)
      .composite(overlays)
      .png({ compressionLevel: 8 })
      .toBuffer();

    urls.push(await saveAdvertisingImage(String(orderId), index + 1, finalBanner));
  }

  await orderRef.set({
    generatedBanners: urls,
    generationCount: usedRounds + 1,
    workflowStatus: 'design_generated',
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return res.status(200).json({
    success: true,
    bannerUrls: urls,
  });
}


async function advertisingPrepareReadyBannerUpload(req: Request, res: Response) {
  const {
    orderId,
    accessToken,
    fileName,
    mimeType,
    width,
    height,
    fileSize,
  } = req.body || {};

  if (!orderId || !accessToken || !fileName || !mimeType) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_READY_BANNER_FIELDS',
      errorMessage: 'Order access and banner file details are required.',
    });
  }

  const db = getAdminDb();
  const orderRef = db.collection('advertisingOrders').doc(String(orderId));
  const snapshot = await orderRef.get();

  if (!snapshot.exists) {
    return res.status(404).json({
      success: false,
      error: 'ADVERTISING_ORDER_NOT_FOUND',
      errorMessage: 'Advertising order not found.',
    });
  }

  const order = snapshot.data() || {};

  if (order.accessToken !== accessToken) {
    return res.status(403).json({
      success: false,
      error: 'INVALID_ADVERTISING_ACCESS_TOKEN',
      errorMessage: 'Invalid advertising order access token.',
    });
  }

  if (order.paymentStatus !== 'paid') {
    return res.status(402).json({
      success: false,
      error: 'PAYMENT_REQUIRED',
      errorMessage: 'Payment must be confirmed before submitting a banner.',
    });
  }

  const parsedWidth = Number(width || 0);
  const parsedHeight = Number(height || 0);
  const parsedFileSize = Number(fileSize || 0);

  if (!['image/png', 'image/jpeg', 'image/webp'].includes(String(mimeType))) {
    return res.status(400).json({
      success: false,
      error: 'INVALID_BANNER_FILE',
      errorMessage: 'Use a PNG, JPG/JPEG or WebP banner image.',
    });
  }

  if (parsedFileSize > 8 * 1024 * 1024) {
    return res.status(400).json({
      success: false,
      error: 'BANNER_FILE_TOO_LARGE',
      errorMessage: 'The advertising image must be 8MB or smaller.',
    });
  }

  const ratio = parsedWidth / Math.max(1, parsedHeight);
  const standardRatio = 16 / 9;
  if (
    parsedWidth <= parsedHeight ||
    parsedWidth < 1280 || parsedHeight < 720 ||
    parsedWidth > 3840 || parsedHeight > 2160 ||
    Math.abs(ratio - standardRatio) > 0.025
  ) {
    return res.status(400).json({
      success: false,
      error: 'BANNER_DIMENSIONS_NOT_SUITABLE',
      errorMessage: `Advertising artwork must be horizontal 16:9, between 1280×720 and 3840×2160. Received ${parsedWidth}×${parsedHeight}px.`,
    });
  }

  const bucket = getStorage(getApp()).bucket(
    process.env.FIREBASE_STORAGE_BUCKET || 'navlink-489413.firebasestorage.app'
  );

  const safeName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '-');
  const objectPath = `advertising/customer-ready/${String(orderId)}/${Date.now()}_${safeName}`;
  const file = bucket.file(objectPath);

  const [uploadUrl] = await file.getSignedUrl({
    version: 'v4',
    action: 'write',
    expires: Date.now() + 10 * 60 * 1000,
    contentType: String(mimeType),
  });

  await orderRef.set({
    pendingReadyBannerPath: objectPath,
    pendingReadyBannerWidth: parsedWidth,
    pendingReadyBannerHeight: parsedHeight,
    pendingReadyBannerMimeType: String(mimeType),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return res.status(200).json({
    success: true,
    uploadUrl,
    objectPath,
  });
}

async function advertisingFinalizeReadyBannerUpload(req: Request, res: Response) {
  const {
    orderId,
    accessToken,
    objectPath,
    customerNote,
  } = req.body || {};

  if (!orderId || !accessToken || !objectPath) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_FINALIZE_FIELDS',
      errorMessage: 'Missing banner upload confirmation details.',
    });
  }

  const db = getAdminDb();
  const orderRef = db.collection('advertisingOrders').doc(String(orderId));
  const snapshot = await orderRef.get();

  if (!snapshot.exists) {
    return res.status(404).json({
      success: false,
      error: 'ADVERTISING_ORDER_NOT_FOUND',
      errorMessage: 'Advertising order not found.',
    });
  }

  const order = snapshot.data() || {};

  if (order.accessToken !== accessToken) {
    return res.status(403).json({
      success: false,
      error: 'INVALID_ADVERTISING_ACCESS_TOKEN',
      errorMessage: 'Invalid advertising order access token.',
    });
  }

  if (order.paymentStatus !== 'paid') {
    return res.status(402).json({
      success: false,
      error: 'PAYMENT_REQUIRED',
      errorMessage: 'Payment must be confirmed before submitting a banner.',
    });
  }

  if (order.pendingReadyBannerPath !== objectPath) {
    return res.status(400).json({
      success: false,
      error: 'INVALID_BANNER_UPLOAD_PATH',
      errorMessage: 'This uploaded banner does not match the current advertising order.',
    });
  }

  const bucket = getStorage(getApp()).bucket(
    process.env.FIREBASE_STORAGE_BUCKET || 'navlink-489413.firebasestorage.app'
  );
  const file = bucket.file(String(objectPath));

  const [exists] = await file.exists();
  if (!exists) {
    return res.status(400).json({
      success: false,
      error: 'BANNER_UPLOAD_NOT_FOUND',
      errorMessage: 'The banner upload was not found. Please try again.',
    });
  }

  const [sourceBuffer] = await file.download();

  // Preserve the customer's approved 16:9 composition exactly: no crop, no stretch and no background fill.
  // We only rotate EXIF orientation and web-optimize the file.
  const pipeline = sharp(sourceBuffer).rotate();
  const sourceMeta = await pipeline.metadata();
  const normalizedWidth = Math.min(1920, Number(sourceMeta.width || order.pendingReadyBannerWidth || 1920));
  const finalBanner = await sharp(sourceBuffer)
    .rotate()
    .resize({ width: normalizedWidth, withoutEnlargement: true, fit: 'inside' })
    .webp({ quality: 88 })
    .toBuffer();
  const finalMeta = await sharp(finalBanner).metadata();

  const downloadToken = randomUUID();
  const finalPath = `advertising/customer-ready/${String(orderId)}/final-${Date.now()}.webp`;
  const finalFile = bucket.file(finalPath);

  await finalFile.save(finalBanner, {
    resumable: false,
    metadata: {
      contentType: 'image/webp',
      metadata: {
        firebaseStorageDownloadTokens: downloadToken,
      },
    },
  });

  const bannerUrl =
    `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(finalPath)}` +
    `?alt=media&token=${downloadToken}`;

  await orderRef.set({
    generatedBanners: [bannerUrl],
    selectedBannerUrl: bannerUrl,
    workflowStatus: 'pending_approval',
    designSource: 'customer_16x9_artwork',
    originalBannerWidth: Number(order.pendingReadyBannerWidth || 0),
    originalBannerHeight: Number(order.pendingReadyBannerHeight || 0),
    originalBannerMimeType: String(order.pendingReadyBannerMimeType || ''),
    adaptedBannerWidth: Number(finalMeta.width || 0),
    adaptedBannerHeight: Number(finalMeta.height || 0),
    submittedForApprovalAt: FieldValue.serverTimestamp(),
    customerNote: String(customerNote || '').trim().slice(0, 1000),
    adminNote: '',
    adminProposalUrl: FieldValue.delete(),
    adminProposalMessage: FieldValue.delete(),
    pendingReadyBannerPath: FieldValue.delete(),
    pendingReadyBannerWidth: FieldValue.delete(),
    pendingReadyBannerHeight: FieldValue.delete(),
    pendingReadyBannerMimeType: FieldValue.delete(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  try {
    await file.delete();
  } catch (cleanupError) {
    console.warn('[Advertising ready banner] Temporary source cleanup failed:', cleanupError);
  }

  return res.status(200).json({
    success: true,
    bannerUrl,
    workflowStatus: 'pending_approval',
    adaptedDimensions: { width: Number(finalMeta.width || 0), height: Number(finalMeta.height || 0) },
  });
}


async function publishAdvertisingCampaignFromOrder(
  orderRef: any,
  order: any,
  imageUrl: string,
  approvedBy: string
) {
  const db = getAdminDb();
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setDate(end.getDate() + Math.max(1, Number(order.durationDays || 30)) - 1);
  const startDate = now.toISOString().slice(0, 10);
  const endDate = end.toISOString().slice(0, 10);

  const amountPaid = Number(order.amountPaid || 0);
  const paidDate = order.paidDate || new Date().toISOString().slice(0, 10);

  let campaignId = String(order.campaignId || '');
  if (campaignId) {
    await db.collection('advertisingCampaigns').doc(campaignId).set({
      enabled: true,
      imageUrl,
      targetUrl: order.targetUrl || '',
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  } else {
    const campaignRef = await db.collection('advertisingCampaigns').add({
      enabled: true,
      advertiserName: order.advertiserName || 'Advertiser',
      businessCategory: order.businessCategory || '',
      imageUrl,
      targetUrl: order.targetUrl || '',
      altText: `${order.advertiserName || 'Advertiser'} sponsored banner`,
      displaySeconds: Number(order.displaySeconds || 4),
      startDate,
      endDate,
      amountPaid: Number.isFinite(amountPaid) ? Math.round(amountPaid * 100) / 100 : 0,
      currency: order.currency || 'GBP',
      paymentStatus: 'paid',
      paidDate,
      stripeFee: typeof order.stripeFee === 'number' ? order.stripeFee : 0,
      stripeNetReceived: typeof order.stripeNetReceived === 'number' ? order.stripeNetReceived : null,
      stripeCheckoutSessionId: order.stripeCheckoutSessionId || '',
      stripePaymentIntentId: order.stripePaymentIntentId || '',
      orderId: orderRef.id,
      source: 'customer_checkout',
      impressions: 0,
      clicks: 0,
      createdAt: FieldValue.serverTimestamp(),
      createdBy: approvedBy,
      updatedAt: FieldValue.serverTimestamp(),
    });
    campaignId = campaignRef.id;
  }

  await orderRef.set({
    workflowStatus: 'approved',
    selectedBannerUrl: imageUrl,
    approvedAt: FieldValue.serverTimestamp(),
    approvedBy,
    campaignId,
    campaignStartDate: startDate,
    campaignEndDate: endDate,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return { campaignId, startDate, endDate };
}

async function advertisingCustomerReviewAdminProposal(req: Request, res: Response) {
  const { orderId, accessToken, decision, customerMessage } = req.body || {};
  if (!orderId || !accessToken || !['approve', 'reject'].includes(String(decision))) {
    return res.status(400).json({ success: false, error: 'Missing customer review details.' });
  }

  const db = getAdminDb();
  const orderRef = db.collection('advertisingOrders').doc(String(orderId));
  const snapshot = await orderRef.get();
  if (!snapshot.exists) {
    return res.status(404).json({ success: false, error: 'Advertising order not found.' });
  }

  const order = snapshot.data() || {};
  if (order.accessToken !== accessToken) {
    return res.status(403).json({ success: false, error: 'Invalid advertising order access token.' });
  }
  if (order.paymentStatus !== 'paid') {
    return res.status(402).json({ success: false, error: 'Payment is not confirmed.' });
  }
  if (order.workflowStatus !== 'customer_review' || !order.adminProposalUrl) {
    return res.status(400).json({ success: false, error: 'There is no admin proposal waiting for review.' });
  }

  if (decision === 'reject') {
    const note = String(customerMessage || '').trim();
    if (!note) {
      return res.status(400).json({ success: false, error: 'Tell ConnectBoat what you would like changed.' });
    }
    await orderRef.set({
      workflowStatus: 'customer_rejected_admin_proposal',
      customerNote: note.slice(0, 1000),
      customerRespondedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return res.status(200).json({ success: true, workflowStatus: 'customer_rejected_admin_proposal' });
  }

  const published = await publishAdvertisingCampaignFromOrder(
    orderRef,
    order,
    String(order.adminProposalUrl),
    'customer_approved_admin_proposal'
  );

  await orderRef.set({
    customerNote: String(customerMessage || '').trim().slice(0, 1000),
    customerRespondedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return res.status(200).json({
    success: true,
    workflowStatus: 'approved',
    campaignId: published.campaignId,
  });
}

async function advertisingSelectBanner(req: Request, res: Response) {
  const { orderId, accessToken, selectedBannerUrl } = req.body || {};

  if (!orderId || !accessToken || !selectedBannerUrl) {
    return res.status(400).json({ success: false, error: 'Missing banner selection details.' });
  }

  const db = getAdminDb();
  const orderRef = db.collection('advertisingOrders').doc(String(orderId));
  const snapshot = await orderRef.get();

  if (!snapshot.exists) {
    return res.status(404).json({ success: false, error: 'Advertising order not found.' });
  }

  const order = snapshot.data() || {};
  if (order.accessToken !== accessToken) {
    return res.status(403).json({ success: false, error: 'Invalid advertising order access token.' });
  }

  if (order.paymentStatus !== 'paid') {
    return res.status(402).json({ success: false, error: 'Payment is not confirmed.' });
  }

  const generated = Array.isArray(order.generatedBanners) ? order.generatedBanners : [];
  if (!generated.includes(selectedBannerUrl)) {
    return res.status(400).json({ success: false, error: 'Selected banner is not part of this campaign.' });
  }

  await orderRef.set({
    selectedBannerUrl,
    workflowStatus: 'pending_approval',
    submittedForApprovalAt: FieldValue.serverTimestamp(),
    adminNote: '',
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  return res.status(200).json({ success: true });
}


async function marineEventCreateCheckout(req: Request, res: Response) {
  getAdminDb();

  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      error: 'UNAUTHENTICATED',
      errorMessage: 'Authentication is required to pay for an event plan.',
    });
  }

  let decodedToken: any;
  try {
    decodedToken = await getAuth(getApp()).verifyIdToken(match[1]);
  } catch (error) {
    console.warn('[Marine Event Checkout] Invalid Firebase ID token', error);
    return res.status(401).json({
      success: false,
      error: 'INVALID_AUTH_TOKEN',
      errorMessage: 'Your login session is invalid or expired. Please sign in again.',
    });
  }

  const userId = decodedToken.uid;
  const userEmail =
    typeof decodedToken.email === 'string' ? decodedToken.email.trim().toLowerCase() : '';

  const {
    eventId,
    successUrl,
    cancelUrl,
  } = req.body || {};

  if (!eventId || typeof eventId !== 'string') {
    return res.status(400).json({
      success: false,
      error: 'MISSING_EVENT_ID',
      errorMessage: 'A valid Marine Event ID is required.',
    });
  }

  const db = getAdminDb();
  const eventRef = db.collection('marineEvents').doc(eventId);
  const eventSnap = await eventRef.get();

  if (!eventSnap.exists) {
    return res.status(404).json({
      success: false,
      error: 'EVENT_NOT_FOUND',
      errorMessage: 'The Marine Event could not be found.',
    });
  }

  const eventData = eventSnap.data() || {};
  const submittedByUserId = String(eventData.submittedByUserId || '');

  if (submittedByUserId !== userId) {
    return res.status(403).json({
      success: false,
      error: 'EVENT_OWNERSHIP_MISMATCH',
      errorMessage: 'You can only pay for an event submitted by your own account.',
    });
  }

  if (
    eventData.source !== 'public_submission' ||
    eventData.approvalStatus !== 'pending' ||
    eventData.status !== 'draft' ||
    eventData.active !== false
  ) {
    return res.status(409).json({
      success: false,
      error: 'EVENT_NOT_ELIGIBLE_FOR_CHECKOUT',
      errorMessage: 'This event is not in a valid state for payment.',
    });
  }

  const plan = String(eventData.plan || 'standard').toLowerCase();

  if (plan !== 'featured' && plan !== 'premium') {
    return res.status(400).json({
      success: false,
      error: 'EVENT_PLAN_NOT_PAID',
      errorMessage: 'Standard Marine Events do not require Stripe payment.',
    });
  }

  if (eventData.paymentStatus === 'paid') {
    return res.status(409).json({
      success: false,
      error: 'EVENT_ALREADY_PAID',
      errorMessage: 'This event plan has already been paid.',
    });
  }

  const amount = plan === 'premium' ? 19.99 : 9.99;
  const amountCents = Math.round(amount * 100);
  const title = String(eventData.title || 'Marine Event').trim();

  const stripe = getStripe();

  const baseOrigin = req.headers.origin || 'https://connectboat.co.uk';
  const defaultSuccessUrl =
    `${baseOrigin}/create-event?event_payment=success&event_id=${encodeURIComponent(eventId)}&session_id={CHECKOUT_SESSION_ID}`;
  const defaultCancelUrl =
    `${baseOrigin}/create-event?event_payment=cancelled&event_id=${encodeURIComponent(eventId)}`;

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: userEmail || undefined,
    payment_intent_data: userEmail
      ? {
          receipt_email: userEmail,
        }
      : undefined,
    line_items: [
      {
        price_data: {
          currency: 'gbp',
          product_data: {
            name:
              plan === 'premium'
                ? 'ConnectBoat Marine Events — Premium'
                : 'ConnectBoat Marine Events — Featured',
            description:
              plan === 'premium'
                ? `Premium visibility for "${title}" until the event end date`
                : `Featured visibility for "${title}" until the event end date`,
          },
          unit_amount: amountCents,
        },
        quantity: 1,
      },
    ],
    managed_payments: {
      enabled: false,
    } as any,
    metadata: {
      itemType: 'marine_event',
      eventId,
      userId,
      plan,
    },
    success_url: successUrl || defaultSuccessUrl,
    cancel_url: cancelUrl || defaultCancelUrl,
  });

  await eventRef.set(
    {
      paymentStatus: 'pending',
      configuredPlanPrice: amount,
      stripeCheckoutSessionId: session.id,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  return res.status(200).json({
    success: true,
    url: session.url,
    checkoutUrl: session.url,
    sessionId: session.id,
    eventId,
  });
}

export default async function createCheckoutSessionHandler(req: Request, res: Response) {
  if (req.method === 'POST') {
    const advertisingAction = String(req.body?.action || '');

    try {
      if (advertisingAction.startsWith('broker_')) {
        return await brokerHandler(req, res);
      }
      if (advertisingAction === 'listing_save') {
        return await handleListingSave(req, res);
      }
      if (advertisingAction.startsWith('courtesy_credit_')) {
        return await handleCourtesyCredit(req, res);
      }
      if (advertisingAction === 'partner_voucher_validate') {
        return await validatePartnerVoucher(req, res);
      }
      if (advertisingAction === 'marine_event_create_checkout') {
        return await marineEventCreateCheckout(req, res);
      }
      if (advertisingAction === 'advertising_create_checkout') {
        return await advertisingCreateCheckout(req, res);
      }
      if (advertisingAction === 'advertising_get_order') {
        return await advertisingGetOrder(req, res);
      }
      if (advertisingAction === 'advertising_prepare_ready_banner_upload') {
        return await advertisingPrepareReadyBannerUpload(req, res);
      }
      if (advertisingAction === 'advertising_finalize_ready_banner_upload') {
        return await advertisingFinalizeReadyBannerUpload(req, res);
      }
      if (advertisingAction === 'advertising_customer_review_admin_proposal') {
        return await advertisingCustomerReviewAdminProposal(req, res);
      }
      if (advertisingAction === 'advertising_select_banner') {
        return await advertisingSelectBanner(req, res);
      }
    } catch (advertisingError: any) {
      console.error('[Advertising consolidated endpoint]', advertisingError);
      const courtesyErrors: Record<string, string> = {
        COURTESY_CREDIT_ALREADY_AVAILABLE: 'This user already has an available Courtesy Listing Credit.',
        COURTESY_CREDIT_NOT_AVAILABLE: 'No unused Courtesy Listing Credit is available.',
        AD_OWNERSHIP_MISMATCH: 'This listing does not belong to the authenticated user.',
        COURTESY_LISTING_MUST_BE_PENDING: 'Only a Pending listing can use this credit.',
        COURTESY_REQUIRES_PREMIUM: 'The Courtesy Listing Credit can only be used for the Premium plan.',
        COURTESY_CATEGORY_NOT_ELIGIBLE: 'This listing category is not eligible for a Premium Courtesy Listing.',
        COURTESY_MEDIA_BOOST_NOT_INCLUDED: 'Media Boost is a separate paid extra. Turn it off to use the courtesy without Stripe.',
        LISTING_ALREADY_PAID: 'This listing already has confirmed payment data.',
        INVALID_COURTESY_LISTING: 'This is not a valid Pending courtesy listing.',
        COURTESY_CREDIT_LISTING_MISMATCH: 'The courtesy credit is not linked to this listing.',
      };
      const code = advertisingError?.code || String(advertisingError?.message || '');
      return res.status(advertisingError?.statusCode || (courtesyErrors[code] ? 409 : 500)).json({
        success: false,
        error: code || 'ADVERTISING_ACTION_FAILED',
        errorMessage: courtesyErrors[code] || advertisingError?.message || 'Advertising request failed.',
      });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  try {
    const {
      itemType,
      plan,
      country,
      category,
      currency: requestedCurrency,
      adId,
      showcaseData,
      marketplaceListingType,
      mediaBoostEnabled,
      successUrl,
      cancelUrl
    } = req.body || {};

    if (!itemType) {
      return res.status(400).json({ success: false, error: 'Missing required itemType' });
    }

    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      return res.status(400).json({
        success: false,
        error: 'STRIPE_NOT_CONFIGURED',
        errorMessage: 'Stripe Secret Key (STRIPE_SECRET_KEY) is not configured in environment variables.'
      });
    }

    const stripe = getStripe();
    const db = getAdminDb();

    let authenticatedUserId = '';
    let authenticatedUserEmail = '';
    let authenticatedAdData: Record<string, any> | null = null;
    let authenticatedUserData: Record<string, any> | null = null;

    if (itemType === 'ad_listing') {
      const authHeader = req.headers.authorization || '';
      const match = authHeader.match(/^Bearer\s+(.+)$/i);

      if (!match) {
        return res.status(401).json({
          success: false,
          error: 'UNAUTHENTICATED',
          errorMessage: 'Authentication is required to start Stripe Checkout.'
        });
      }

      let decodedToken;
      try {
        decodedToken = await getAuth(getApp()).verifyIdToken(match[1]);
      } catch (authError) {
        console.warn('[Stripe Session] Invalid Firebase ID token', authError);
        return res.status(401).json({
          success: false,
          error: 'INVALID_AUTH_TOKEN',
          errorMessage: 'Your login session is invalid or expired. Please sign in again.'
        });
      }

      authenticatedUserId = decodedToken.uid;
      authenticatedUserEmail =
        typeof decodedToken.email === 'string' ? decodedToken.email.trim().toLowerCase() : '';

      if (!adId || typeof adId !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'MISSING_AD_ID',
          errorMessage: 'A valid listing ID is required for payment.'
        });
      }

      const adSnapshot = await db.collection('ads').doc(adId).get();

      if (!adSnapshot.exists) {
        return res.status(404).json({
          success: false,
          error: 'AD_NOT_FOUND',
          errorMessage: 'The listing could not be found before payment.'
        });
      }

      const adData = adSnapshot.data() || {};
      authenticatedAdData = adData;
      const userSnapshot = await db.collection('users').doc(authenticatedUserId).get();
      authenticatedUserData = userSnapshot.exists ? (userSnapshot.data() || {}) : {};
      const listingSellerId = String(adData.sellerId || '').trim();
      const listingSellerEmail = String(adData.sellerEmail || '').trim().toLowerCase();
      const listingUserEmail = String(adData.userEmail || '').trim().toLowerCase();
      const ownsByUid = listingSellerId === authenticatedUserId;
      const ownsLegacyByEmail = !!authenticatedUserEmail &&
        (listingSellerEmail === authenticatedUserEmail || listingUserEmail === authenticatedUserEmail);

      // Current listings are linked by Firebase UID. Legacy ConnectBoat listings
      // may only contain the account email, so allow that verified ownership path
      // as well. The email comes from the Firebase ID token, never from the browser body.
      if (!ownsByUid && !ownsLegacyByEmail) {
        return res.status(403).json({
          success: false,
          error: 'AD_OWNERSHIP_MISMATCH',
          errorMessage: 'You are not authorised to pay for this listing.'
        });
      }
    }

    // Determine currency: default GBP for UK, EUR for Portugal & rest
    const isUK =
      country === 'Reino Unido' ||
      country === 'United Kingdom' ||
      requestedCurrency?.toLowerCase() === 'gbp';

    const currency = isUK ? 'gbp' : 'eur';
    const currencySymbol = isUK ? '£' : '€';

    // Server-side source of truth for listing plan prices.
    // Never trust a plan price sent by the browser.
    const settingsSnapshot = await db.collection('settings').doc('global').get();
    const settingsData = settingsSnapshot.exists ? settingsSnapshot.data() : {};
    const configuredPlanPrices = settingsData?.planPrices || {};
    const configuredPlanDurations = settingsData?.planDurations || {};

    const standardPrice = getValidConfiguredPrice(configuredPlanPrices.standard, 4.99);
    const featuredPrice = getValidConfiguredPrice(configuredPlanPrices.featured, 7.99);
    const premiumPrice = getValidConfiguredPrice(configuredPlanPrices.premium, 12.99);
    const marketplaceAdditionalPrice = getValidConfiguredPrice(configuredPlanPrices.marketplaceAdditional, 1.99);
    const serviceFeaturedPrice = getValidConfiguredPrice(configuredPlanPrices.serviceFeatured, 7.99);
    const servicePremiumPrice = getValidConfiguredPrice(configuredPlanPrices.servicePremium, 14.99);

    let productName = '';
    let productDescription = '';
    let amountCents = Math.round(standardPrice * 100);

    // Calculate base plan price using the trusted Firestore settings.
    const activePlan = String((itemType === 'ad_listing' ? authenticatedAdData?.plan : plan) || 'standard').toLowerCase();
    const normalizedDurationPlan = activePlan === 'premium' ? 'premium' : activePlan === 'featured' ? 'featured' : 'standard';
    const configuredDurationDays = Number(configuredPlanDurations[normalizedDurationPlan]);
    const savedListingCategory = String(authenticatedAdData?.category || category || '').trim();
    const isPaidBoatListing =
      itemType === 'ad_listing' &&
      (savedListingCategory === 'Boats for Sale' || savedListingCategory === 'Boats for Hire');
    const marketplaceCategories = new Set(['Boat Parts', 'Boat Engines', 'Marine Electronics', 'Trailers', 'Marinas', 'Accessories', 'Wanted']);
    const isMarketplaceListing = itemType === 'ad_listing' && marketplaceCategories.has(savedListingCategory);
    const isServiceListing = itemType === 'ad_listing' && savedListingCategory === 'Boat Services';
    const categoryDurationDays = Number(isServiceListing ? configuredPlanDurations.service : isMarketplaceListing ? configuredPlanDurations.marketplace : NaN);
    const planDurationDays = Number.isFinite(categoryDurationDays) && categoryDurationDays > 0
      ? Math.round(categoryDurationDays)
      : Number.isFinite(configuredDurationDays) && configuredDurationDays > 0 ? Math.round(configuredDurationDays) : 30;
    const isPartnerFundedStandard = (isPaidBoatListing || isMarketplaceListing) &&
      authenticatedAdData?.partnerFundedFreeStandard === true &&
      authenticatedAdData?.promotionSource === 'partner_promotion' &&
      ['standard', 'free'].includes(activePlan);
    const savedImages = Array.isArray(authenticatedAdData?.images) ? authenticatedAdData.images : [];
    const marketplaceFreeBenefitConsumed = authenticatedAdData?.marketplaceFreeBenefitConsumed === true;
    const accountFreeBenefitUsed = authenticatedUserData?.marketplaceFreeListingUsed === true;
    const trustedMarketplaceListingType = isMarketplaceListing
      ? (marketplaceFreeBenefitConsumed ? 'free_first' : (accountFreeBenefitUsed ? 'paid_additional' : ''))
      : '';

    if (isMarketplaceListing && savedImages.length > 3) {
      return res.status(400).json({ success: false, error: 'MARKETPLACE_PHOTO_LIMIT', errorMessage: 'Marketplace listings allow a maximum of 3 photos.' });
    }

    if (isServiceListing) {
      const normalizedServicePlan = activePlan === 'premium' ? 'premium' : (activePlan === 'featured' ? 'featured' : 'standard');
      const maxServicePhotos = normalizedServicePlan === 'premium' ? 10 : normalizedServicePlan === 'featured' ? 6 : 3;
      if (savedImages.length > maxServicePhotos) {
        return res.status(400).json({ success: false, error: 'SERVICE_PHOTO_LIMIT', errorMessage: `Boat Services ${normalizedServicePlan} allows a maximum of ${maxServicePhotos} photos.` });
      }
    }

    if (isPaidBoatListing) {
      const normalizedPlan = activePlan === 'premium' || activePlan === 'national'
        ? 'premium'
        : (['featured', 'local', 'highlight', 'intermediate'].includes(activePlan) ? 'featured' : 'standard');
      const configuredMax = Number(settingsData?.maxImages?.[normalizedPlan]);
      const maxPhotos = Number.isFinite(configuredMax) && configuredMax > 0
        ? configuredMax
        : (normalizedPlan === 'premium' ? 25 : normalizedPlan === 'featured' ? 15 : 8);
      if (savedImages.length > maxPhotos) {
        return res.status(400).json({ success: false, error: 'BOAT_PHOTO_LIMIT', errorMessage: `This plan allows a maximum of ${maxPhotos} photos.` });
      }
    }

    if (isMarketplaceListing) {
      const text = `${String(authenticatedAdData?.title || '')} ${String(authenticatedAdData?.description || '')}`.toLowerCase();
      const explicitBoatOffer = /\bboat\s+(for\s+sale|for\s+hire|for\s+rent)\b/.test(text);
      const vesselWords = /\b(yacht|motorboat|speedboat|sailboat|catamaran|cruiser|narrowboat|houseboat|jet\s*ski|rib)\b/.test(text);
      const offerWords = /\b(for\s+sale|for\s+hire|for\s+rent|selling|charter)\b/.test(text);
      if (savedListingCategory !== 'Wanted' && (explicitBoatOffer || (vesselWords && offerWords))) {
        return res.status(400).json({ success: false, error: 'BOAT_MISCATEGORISED', errorMessage: 'Complete boats or yachts for sale/hire must use Boats for Sale or Boats for Hire.' });
      }
      if (!trustedMarketplaceListingType) {
        return res.status(409).json({ success: false, error: 'MARKETPLACE_BENEFIT_STATE_INVALID', errorMessage: 'Your first Marketplace listing must be registered as the one-time free listing before checkout.' });
      }
      if (marketplaceListingType && String(marketplaceListingType) !== trustedMarketplaceListingType) {
        console.warn('[Stripe Session] Ignoring untrusted Marketplace listing type from browser.');
      }
    }

    if (isServiceListing && !['standard', 'free', 'featured', 'premium'].includes(activePlan)) {
      return res.status(400).json({ success: false, error: 'INVALID_SERVICE_PLAN', errorMessage: 'Invalid Boat Services plan.' });
    }

    if (isServiceListing && activePlan === 'premium') {
      amountCents = Math.round(servicePremiumPrice * 100);
      productName = 'ConnectBoat - Boat Services Premium';
      productDescription = `30-day top priority placement for Boat Services (${currencySymbol}${servicePremiumPrice.toFixed(2)})`;
    } else if (isServiceListing && activePlan === 'featured') {
      amountCents = Math.round(serviceFeaturedPrice * 100);
      productName = 'ConnectBoat - Boat Services Featured';
      productDescription = `30-day priority placement for Boat Services (${currencySymbol}${serviceFeaturedPrice.toFixed(2)})`;
    } else if (isServiceListing) {
      amountCents = 0;
      productName = 'ConnectBoat - Boat Services Basic';
      productDescription = '30-day Basic Boat Services listing (FREE)';
    } else if (activePlan === 'premium') {
      amountCents = Math.round(premiumPrice * 100);
      productName = 'ConnectBoat - Premium Featured Listing';
      productDescription = `30-day top priority exposure & premium badge (${currencySymbol}${premiumPrice.toFixed(2)}) for listing ${adId ? '#' + adId : ''}`.trim();
    } else if (activePlan === 'featured' || activePlan === 'national' || activePlan === 'local') {
      amountCents = Math.round(featuredPrice * 100);
      productName = 'ConnectBoat - Featured Listing';
      productDescription = `30-day homepage highlight & featured badge (${currencySymbol}${featuredPrice.toFixed(2)}) for listing ${adId ? '#' + adId : ''}`.trim();
    } else if (activePlan === 'standard' || activePlan === 'free') {
      amountCents = Math.round(standardPrice * 100);
      productName = 'ConnectBoat - Standard Listing';
      productDescription = `30-day active listing (${currencySymbol}${standardPrice.toFixed(2)}) for listing ${adId ? '#' + adId : ''}`.trim();
    } else if (itemType === 'digital_showcase') {
      amountCents = 899;
      const name = showcaseData?.showcaseName || 'Business Showcase';
      productName = `ConnectBoat - Digital Showcase (${name})`;
      productDescription = `Monthly Digital Showcase subscription (${currencySymbol}8.99/month)`;
    } else {
      amountCents = Math.round(standardPrice * 100);
      productName = 'ConnectBoat - Standard Listing';
      productDescription = `30-day active listing (${currencySymbol}${standardPrice.toFixed(2)})`;
    }

    const brokerState = isPaidBoatListing && amountCents > 0
      ? await getBrokerState(db, authenticatedUserId)
      : null;
    const brokerPrice = brokerState?.profile?.status === 'active'
      ? brokerMoney(amountCents, brokerState.currentDiscount)
      : null;
    const chargedPlanCents = brokerPrice?.finalPriceCents ?? amountCents;
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];

    if (isMarketplaceListing && trustedMarketplaceListingType === 'paid_additional' && !isPartnerFundedStandard) {
      lineItems.push({
        price_data: {
          currency: 'gbp',
          product_data: {
            name: 'ConnectBoat - Additional Marketplace Listing',
            description: `Additional Marketplace listing with up to 3 photos (£${marketplaceAdditionalPrice.toFixed(2)})`,
          },
          unit_amount: Math.round(marketplaceAdditionalPrice * 100),
        },
        quantity: 1,
      });
    } else if (isServiceListing && (activePlan === 'featured' || activePlan === 'premium')) {
      lineItems.push({
        price_data: {
          currency,
          product_data: { name: productName, description: productDescription },
          unit_amount: amountCents,
        },
        quantity: 1,
      });
    } else if (itemType !== 'ad_listing' || (isPaidBoatListing && !isPartnerFundedStandard)) {
      lineItems.push({
        price_data: {
          currency,
          product_data: {
            name: productName,
            description: productDescription,
          },
          unit_amount: chargedPlanCents,
        },
        quantity: 1,
      });
    }

    const hasMediaBoost = itemType === 'ad_listing'
      ? authenticatedAdData?.mediaBoostEnabled === true && authenticatedAdData?.videoPaid !== true
      : !!mediaBoostEnabled;
    if (hasMediaBoost) {
      lineItems.push({
        price_data: {
          currency,
          product_data: {
            name: 'Media Boost — 60-second listing video',
            description: `Optional paid extra (${currencySymbol}2.00) to showcase video on listing`,
          },
          unit_amount: 200,
        },
        quantity: 1,
      });
    }

    if (lineItems.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'NO_PAYMENT_REQUIRED',
        errorMessage: 'This listing category is free and no paid extra was selected.'
      });
    }

    const metadata: Record<string, string> = {
      itemType: String(itemType),
      userId: String(itemType === 'ad_listing' ? authenticatedUserId : ''),
      adId: String(adId || ''),
      plan: String(activePlan),
      country: String(country || ''),
      category: savedListingCategory,
      marketplaceListingType: trustedMarketplaceListingType,
      paymentProductType: isMarketplaceListing
        ? (trustedMarketplaceListingType === 'paid_additional' ? 'marketplace_additional' : 'marketplace_free')
        : (isServiceListing ? 'boat_service_listing' : (isPaidBoatListing ? 'boat_listing' : String(itemType))),
      mediaBoostEnabled: hasMediaBoost ? 'true' : 'false',
      promotionSource: String(authenticatedAdData?.promotionSource || ''),
      partnerCode: String(authenticatedAdData?.partnerCode || ''),
      partnerFundedFreeStandard: isPartnerFundedStandard ? 'true' : 'false',
      planDurationDays: String(planDurationDays),
    };
    const gaContext = {
      clientId: req.body?.analyticsConsent === true ? req.body?.gaClientId : undefined,
      sessionId: req.body?.analyticsConsent === true ? req.body?.gaSessionId : undefined,
    };
    if (req.body?.analyticsConsent === true && isValidGA4Context(gaContext)) {
      const consentApplied = await updateGA4ConsentState(
        db,
        authenticatedUserId,
        true,
        req.body?.analyticsConsentChangedAt
      );
      if (consentApplied) {
      metadata.gaAnalyticsConsent = 'true';
      metadata.gaClientId = gaContext.clientId;
      if (gaContext.sessionId) metadata.gaSessionId = gaContext.sessionId;
      }
    }
    if (brokerPrice && isPaidBoatListing) {
      metadata.brokerId = authenticatedUserId;
      metadata.brokerNormalPriceCents = String(brokerPrice.normalPriceCents);
      metadata.brokerDiscountPercent = String(brokerPrice.discountPercent);
      metadata.brokerDiscountCents = String(brokerPrice.discountCents);
      metadata.brokerFinalPlanCents = String(brokerPrice.finalPriceCents);
      metadata.brokerTier = String(brokerPrice.discountPercent);
    }

    if (showcaseData) {
      try {
        metadata.showcaseDataJson = JSON.stringify(showcaseData);
      } catch (e) {
        console.warn('[Stripe Session] Failed to stringify showcaseData', e);
      }
    }

    const checkoutEmail =
      itemType === 'ad_listing' ? authenticatedUserEmail : '';

    const isValidEmail =
      checkoutEmail &&
      typeof checkoutEmail === 'string' &&
      checkoutEmail.includes('@');

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: isValidEmail ? checkoutEmail : undefined,
      payment_intent_data: isValidEmail
        ? {
            receipt_email: checkoutEmail,
          }
        : undefined,
      line_items: lineItems,
      managed_payments: {
        enabled: false,
      } as any,
      metadata,
      success_url:
        successUrl ||
        `${req.headers.origin || 'http://localhost:3000'}?stripe_success=true&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:
        cancelUrl ||
        `${req.headers.origin || 'http://localhost:3000'}?stripe_cancel=true`,
    });

    return res.status(200).json({
      success: true,
      url: session.url,
      sessionId: session.id,
    });
  } catch (err: any) {
    console.error('[Stripe create-checkout-session Error]:', err);
    return res.status(500).json({
      success: false,
      error: 'STRIPE_ERROR',
      errorMessage: err.message || 'Error creating Stripe checkout session'
    });
  }
}

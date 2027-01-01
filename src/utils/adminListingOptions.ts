import {
  addPlanDuration,
  getPlanDurationDays,
  normalizeListingPlan,
  type PlanDurationSettings,
} from './planDuration.js';

export interface AdminListingCreationOptions {
  enableOwnerClaim: boolean;
  priceOnRequest: boolean;
  automaticallyApproveListing: boolean;
}

export const DEFAULT_ADMIN_LISTING_CREATION_OPTIONS: AdminListingCreationOptions = {
  enableOwnerClaim: false,
  priceOnRequest: false,
  automaticallyApproveListing: false,
};

/**
 * Browser-supplied intent fields. They are never stored on the listing: the
 * server verifies that the signed-in user is an administrator and only then
 * translates them into the canonical listing fields below.
 */
export const ADMIN_LISTING_CREATION_OPTION_FIELDS = [
  'adminEnableOwnerClaim',
  'adminPriceOnRequest',
  'adminAutomaticallyApproveListing',
] as const;

/**
 * Canonical fields owned by Manage Listings / the server. A browser payload
 * must never be able to set them directly, whether the listing is new or an
 * existing listing being saved again before checkout.
 */
export const ADMIN_CONTROLLED_LISTING_FIELDS = [
  'isClaimableBusiness',
  'claimStatus',
  'claimedBy',
  'claimedAt',
  'businessViews',
  'invitationStatus',
  'invitationSentAt',
  'invitationLastMessage',
  'invitationCount',
  'invitationMilestonesSent',
  'listingMode',
  'priceOnRequest',
  'priceOnApplication',
  'adminCreatedStandardListing',
] as const;

const STANDARD_BOAT_LISTING_CATEGORIES = new Set(['Boats for Sale', 'Boats for Hire']);

/**
 * Server-owned marker for a Standard boat listing created by an
 * administrator and left pending. Manage Listings uses it to start the
 * configured Standard duration when the listing is manually approved,
 * instead of leaving an unpaid administrative listing without an expiry.
 * It is stripped from every browser payload and only written by the server
 * after administrator verification.
 */
export function isAdminCreatedStandardBoatListing(data: Record<string, any> | null | undefined): boolean {
  return Boolean(
    data?.adminCreatedStandardListing === true &&
    STANDARD_BOAT_LISTING_CATEGORIES.has(String(data?.category || '')) &&
    normalizeListingPlan(data?.plan) === 'standard',
  );
}

export function readAdminListingCreationOptions(
  data: Record<string, unknown> | null | undefined,
): AdminListingCreationOptions {
  return {
    enableOwnerClaim: data?.adminEnableOwnerClaim === true,
    priceOnRequest: data?.adminPriceOnRequest === true,
    automaticallyApproveListing: data?.adminAutomaticallyApproveListing === true,
  };
}

export function hasAdminListingCreationOptionIntent(
  data: Record<string, unknown> | null | undefined,
): boolean {
  return ADMIN_LISTING_CREATION_OPTION_FIELDS.some((field) => field in (data || {}));
}

/** The exact fields Manage Listings writes for “Make Claimable”. */
export function buildOwnerClaimFields(existing?: Record<string, any> | null) {
  return {
    isClaimableBusiness: true,
    claimStatus: 'unclaimed' as const,
    businessViews: existing?.businessViews !== undefined ? existing.businessViews : 0,
    invitationStatus: existing?.invitationStatus !== undefined ? existing.invitationStatus : 'not_sent',
    invitationCount: existing?.invitationCount !== undefined ? existing.invitationCount : 0,
  };
}

/** The exact fields Manage Listings writes for “Remove Claim”. */
export function buildRemoveOwnerClaimFields() {
  return {
    isClaimableBusiness: false,
    claimStatus: null,
  };
}

/** The exact field Manage Listings writes for its Price on Request toggle. */
export function buildPriceOnRequestFields(value: boolean) {
  return { priceOnRequest: Boolean(value) };
}

/**
 * A claimable listing must not expose a direct route to the seller before the
 * owner claims it. This mirrors the contact clearing already used for
 * external-source listings, and also removes the creating administrator's
 * account email from the publicly readable listing document.
 */
export function buildNoDirectContactFields() {
  return {
    sellerPhone: '',
    sellerEmail: '',
    userEmail: '',
    contactWhatsapp: '',
    contactPhone: '',
    contactEmail: '',
    showWhatsapp: false,
    showPhone: false,
    showEmail: false,
    showEnquiry: false,
    useProfilePhone: false,
  };
}

interface ListingApprovalActivationInput {
  settings?: PlanDurationSettings | null;
  plan?: unknown;
  category?: string;
  explicitDurationDays?: unknown;
  isPermanentFeatured?: boolean;
  now?: Date;
  timestamp?: () => unknown;
}

/**
 * Activation fields written when Manage Listings approves a paid or
 * voucher-funded pending listing: the plan duration starts at approval and
 * Featured/Premium become featured for that same period.
 */
export function buildListingApprovalActivationFields({
  settings,
  plan,
  category,
  explicitDurationDays,
  isPermanentFeatured = false,
  now = new Date(),
  timestamp = () => now,
}: ListingApprovalActivationInput) {
  const normalizedPlan = normalizeListingPlan(plan);
  const isFeaturedPlan = normalizedPlan === 'featured' || normalizedPlan === 'premium';
  const durationDays = getPlanDurationDays(settings, normalizedPlan, category, explicitDurationDays);
  const expiresAt = addPlanDuration(now, durationDays);
  const permanentFeaturedUntil = new Date(now);
  permanentFeaturedUntil.setFullYear(permanentFeaturedUntil.getFullYear() + 100);

  return {
    awaitingAdminActivation: false,
    awaitingAdminApproval: false,
    adStatus: 'active',
    activatedAt: timestamp(),
    expirationDate: expiresAt,
    featuredUntil: isPermanentFeatured ? permanentFeaturedUntil : expiresAt,
    featuredActivatedAt: timestamp(),
    isFeatured: isPermanentFeatured || isFeaturedPlan,
    featuredLevel: normalizedPlan === 'premium'
      ? 'premium'
      : normalizedPlan === 'featured'
        ? 'featured'
        : 'standard',
    planType: normalizedPlan,
    planStartedAt: timestamp(),
    planExpiresAt: isPermanentFeatured ? permanentFeaturedUntil : expiresAt,
  };
}

interface ApplyAdminListingCreationOptionsInput {
  isAdministrator: boolean;
  isNewListing: boolean;
  settings?: PlanDurationSettings | null;
  explicitDurationDays?: unknown;
  now?: Date;
  timestamp?: () => unknown;
}

/**
 * Applies the three administrator-only creation options to a new listing.
 *
 * Safety properties, all enforced here rather than trusted from the browser:
 * - intent and canonical admin-controlled fields are always removed first;
 * - nothing is applied for a non-administrator;
 * - nothing is applied to an existing listing (its stored fields are left to
 *   the merge write, exactly as before);
 * - unchecked options leave the listing in its current default state
 *   (not claimable, numeric price, pending moderation).
 */
export function applyAdminListingCreationOptions(
  incomingData: Record<string, any>,
  options: AdminListingCreationOptions,
  {
    isAdministrator,
    isNewListing,
    settings,
    explicitDurationDays,
    now = new Date(),
    timestamp,
  }: ApplyAdminListingCreationOptionsInput,
): Record<string, any> {
  const adData = { ...incomingData };

  for (const field of ADMIN_LISTING_CREATION_OPTION_FIELDS) delete adData[field];
  for (const field of ADMIN_CONTROLLED_LISTING_FIELDS) delete adData[field];

  if (!isAdministrator || !isNewListing) return adData;

  if (options.enableOwnerClaim) {
    Object.assign(adData, buildOwnerClaimFields(), buildNoDirectContactFields());
  }

  if (options.priceOnRequest) {
    Object.assign(adData, buildPriceOnRequestFields(true));
  }

  if (
    !options.automaticallyApproveListing &&
    STANDARD_BOAT_LISTING_CATEGORIES.has(String(adData.category || '')) &&
    normalizeListingPlan(adData.plan) === 'standard'
  ) {
    adData.adminCreatedStandardListing = true;
  }

  if (options.automaticallyApproveListing) {
    adData.status = 'approved';
    Object.assign(adData, buildListingApprovalActivationFields({
      settings,
      plan: adData.plan,
      category: adData.category,
      explicitDurationDays,
      isPermanentFeatured: adData.isPermanentFeatured === true,
      now,
      timestamp,
    }));
  } else {
    adData.status = 'pending';
  }

  return adData;
}

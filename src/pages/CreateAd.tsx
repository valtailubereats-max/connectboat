import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { getAnalyticsConsentTimestamp, getGA4ClientContext, hasAnalyticsConsent, sendGA4Event } from '../utils/analytics';
import { sendGA4SignUpOnce, sendGoogleAdsSignupConversion, sendMetaCompleteRegistration } from '../utils/analytics';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, updateProfile } from 'firebase/auth';
import { doc, getDoc, getDocFromServer, setDoc, updateDoc, collection, serverTimestamp, getDocs, query, where } from 'firebase/firestore';
import { ref, uploadBytes, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import { auth, db, storage, handleFirestoreError, OperationType, getDocWithCacheFallback, withTimeout } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useSettings } from '../context/SettingsContext';
import { addPlanDuration, getPlanDurationDays } from '../utils/planDuration';
import { clearHomeCache } from '../utils/cache';
import { sendEmailGeneric } from '../utils/emailService';
import { CITIES, Ad, MarketplaceSettings, PORTUGAL_CITIES, UK_CITIES, UK_REGIONS, CITIES_BY_REGION, getRegionForCity, BOAT_TYPES, BOAT_CONDITIONS, BOAT_FUEL_TYPES, BOAT_HULL_MATERIALS, PRICING_UNITS } from '../types';
import { SearchableCitySelect } from '../components/SearchableCitySelect';
import { motion, AnimatePresence } from 'motion/react';
import { Image as ImageIcon, Tag, MapPin, Euro, FileText, ChevronLeft, ChevronRight, Upload, X, Plus, RefreshCcw, Link, ExternalLink, Mail, Phone, MessageCircle, AlertCircle, Check, Camera, Anchor, Compass, Gauge, ShieldCheck, Ruler, Fuel, Sparkles, CreditCard } from 'lucide-react';
import { compressImage } from '../lib/imageUtils';
import { EditAdServerVerificationError, loadServerConfirmedEditableAd, type ServerAdSnapshot } from '../utils/editAdAccess';
import { normalizeDescription } from '../utils/textFormatter';
import { parsePrice, formatPrice } from '../utils';
import { getSourceSiteFromUrl, getSupportedMarketplace, getSupportedMarketplacesMessage } from '../utils/marketplaces';
import { normalizeAndLimitImages, sanitizeFirestorePayload } from '../utils/adSanitizer';
import { getCardFramingStyle, getAdFraming, logFramingDiagnostic } from '../utils/imageFraming';
import { evaluateListingDuplicates, DuplicateCheckResult } from '../utils/duplicateDetector';
import { saveCustomCity } from '../utils/locationService';
import { brokerRequest } from '../utils/brokers';
import { shouldNotifyPendingModeration } from '../utils/pendingModeration';
import {
  DEFAULT_ADMIN_LISTING_CREATION_OPTIONS,
  type AdminListingCreationOptions,
} from '../utils/adminListingOptions';
import {
  prepareAdPayloadForClientWrite,
  prepareAdPayloadForTransport,
} from '../utils/adTimestampPersistence';

const PAID_BOAT_LISTING_CATEGORIES = new Set(['Boats for Sale', 'Boats for Hire']);
const MARKETPLACE_LISTING_CATEGORIES = new Set(['Boat Parts', 'Boat Engines', 'Marine Electronics', 'Trailers', 'Marinas', 'Accessories', 'Wanted']);
const SERVICE_LISTING_CATEGORY = 'Boat Services';

type ContactCountryOption = {
  iso: string;
  name: string;
  dialCode: string;
};

const CONTACT_COUNTRIES: ContactCountryOption[] = [
  { iso: 'GB', name: 'United Kingdom', dialCode: '+44' },
  { iso: 'IE', name: 'Ireland', dialCode: '+353' },
  { iso: 'PT', name: 'Portugal', dialCode: '+351' },
  { iso: 'BR', name: 'Brazil', dialCode: '+55' },
  { iso: 'IT', name: 'Italy', dialCode: '+39' },
  { iso: 'ES', name: 'Spain', dialCode: '+34' },
  { iso: 'FR', name: 'France', dialCode: '+33' },
  { iso: 'DE', name: 'Germany', dialCode: '+49' },
  { iso: 'NL', name: 'Netherlands', dialCode: '+31' },
  { iso: 'BE', name: 'Belgium', dialCode: '+32' },
  { iso: 'LU', name: 'Luxembourg', dialCode: '+352' },
  { iso: 'CH', name: 'Switzerland', dialCode: '+41' },
  { iso: 'AT', name: 'Austria', dialCode: '+43' },
  { iso: 'DK', name: 'Denmark', dialCode: '+45' },
  { iso: 'SE', name: 'Sweden', dialCode: '+46' },
  { iso: 'NO', name: 'Norway', dialCode: '+47' },
  { iso: 'FI', name: 'Finland', dialCode: '+358' },
  { iso: 'IS', name: 'Iceland', dialCode: '+354' },
  { iso: 'PL', name: 'Poland', dialCode: '+48' },
  { iso: 'CZ', name: 'Czech Republic', dialCode: '+420' },
  { iso: 'SK', name: 'Slovakia', dialCode: '+421' },
  { iso: 'HU', name: 'Hungary', dialCode: '+36' },
  { iso: 'RO', name: 'Romania', dialCode: '+40' },
  { iso: 'BG', name: 'Bulgaria', dialCode: '+359' },
  { iso: 'GR', name: 'Greece', dialCode: '+30' },
  { iso: 'HR', name: 'Croatia', dialCode: '+385' },
  { iso: 'SI', name: 'Slovenia', dialCode: '+386' },
  { iso: 'RS', name: 'Serbia', dialCode: '+381' },
  { iso: 'BA', name: 'Bosnia & Herzegovina', dialCode: '+387' },
  { iso: 'ME', name: 'Montenegro', dialCode: '+382' },
  { iso: 'MK', name: 'North Macedonia', dialCode: '+389' },
  { iso: 'AL', name: 'Albania', dialCode: '+355' },
  { iso: 'EE', name: 'Estonia', dialCode: '+372' },
  { iso: 'LV', name: 'Latvia', dialCode: '+371' },
  { iso: 'LT', name: 'Lithuania', dialCode: '+370' },
  { iso: 'CY', name: 'Cyprus', dialCode: '+357' },
  { iso: 'MT', name: 'Malta', dialCode: '+356' },
  { iso: 'TR', name: 'Turkey', dialCode: '+90' },
  { iso: 'UA', name: 'Ukraine', dialCode: '+380' },
  { iso: 'MD', name: 'Moldova', dialCode: '+373' },
  { iso: 'GE', name: 'Georgia', dialCode: '+995' },
  { iso: 'US', name: 'United States', dialCode: '+1' },
  { iso: 'CA', name: 'Canada', dialCode: '+1' },
  { iso: 'MX', name: 'Mexico', dialCode: '+52' },
  { iso: 'AR', name: 'Argentina', dialCode: '+54' },
  { iso: 'CL', name: 'Chile', dialCode: '+56' },
  { iso: 'CO', name: 'Colombia', dialCode: '+57' },
  { iso: 'PE', name: 'Peru', dialCode: '+51' },
  { iso: 'UY', name: 'Uruguay', dialCode: '+598' },
  { iso: 'PY', name: 'Paraguay', dialCode: '+595' },
  { iso: 'BO', name: 'Bolivia', dialCode: '+591' },
  { iso: 'EC', name: 'Ecuador', dialCode: '+593' },
  { iso: 'VE', name: 'Venezuela', dialCode: '+58' },
  { iso: 'AU', name: 'Australia', dialCode: '+61' },
  { iso: 'NZ', name: 'New Zealand', dialCode: '+64' },
  { iso: 'ZA', name: 'South Africa', dialCode: '+27' },
  { iso: 'AE', name: 'United Arab Emirates', dialCode: '+971' },
  { iso: 'SA', name: 'Saudi Arabia', dialCode: '+966' },
  { iso: 'QA', name: 'Qatar', dialCode: '+974' },
  { iso: 'KW', name: 'Kuwait', dialCode: '+965' },
  { iso: 'BH', name: 'Bahrain', dialCode: '+973' },
  { iso: 'OM', name: 'Oman', dialCode: '+968' },
  { iso: 'IL', name: 'Israel', dialCode: '+972' },
  { iso: 'IN', name: 'India', dialCode: '+91' },
  { iso: 'PK', name: 'Pakistan', dialCode: '+92' },
  { iso: 'BD', name: 'Bangladesh', dialCode: '+880' },
  { iso: 'LK', name: 'Sri Lanka', dialCode: '+94' },
  { iso: 'CN', name: 'China', dialCode: '+86' },
  { iso: 'HK', name: 'Hong Kong', dialCode: '+852' },
  { iso: 'SG', name: 'Singapore', dialCode: '+65' },
  { iso: 'MY', name: 'Malaysia', dialCode: '+60' },
  { iso: 'TH', name: 'Thailand', dialCode: '+66' },
  { iso: 'ID', name: 'Indonesia', dialCode: '+62' },
  { iso: 'PH', name: 'Philippines', dialCode: '+63' },
  { iso: 'JP', name: 'Japan', dialCode: '+81' },
  { iso: 'KR', name: 'South Korea', dialCode: '+82' },
];

const countryFlag = (iso: string) =>
  iso
    .toUpperCase()
    .replace(/./g, char => String.fromCodePoint(127397 + char.charCodeAt(0)));

const getContactCountry = (iso: string) =>
  CONTACT_COUNTRIES.find(country => country.iso === iso) || CONTACT_COUNTRIES[0];

const splitContactNumber = (rawValue?: string, fallbackIso = 'GB') => {
  const raw = (rawValue || '').trim();
  if (!raw) return { countryIso: fallbackIso, localNumber: '' };

  if (raw.startsWith('+')) {
    const compact = raw.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
    const match = [...CONTACT_COUNTRIES]
      .sort((a, b) => b.dialCode.length - a.dialCode.length)
      .find(country => compact.startsWith(country.dialCode));

    if (match) {
      return {
        countryIso: match.iso,
        localNumber: compact.slice(match.dialCode.length),
      };
    }
  }

  return { countryIso: fallbackIso, localNumber: raw };
};

const buildInternationalContactNumber = (countryIso: string, localNumber?: string) => {
  const raw = (localNumber || '').trim();
  if (!raw) return '';

  // Keep pasted international numbers, correcting the invalid UK +440 prefix.
  if (raw.startsWith('+')) {
    const internationalNumber = raw.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
    return internationalNumber.replace(/^\+440/, '+44');
  }

  const country = getContactCountry(countryIso);
  const localDigits = raw.replace(/\D/g, '');
  const internationalDigits = country.iso === 'GB'
    ? localDigits.replace(/^0/, '')
    : localDigits;

  return internationalDigits ? `${country.dialCode}${internationalDigits}` : '';
};


const normalizeExternalListingUrl = (value?: string | null): string => {
  const raw = (value || '').trim();
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
};

const isMarketplaceListingCategory = (category?: string): boolean =>
  MARKETPLACE_LISTING_CATEGORIES.has((category || '').trim());

const looksLikeBoatSaleOrHire = (category: string, title: string, description: string): boolean => {
  if (category === 'Wanted') return false;
  const text = `${title || ''} ${description || ''}`.toLowerCase();
  const explicitBoatOffer = /\bboat\s+(for\s+sale|for\s+hire|for\s+rent)\b/.test(text);
  const vesselWords = /\b(yacht|motorboat|speedboat|sailboat|catamaran|cruiser|narrowboat|houseboat|jet\s*ski|rib)\b/.test(text);
  const offerWords = /\b(for\s+sale|for\s+hire|for\s+rent|selling|charter)\b/.test(text);
  return explicitBoatOffer || (vesselWords && offerWords);
};

const isPaidBoatListingCategory = (category?: string): boolean =>
  PAID_BOAT_LISTING_CATEGORIES.has((category || '').trim());

const isBoatServiceCategory = (category?: string): boolean =>
  (category || '').trim() === SERVICE_LISTING_CATEGORY;

const isTieredListingCategory = (category?: string): boolean =>
  isPaidBoatListingCategory(category) || isBoatServiceCategory(category);

const formatDateInputValue = (value: any): string => {
  if (!value) return '';
  const date = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const addCalendarDaysFromToday = (days: number): string => {
  const today = new Date();
  const target = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  target.setDate(target.getDate() + days);
  return formatDateInputValue(target);
};

const parseDateInputAtEndOfDay = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 999);
  return Number.isNaN(date.getTime()) ? null : date;
};

const CreateAd = () => {
  const { categories, settings: globalSettings } = useSettings();
  const { id } = useParams();
  const { user, profile, isAdmin, isModerator, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [accountName, setAccountName] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [accountPassword, setAccountPassword] = useState('');
  const [acceptedAccountTerms, setAcceptedAccountTerms] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [accountSuccess, setAccountSuccess] = useState('');
  const stagedImagesRef = useRef<Array<{ preview: string; file: File }>>([]);
  const uploadedGuestImagesRef = useRef(new Map<string, string>());
  const [fetching, setFetching] = useState(false);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [originalAd, setOriginalAd] = useState<Ad | null>(null);
  const [administrativeExpirationDate, setAdministrativeExpirationDate] = useState('');
  const [brokerDiscount, setBrokerDiscount] = useState(0);
  const [partnerVoucherCode, setPartnerVoucherCode] = useState(() => (new URLSearchParams(location.search).get('voucher') || '').toUpperCase());
  const [partnerVoucher, setPartnerVoucher] = useState<{ partnerCode: string; partnerName: string } | null>(null);
  const [partnerVoucherError, setPartnerVoucherError] = useState('');
  const [validatingPartnerVoucher, setValidatingPartnerVoucher] = useState(false);
  const [courtesyCredit, setCourtesyCredit] = useState<any>(null);
  // Administrator-only creation options. All three start unticked, are only
  // shown for a new listing, and are re-verified by the server on save:
  // moderators and normal users never see or benefit from them.
  const isAdministrator = isAdmin || profile?.role === 'admin';
  const [adminListingOptions, setAdminListingOptions] = useState<AdminListingCreationOptions>({
    ...DEFAULT_ADMIN_LISTING_CREATION_OPTIONS,
  });
  const isOwnerClaimCreation = !id && isAdministrator && adminListingOptions.enableOwnerClaim;
  // Prospect preset (Manage Listings "+ Create Prospect Listing"): applied
  // once, only for administrators, and every preset stays editable.
  const isProspectPreset = !id && new URLSearchParams(location.search).get('prospect') === '1';
  const prospectPresetAppliedRef = useRef(false);
  useEffect(() => {
    if (!user) return;
    brokerRequest('status').then(result => {
      setBrokerDiscount(result.profile?.status === 'active' ? Number(result.currentDiscount || 0) : 0);
    }).catch(() => setBrokerDiscount(0));
  }, [user?.uid]);

  const validatePartnerVoucher = async () => {
    if (!user || !partnerVoucherCode.trim()) return;
    setValidatingPartnerVoucher(true);
    setPartnerVoucherError('');
    try {
      const idToken = await user.getIdToken();
      const response = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          action: 'partner_voucher_validate',
          partnerCode: partnerVoucherCode,
          category: formData.category,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) throw new Error(result.errorMessage || 'Invalid partner voucher.');
      setPartnerVoucher({ partnerCode: result.partnerCode, partnerName: result.partnerName });
      setPartnerVoucherCode(result.partnerCode);
    } catch (error: any) {
      setPartnerVoucher(null);
      setPartnerVoucherError(error?.message || 'Invalid partner voucher.');
    } finally {
      setValidatingPartnerVoucher(false);
    }
  };

  const autoVoucherTriedRef = useRef('');
  useEffect(() => {
    const code = partnerVoucherCode.trim().toUpperCase();
    if (!user || !code || partnerVoucher || validatingPartnerVoucher) return;
    if (autoVoucherTriedRef.current === code) return;
    autoVoucherTriedRef.current = code;
    validatePartnerVoucher();
  }, [user?.uid, partnerVoucherCode, partnerVoucher]);

  const [soldStatusUpdating, setSoldStatusUpdating] = useState(false);

  const isEditLocked = useMemo(() => {
    if (!id || !originalAd || !originalAd.isFeatured) return false;
    
    let activatedAt: Date;
    if (originalAd.featuredActivatedAt) {
      activatedAt = originalAd.featuredActivatedAt.seconds
        ? originalAd.featuredActivatedAt.toDate()
        : new Date(originalAd.featuredActivatedAt);
    } else {
      const timeRef = originalAd.createdAt || originalAd.updatedAt || Date.now();
      activatedAt = timeRef.seconds ? timeRef.toDate() : new Date(timeRef);
    }

    const hoursPassed = (Date.now() - activatedAt.getTime()) / (1000 * 60 * 60);
    return hoursPassed > 24;
  }, [originalAd, id]);

  const [importUrl, setImportUrl] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorFieldId, setFormErrorFieldId] = useState<string | null>(null);
  const [duplicateWarning, setDuplicateWarning] = useState<{
    show: boolean;
    level: 'confirmed' | 'possible';
    reason: string;
    explanationDetails?: string;
    matchedFields: string[];
    matchedAdId?: string;
    matchedAdTitle?: string;
    adData: any;
    adId: string;
    score: number;
  } | null>(null);

  const showValidationError = (message: string, fieldId?: string) => {
    console.error('[CreateAd Validation Error]', message, fieldId ? `(Field ID: ${fieldId})` : '');
    setFormError(message);
    setFormErrorFieldId(fieldId || null);
    setLoading(false);

  };

  const navigateToValidationError = (fieldId: string | null = formErrorFieldId) => {
    if (!fieldId) {
      const banner = document.getElementById('form-error-banner');
      if (banner) {
        window.scrollTo({
          top: Math.max(0, banner.getBoundingClientRect().top + window.scrollY - 104),
          behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
      }
      return;
    }

    const stepOneFields = new Set([
      'txt-ad-title', 'txt-description', 'listing-category', 'city-location-section',
      'contact-options-section', 'txt-contact-whatsapp', 'txt-contact-phone',
      'txt-contact-email', 'sec-images-upload', 'media-boost-section',
    ]);
    const targetStep: 1 | 2 = stepOneFields.has(fieldId) ? 1 : 2;
    setCurrentStep(targetStep);

    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const target = document.getElementById(fieldId);
        if (!target) return;

        target.closest('details:not([open])')?.setAttribute('open', '');
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const targetTop = target.getBoundingClientRect().top + window.scrollY - 104;
        window.scrollTo({ top: Math.max(0, targetTop), behavior: reducedMotion ? 'auto' : 'smooth' });

        if (!target.matches('input, textarea, select, button, [tabindex]')) {
          target.setAttribute('tabindex', '-1');
        }
        (target as HTMLElement).focus({ preventScroll: true });
        target.classList.remove('validation-error-highlight');
        window.requestAnimationFrame(() => target.classList.add('validation-error-highlight'));
        window.setTimeout(() => target.classList.remove('validation-error-highlight'), 3000);
      });
    });
  };

  const prefill = location.state?.prefill;
  const urlCategory = new URLSearchParams(location.search).get('category');
  const initialWhatsappContact = splitContactNumber(prefill?.contactWhatsapp || prefill?.sellerPhone || '', 'GB');
  const initialPhoneContact = splitContactNumber(prefill?.contactPhone || '', 'GB');

  useEffect(() => () => {
    stagedImagesRef.current.forEach(({ preview }) => URL.revokeObjectURL(preview));
  }, []);

  useEffect(() => {
    if (!user || id || isAdmin || isModerator) {
      setCourtesyCredit(null);
      return;
    }
    let active = true;
    user.getIdToken().then(idToken => fetch('/api/stripe/create-checkout-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ action: 'courtesy_credit_get' }),
    })).then(async response => {
      const result = await response.json().catch(() => ({}));
      if (active && response.ok && result?.credit?.status === 'available') setCourtesyCredit(result.credit);
    }).catch(error => console.warn('[Courtesy Credit] Availability check failed:', error));
    return () => { active = false; };
  }, [user?.uid, id, isAdmin, isModerator]);

  const [whatsappCountryIso, setWhatsappCountryIso] = useState(initialWhatsappContact.countryIso);
  const [phoneCountryIso, setPhoneCountryIso] = useState(initialPhoneContact.countryIso);

  const [formData, setFormData] = useState({
    title: prefill?.title || '',
    description: prefill?.description || '',
    price: prefill?.price !== undefined && prefill?.price !== null ? (typeof prefill.price === 'number' ? formatPrice(prefill.price) : prefill.price.toString()) : '',
    currency: 'GBP',
    priceOnApplication: false,
    priceRequiresReview: false,
    locationRequiresReview: false,
    images: [] as string[],
    city: prefill?.city || 'Southampton',
    region: prefill?.region || (prefill?.city ? getRegionForCity(prefill.city) : 'England'),
    country: 'United Kingdom',
    category: urlCategory || prefill?.category || categories[0] || 'Outros',
    plan: 'standard' as 'standard' | 'free' | 'local' | 'national' | 'highlight' | 'featured' | 'premium',
    duration: 30, // Default for standard
    contactEmail: prefill?.contactEmail || '',
    contactWhatsapp: initialWhatsappContact.localNumber,
    contactPhone: initialPhoneContact.localNumber,
    showWhatsapp: prefill?.showWhatsapp !== undefined ? !!prefill.showWhatsapp : true,
    showPhone: prefill?.showPhone !== undefined ? !!prefill.showPhone : false,
    showEmail: prefill?.showEmail !== undefined ? !!prefill.showEmail : false,
    showEnquiry: prefill?.showEnquiry !== undefined ? !!prefill.showEnquiry : false,
    externalUrl: '',
    moreInfoUrl: '',
    sellerPhone: prefill?.sellerPhone || '',
    sourceUrl: prefill?.sourceUrl || '',
    listingMode: 'external' as 'external' | 'claimable',
    salary: '',
    contractType: '',
    workSchedule: '',
    companyName: '',
    experienceRequired: '',
    useProfilePhone: true,
    isPermanentFeatured: false,
    listingType: 'normal' as 'normal' | 'informativo',
    targetUrl: '',
    serviceCoverage: prefill?.serviceCoverage || 'city',
    // Rental fields
    listingIntent: (prefill?.listingIntent || (urlCategory === 'Boats for Hire' ? 'hire' : 'sale')) as 'sale' | 'hire',
    pricingUnit: prefill?.pricingUnit || 'Per Day',
    rentalPrice: prefill?.rentalPrice ? prefill.rentalPrice.toString() : '',
    departureLocation: prefill?.departureLocation || '',
    passengerCapacity: prefill?.passengerCapacity || '',
    skipperIncluded: prefill?.skipperIncluded || 'No',
    fuelIncluded: prefill?.fuelIncluded || 'No',
    minimumHireDuration: prefill?.minimumHireDuration || '',
    securityDeposit: prefill?.securityDeposit ? prefill.securityDeposit.toString() : '',
    availableEquipment: prefill?.availableEquipment || '',
    rentalRules: prefill?.rentalRules || '',
    availabilityNotes: prefill?.availabilityNotes || '',
    // Boating fields (Phase 4)
    boatType: prefill?.boatType || '',
    manufacturer: prefill?.manufacturer || '',
    model: prefill?.model || '',
    year: prefill?.year ? prefill.year.toString() : '',
    condition: prefill?.condition || '',
    length: prefill?.length || '',
    beam: prefill?.beam || '',
    draft: prefill?.draft || '',
    fuelType: prefill?.fuelType || '',
    engineBrand: prefill?.engineBrand || '',
    horsepower: prefill?.horsepower || '',
    engineHours: prefill?.engineHours || '',
    cabins: prefill?.cabins || '',
    berths: prefill?.berths || '',
    bathrooms: prefill?.bathrooms || '',
    hullMaterial: prefill?.hullMaterial || '',
    trailerIncluded: prefill?.trailerIncluded || '',
    vatPaid: prefill?.vatPaid || '',
    ceCertified: prefill?.ceCertified || '',
    // Media Boost fields
    mediaBoostEnabled: false,
    videoUrl: null as string | null,
    videoStoragePath: null as string | null,
    tempVideoPath: null as string | null,
    tempVideoUrl: null as string | null,
    videoDurationSeconds: null as number | null,
    videoFileSize: null as number | null,
    videoMimeType: null as string | null,
    videoPaid: false,
    externalPromotionConsent: false
  });

  useEffect(() => {
    if (!isProspectPreset || !isAdministrator || prospectPresetAppliedRef.current) return;
    prospectPresetAppliedRef.current = true;
    setAdminListingOptions({
      enableOwnerClaim: true,
      priceOnRequest: true,
      automaticallyApproveListing: true,
    });
    setFormData(prev => ({
      ...prev,
      plan: 'standard',
      showWhatsapp: false,
      showPhone: false,
      showEmail: false,
      showEnquiry: false,
      useProfilePhone: false,
      externalPromotionConsent: false,
    }));
  }, [isProspectPreset, isAdministrator]);

  useEffect(() => {
    setPartnerVoucher(null);
    setPartnerVoucherError('');
  }, [formData.category]);


  const isStaffForExternalListing = isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator';

  const externalOriginalUrl = useMemo(() => {
    if (!isStaffForExternalListing) return '';
    const importedSourceUrl = normalizeExternalListingUrl(formData.sourceUrl);
    const adminExternalUrl = normalizeExternalListingUrl(formData.moreInfoUrl);
    return importedSourceUrl || adminExternalUrl;
  }, [isStaffForExternalListing, formData.sourceUrl, formData.moreInfoUrl]);

  const isExternalSourceListing = !!externalOriginalUrl;

  useEffect(() => {
    if (!isExternalSourceListing) return;

    setFormData(prev => {
      const alreadyClean =
        !prev.contactWhatsapp &&
        !prev.contactPhone &&
        !prev.contactEmail &&
        !prev.showWhatsapp &&
        !prev.showPhone &&
        !prev.showEmail &&
        !prev.showEnquiry;

      if (alreadyClean) return prev;

      return {
        ...prev,
        contactWhatsapp: '',
        contactPhone: '',
        contactEmail: '',
        sellerPhone: '',
        showWhatsapp: false,
        showPhone: false,
        showEmail: false,
        showEnquiry: false,
        useProfilePhone: false,
      };
    });
  }, [isExternalSourceListing]);

  useEffect(() => {
    if (!id && profile?.phone && !isExternalSourceListing) {
      const profileWhatsapp = splitContactNumber(profile.phone, 'GB');

      setWhatsappCountryIso(profileWhatsapp.countryIso);
      setFormData(prev => ({
        ...prev,
        // Keep the international dial code in the country dropdown
        // and show only the local/national part in the input.
        contactWhatsapp: prev.contactWhatsapp || profileWhatsapp.localNumber
      }));
    }
  }, [id, profile?.phone, isExternalSourceListing]);

  // Media Boost Upload States & Handlers
  const [videoUploading, setVideoUploading] = useState(false);
  const [videoUploadProgress, setVideoUploadProgress] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const uploadTaskRef = useRef<any>(null);
  const adCreationStartedRef = useRef(false);

  const handleAdCreationChange = () => {
    if (id || adCreationStartedRef.current) return;
    adCreationStartedRef.current = true;
    sendGA4Event('ad_creation_started', { listing_form: 'create' });
  };

  const handleVideoFileSelect = (file: File) => {
    setVideoError(null);

    const validMimes = ['video/mp4', 'video/quicktime', 'video/webm'];
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const validExts = ['mp4', 'mov', 'webm'];

    if (!validMimes.includes(file.type) && !validExts.includes(ext)) {
      setVideoError("Please upload an MP4, MOV or WebM video.");
      return;
    }

    if (file.size > 150 * 1024 * 1024) {
      setVideoError("Video file size must not exceed 150 MB.");
      return;
    }

    const videoEl = document.createElement('video');
    videoEl.preload = 'metadata';
    const objectUrl = URL.createObjectURL(file);
    videoEl.src = objectUrl;

    videoEl.onloadedmetadata = () => {
      URL.revokeObjectURL(objectUrl);
      const durationSeconds = Math.round(videoEl.duration);
      if (videoEl.duration > 60) {
        setVideoError("Video must be 60 seconds or shorter.");
        return;
      }
      startVideoUpload(file, durationSeconds);
    };

    videoEl.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      setVideoError("Please upload an MP4, MOV or WebM video.");
    };
  };

  const startVideoUpload = (file: File, durationSeconds: number) => {
    if (!user) return;
    setVideoUploading(true);
    setVideoUploadProgress(0);
    setVideoError(null);

    const cleanFileName = file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
    const isAlreadyPaidOrStaff = isStaff || Boolean(originalAd?.videoPaid);
    const path = isAlreadyPaidOrStaff
      ? `listing-videos/${user.uid}/${id || Date.now()}/${cleanFileName}`
      : `temporary-listing-videos/${user.uid}/${id || Date.now()}/${cleanFileName}`;
    const storageRef = ref(storage, path);

    const uploadTask = uploadBytesResumable(storageRef, file);
    uploadTaskRef.current = uploadTask;

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        const progress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        setVideoUploadProgress(Math.round(progress));
      },
      (err: any) => {
        console.error('Video upload error:', err);
        if (err.code !== 'storage/canceled') {
          setVideoError('Error uploading video to server. Please try again.');
        }
        setVideoUploading(false);
        uploadTaskRef.current = null;
      },
      async () => {
        try {
          const downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
          const isTemp = path.startsWith('temporary-listing-videos/');
          setFormData((prev) => ({
            ...prev,
            videoUrl: downloadUrl,
            videoStoragePath: path,
            tempVideoPath: isTemp ? path : null,
            tempVideoUrl: isTemp ? downloadUrl : null,
            videoDurationSeconds: durationSeconds,
            videoFileSize: file.size,
            videoMimeType: file.type || 'video/mp4',
          }));
          setVideoUploading(false);
          setVideoUploadProgress(100);
        } catch (e) {
          setVideoError('Error getting video download URL.');
          setVideoUploading(false);
        } finally {
          uploadTaskRef.current = null;
        }
      }
    );
  };

  const handleCancelVideoUpload = () => {
    if (uploadTaskRef.current) {
      uploadTaskRef.current.cancel();
      uploadTaskRef.current = null;
    }
    setVideoUploading(false);
    setVideoUploadProgress(0);
  };

  const handleRemoveVideo = async () => {
    handleCancelVideoUpload();
    const pathToDelete = formData.tempVideoPath || formData.videoStoragePath;
    if (pathToDelete) {
      try {
        const videoRef = ref(storage, pathToDelete);
        await deleteObject(videoRef);
      } catch (e) {
        console.warn('Could not delete video object:', e);
      }
    }
    setFormData((prev) => ({
      ...prev,
      videoUrl: null,
      videoStoragePath: null,
      tempVideoPath: null,
      tempVideoUrl: null,
      videoDurationSeconds: null,
      videoFileSize: null,
      videoMimeType: null,
    }));
    setVideoError(null);
  };

  const [currentStep, setCurrentStep] = useState<1 | 2>(1);

  const validateStep1 = () => {
    if (!formData.title || !formData.title.trim()) {
      showValidationError('Please enter a title for your listing.', 'txt-ad-title');
      return false;
    }
    if (!formData.category) {
      showValidationError('Please select a category.', 'listing-category');
      return false;
    }
    if (!formData.description || !formData.description.trim()) {
      showValidationError('Please enter a detailed description.', 'txt-description');
      return false;
    }
    if (!formData.city) {
      showValidationError('Please select a city/region.', 'city-location-section');
      return false;
    }
    if (!isExternalSourceListing && !isOwnerClaimCreation) {
      const selectedContactCount = [
        formData.showWhatsapp && !!formData.contactWhatsapp?.trim(),
        formData.showPhone && !!formData.contactPhone?.trim(),
        formData.showEmail && !!formData.contactEmail?.trim(),
        formData.showEnquiry
      ].filter(Boolean).length;

      if (selectedContactCount === 0) {
        showValidationError('Please select at least one contact option and enter its details.', 'contact-options-section');
        return false;
      }
      if (formData.showWhatsapp && !formData.contactWhatsapp?.trim()) {
        showValidationError('Please enter the WhatsApp number or untick WhatsApp.', 'txt-contact-whatsapp');
        return false;
      }
      if (formData.showPhone && !formData.contactPhone?.trim()) {
        showValidationError('Please enter the phone number or untick Phone.', 'txt-contact-phone');
        return false;
      }
      if (formData.showEmail) {
        const email = formData.contactEmail?.trim() || '';
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          showValidationError('Please enter a valid email address or untick Email.', 'txt-contact-email');
          return false;
        }
      }
    }
    if (formData.mediaBoostEnabled) {
      if (videoUploading) {
        showValidationError('Please wait for the video upload to finish before proceeding.', 'media-boost-section');
        return false;
      }
      if (!formData.videoUrl || videoError) {
        showValidationError('Please upload a valid video to enable Media Boost, or untick the option to proceed.', 'media-boost-section');
        return false;
      }
    }
    setFormError(null);
    return true;
  };

  const getPlanTier = (planName?: string): number => {
    if (!planName) return 0;
    const p = planName.toLowerCase();
    if (['national', 'premium', 'showcase'].includes(p)) return 2;
    if (['local', 'highlight', 'featured', 'intermediate'].includes(p)) return 1;
    return 0;
  };

  const checkRequiresPayment = (): boolean => {
      if (isStaff) return false;
    if (formData.isPermanentFeatured) return false;

    const isPaidBoatListing = isPaidBoatListingCategory(formData.category);
    const isServiceListing = isBoatServiceCategory(formData.category);
    const isEditing = Boolean(id && originalAd);
    const isNewMediaBoost = formData.mediaBoostEnabled && !originalAd?.videoPaid;
    const currentTier = getPlanTier(formData.plan);

    if (!isEditing) {
      if (isPaidBoatListing) {
        const partnerFundsStandard = !!partnerVoucher && normalizeListingPlan(formData.plan) === 'standard';
        return !partnerFundsStandard || formData.mediaBoostEnabled;
      }
      if (isServiceListing) return currentTier > 0 || formData.mediaBoostEnabled;
      if (isMarketplaceListingCategory(formData.category)) {
        const freeAlreadyUsed = profile?.marketplaceFreeListingUsed === true;
        return (freeAlreadyUsed && !partnerVoucher) || formData.mediaBoostEnabled;
      }
      return formData.mediaBoostEnabled;
    }

    // When editing an existing ad:
    const isExpired = originalAd?.status === 'expired' || originalAd?.adStatus === 'expired';
    if (isExpired) return isPaidBoatListing || (isServiceListing && currentTier > 0) || isNewMediaBoost;

    const oldTier = getPlanTier(originalAd?.plan);
    const newTier = getPlanTier(formData.plan);
    const isPlanUpgrade = isTieredListingCategory(formData.category) && newTier > oldTier;

    return isPlanUpgrade || isNewMediaBoost;
  };

  const getPhotoLimit = (category: string | undefined, planKey: string): number => {
    const normalizedPlan = normalizeListingPlan(planKey);

    // Boat Services has its own freemium tiers.
    if (isBoatServiceCategory(category)) {
      if (normalizedPlan === 'premium') return 10;
      if (normalizedPlan === 'featured') return 6;
      return 3;
    }

    // Other Marketplace categories are intentionally limited to 3 photos.
    if (!isPaidBoatListingCategory(category)) return 3;

    // Legacy paid plan names are aliases only. They must never carry their old
    // photo limits forward, otherwise a Premium/National listing can get stuck at 6.
    const normalizedPlanKey = (planKey || 'standard').toLowerCase();
    const targetPlan: 'standard' | 'featured' | 'premium' =
      ['premium', 'national'].includes(normalizedPlanKey)
        ? 'premium'
        : ['featured', 'highlight', 'local', 'intermediate'].includes(normalizedPlanKey)
          ? 'featured'
          : 'standard';

    const configured = Number(settings?.maxImages?.[targetPlan]);
    if (Number.isFinite(configured) && configured > 0) return configured;

    // These defaults are only used if settings/global cannot be read.
    if (targetPlan === 'premium') return 25;
    if (targetPlan === 'featured') return 15;
    return 8;
  };

  const getMaxPhotosForPlan = (planKey: string): number =>
    getPhotoLimit(formData.category, planKey);

  const getPlanPrice = (planKey: string): number => {
    const prices = globalSettings?.planPrices;
    const normalizedPlan = (planKey || 'standard').toLowerCase();

    if (normalizedPlan === 'premium') {
      return Number(prices?.premium ?? 12.99);
    }

    if (['featured', 'local', 'national', 'highlight'].includes(normalizedPlan)) {
      return Number(prices?.featured ?? 7.99);
    }

    return Number(prices?.standard ?? 4.99);
  };

  const getMarketplaceAdditionalPrice = (): number =>
    Number(globalSettings?.planPrices?.marketplaceAdditional ?? 1.99);

  const getServicePlanPrice = (planKey: string): number => {
    const normalized = normalizeListingPlan(planKey);
    if (normalized === 'premium') return Number(globalSettings?.planPrices?.servicePremium ?? 14.99);
    if (normalized === 'featured') return Number(globalSettings?.planPrices?.serviceFeatured ?? 7.99);
    return 0;
  };

  const hasMarketplaceFreeBenefit = (): boolean =>
    !id && profile?.marketplaceFreeListingUsed !== true;

  const isFirstMarketplaceListingFree = (): boolean =>
    isMarketplaceListingCategory(formData.category) && hasMarketplaceFreeBenefit();

  const getCourtesyEligibleAmount = (): number => {
    if (id || isStaff || courtesyCredit?.status !== 'available' || formData.mediaBoostEnabled) return 0;

    const activePlan = normalizeListingPlan(formData.plan);
    if (isPaidBoatListingCategory(formData.category)) {
      // The original boat-listing courtesy remains Premium-only.
      return activePlan === 'premium' ? getPlanPrice('premium') : 0;
    }
    if (isBoatServiceCategory(formData.category)) {
      return activePlan === 'featured' || activePlan === 'premium'
        ? getServicePlanPrice(activePlan)
        : 0;
    }
    if (isMarketplaceListingCategory(formData.category)) {
      // First Marketplace listings and partner-funded listings are already free.
      return !hasMarketplaceFreeBenefit() && !partnerVoucher ? getMarketplaceAdditionalPrice() : 0;
    }
    return 0;
  };

  const hasCourtesyForSelectedPlan = (): boolean => getCourtesyEligibleAmount() > 0;

  const getCheckoutTotalAmountFormatted = () => {
    if (hasCourtesyForSelectedPlan()) return '0.00';
    if (!checkRequiresPayment()) return '0.00';
    const activePlan = (formData.plan || 'standard').toLowerCase();
    const partnerFundsStandard = !!partnerVoucher && isPaidBoatListingCategory(formData.category) && normalizeListingPlan(activePlan) === 'standard';
    const planBase = isPaidBoatListingCategory(formData.category)
      ? (partnerFundsStandard ? 0 : getPlanPrice(activePlan))
      : isBoatServiceCategory(formData.category)
        ? getServicePlanPrice(activePlan)
        : (isMarketplaceListingCategory(formData.category) && !isFirstMarketplaceListingFree() && !partnerVoucher ? getMarketplaceAdditionalPrice() : 0);
    const mediaBoostExtra = (formData.mediaBoostEnabled && !originalAd?.videoPaid) ? 2.00 : 0;
    const discountedPlan = isPaidBoatListingCategory(formData.category)
      ? (Math.round(planBase * 100) - Math.round(Math.round(planBase * 100) * brokerDiscount / 100)) / 100
      : planBase;
    return (discountedPlan + mediaBoostExtra).toFixed(2);
  };

  const getOriginalExpirationDate = () => {
    const value: any = (originalAd as any)?.expirationDate;
    if (!value) return null;
    if (typeof value?.toDate === 'function') return value.toDate();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };

  const handleToggleSoldFromEdit = async () => {
    if (!id || !originalAd || !user) return;

    const isSold = originalAd.status === 'sold' || originalAd.adStatus === 'sold';
    const expirationDate = getOriginalExpirationDate();

    if (isSold && expirationDate && expirationDate.getTime() <= Date.now()) {
      alert('This listing has already expired. Please renew or relist it instead of reactivating it.');
      return;
    }

    const confirmed = window.confirm(
      isSold
        ? 'Reactivate this listing using only the remaining time before its original expiration date?'
        : 'Mark this listing as SOLD? It will remain visible until its original expiration date, but contact will be disabled.'
    );
    if (!confirmed) return;

    setSoldStatusUpdating(true);
    try {
      const adRef = doc(db, 'ads', id);

      if (isSold) {
        await updateDoc(adRef, {
          adStatus: 'active',
          status: 'approved',
          soldOutsidePlatform: false,
          soldAt: null,
          updatedAt: serverTimestamp()
        });
      } else {
        await updateDoc(adRef, {
          adStatus: 'sold',
          status: 'approved',
          soldOutsidePlatform: true,
          soldAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      }

      clearHomeCache();

      const refreshedSnap = await getDoc(adRef);
      if (refreshedSnap.exists()) {
        setOriginalAd({ id: refreshedSnap.id, ...refreshedSnap.data() } as Ad);
      }

      alert(
        isSold
          ? 'Listing reactivated successfully. The original expiration date has not changed.'
          : 'Listing marked as SOLD. It will remain visible until it expires.'
      );
    } catch (error) {
      console.error('[CreateAd] Failed to update sold status:', error);
      alert('Could not update the listing status. Please try again.');
    } finally {
      setSoldStatusUpdating(false);
    }
  };

  const validateStep1AndProceed = () => {
    if (validateStep1()) {
      setCurrentStep(2);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleInlineAuthentication = async () => {
    setAccountError('');
    setAccountSuccess('');
    if (!accountEmail.trim() || !accountPassword) {
      setAccountError('Enter your email address and password.');
      return;
    }
    if (authMode === 'register' && !accountName.trim()) {
      setAccountError('Enter your full name.');
      return;
    }
    if (authMode === 'register' && !acceptedAccountTerms) {
      setAccountError('Please accept the Terms of Use to create your account.');
      return;
    }
    setLoading(true);
    try {
      if (authMode === 'login') {
        await signInWithEmailAndPassword(auth, accountEmail.trim(), accountPassword);
        setAccountSuccess('You are signed in. Your listing is ready to continue.');
        return;
      }

      const credential = await createUserWithEmailAndPassword(auth, accountEmail.trim(), accountPassword);
      await updateProfile(credential.user, { displayName: accountName.trim() });
      const targetCountry = enablePortugal && formData.country === 'Portugal' ? 'Portugal' : 'Reino Unido';
      const userRef = doc(db, 'users', credential.user.uid);
      await setDoc(userRef, {
        uid: credential.user.uid,
        name: accountName.trim(),
        email: credential.user.email || accountEmail.trim(),
        phone: '',
        country: targetCountry,
        role: 'user',
        acceptedTerms: true,
        acceptedTermsAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'sellerPublicProfiles', credential.user.uid), {
        displayName: accountName.trim(),
        country: targetCountry,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      sendGA4SignUpOnce(credential.user.uid, 'email');
      sendGoogleAdsSignupConversion();
      sendMetaCompleteRegistration();
      setAccountSuccess('Account created successfully! You can now continue with your listing.');
    } catch (error: any) {
      console.error('[CreateAd inline authentication]', error);
      if (error?.code === 'auth/email-already-in-use') {
        setAccountError('This email is already registered. Choose “Log in” below to continue.');
        setAuthMode('login');
      } else if (error?.code === 'auth/weak-password') {
        setAccountError('Password must be at least 6 characters long.');
      } else if (error?.code === 'auth/invalid-credential' || error?.code === 'auth/user-not-found' || error?.code === 'auth/wrong-password') {
        setAccountError('Email or password is incorrect. Please try again.');
      } else {
        setAccountError(error?.message || 'We could not complete sign-in. Your listing details are still here.');
      }
    } finally {
      setLoading(false);
    }
  };

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showPhotoSourceMenu, setShowPhotoSourceMenu] = useState(false);
  const [pendingAdData, setPendingAdData] = useState<any>(null);

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const pCategory = searchParams.get('category');
    if (pCategory) {
      setFormData(prev => ({
        ...prev,
        category: pCategory
      }));
    }

    const isStripeSuccess = searchParams.get('stripe_success') === 'true';
    const returnedAdId = searchParams.get('ad_id');
    const returnedPlan = searchParams.get('plan') || 'local';

    if (isStripeSuccess && returnedAdId) {
      clearHomeCache();
      setSaveSuccessMsg('Pagamento de destaque efetuado com sucesso via Stripe Checkout!');
      
      // Clear query params from browser URL
      const newUrl = window.location.pathname;
      window.history.replaceState({}, document.title, newUrl);

      setTimeout(() => {
        setSaveSuccessMsg(null);
        navigate('/profile?tab=anuncios');
      }, 2500);
    }
  }, [location.search, navigate]);

  const [imagePositionX, setImagePositionX] = useState<number>(50);
  const [imagePositionY, setImagePositionY] = useState<number>(50);
  const [imageZoom, setImageZoom] = useState<number>(1);
  const [imageAspectRatio, setImageAspectRatio] = useState<number | null>(null);

  const canMoveX = (() => {
    if (imageAspectRatio === null) return true;
    if (imageAspectRatio > 1) return true;
    return imageZoom > 1.01;
  })();

  const canMoveY = (() => {
    if (imageAspectRatio === null) return true;
    if (imageAspectRatio < 1) return true;
    return imageZoom > 1.01;
  })();

  useEffect(() => {
    if (!canMoveX) {
      setImagePositionX(50);
    }
  }, [canMoveX]);

  useEffect(() => {
    if (!canMoveY) {
      setImagePositionY(50);
    }
  }, [canMoveY]);

  const perImageFramingRef = useRef<Record<string, { x: number; y: number; zoom: number }>>({});
  const prevCoverUrlRef = useRef<string | null>(null);

  useEffect(() => {
    const currentCoverUrl = formData.images && formData.images[0] ? formData.images[0] : null;

    if (currentCoverUrl !== prevCoverUrlRef.current) {
      if (prevCoverUrlRef.current) {
        perImageFramingRef.current[prevCoverUrlRef.current] = {
          x: imagePositionX,
          y: imagePositionY,
          zoom: imageZoom,
        };
      }

      if (currentCoverUrl && perImageFramingRef.current[currentCoverUrl]) {
        const saved = perImageFramingRef.current[currentCoverUrl];
        setImagePositionX(saved.x);
        setImagePositionY(saved.y);
        setImageZoom(saved.zoom);
      } else {
        setImagePositionX(50);
        setImagePositionY(50);
        setImageZoom(1);
      }
      prevCoverUrlRef.current = currentCoverUrl;
    } else if (currentCoverUrl) {
      perImageFramingRef.current[currentCoverUrl] = {
        x: imagePositionX,
        y: imagePositionY,
        zoom: imageZoom,
      };
    }
  }, [formData.images?.[0], imagePositionX, imagePositionY, imageZoom]);

  useEffect(() => {
    if (formData.images && formData.images[0]) {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth && img.naturalHeight) {
          setImageAspectRatio(img.naturalWidth / img.naturalHeight);
        }
      };
      img.src = formData.images[0];
    } else {
      setImageAspectRatio(null);
    }
  }, [formData.images?.[0]]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isDraggingImage, setIsDraggingImage] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0, posX: 50, posY: 50 });

  // Referências para o gesto pinch-to-zoom (mobile) e swipe
  const touchStartDistRef = useRef<number | null>(null);
  const touchStartZoomRef = useRef<number>(1);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingImage(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      posX: imagePositionX,
      posY: imagePositionY
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    if (!isDraggingImage || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const deltaX = e.clientX - dragStartRef.current.x;
    const deltaY = e.clientY - dragStartRef.current.y;

    const scaleFactor = imageZoom > 1 ? 1 / imageZoom : 1.5;
    const shiftX = (deltaX / rect.width) * 100 * scaleFactor;
    const shiftY = (deltaY / rect.height) * 100 * scaleFactor;

    const nextX = Math.min(100, Math.max(0, dragStartRef.current.posX - shiftX));
    const nextY = Math.min(100, Math.max(0, dragStartRef.current.posY - shiftY));

    if (canMoveX) {
      setImagePositionX(Math.round(nextX));
    }
    if (canMoveY) {
      setImagePositionY(Math.round(nextY));
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') return;
    if (isDraggingImage) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setIsDraggingImage(false);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1) {
      setIsDraggingImage(true);
      const touch = e.touches[0];
      dragStartRef.current = {
        x: touch.clientX,
        y: touch.clientY,
        posX: imagePositionX,
        posY: imagePositionY
      };
      touchStartDistRef.current = null;
    } else if (e.touches.length === 2) {
      setIsDraggingImage(false);
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.sqrt(
        Math.pow(touch1.clientX - touch2.clientX, 2) + 
        Math.pow(touch1.clientY - touch2.clientY, 2)
      );
      touchStartDistRef.current = dist;
      touchStartZoomRef.current = imageZoom;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 1 && isDraggingImage && containerRef.current) {
      const touch = e.touches[0];
      const rect = containerRef.current.getBoundingClientRect();
      const deltaX = touch.clientX - dragStartRef.current.x;
      const deltaY = touch.clientY - dragStartRef.current.y;

      const scaleFactor = imageZoom > 1 ? 1 / imageZoom : 1.5;
      const shiftX = (deltaX / rect.width) * 100 * scaleFactor;
      const shiftY = (deltaY / rect.height) * 100 * scaleFactor;

      const nextX = Math.min(100, Math.max(0, dragStartRef.current.posX - shiftX));
      const nextY = Math.min(100, Math.max(0, dragStartRef.current.posY - shiftY));

      if (canMoveX) {
        setImagePositionX(Math.round(nextX));
      }
      if (canMoveY) {
        setImagePositionY(Math.round(nextY));
      }
    } else if (e.touches.length === 2 && touchStartDistRef.current !== null) {
      const touch1 = e.touches[0];
      const touch2 = e.touches[1];
      const dist = Math.sqrt(
        Math.pow(touch1.clientX - touch2.clientX, 2) + 
        Math.pow(touch1.clientY - touch2.clientY, 2)
      );
      
      const ratio = dist / touchStartDistRef.current;
      const nextZoom = touchStartZoomRef.current * ratio;
      setImageZoom(Math.min(3, Math.max(1, nextZoom)));
    }
  };

  const handleTouchEnd = () => {
    setIsDraggingImage(false);
    touchStartDistRef.current = null;
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const preventDefaultWheel = (e: WheelEvent) => {
      e.preventDefault();
      const zoomFactor = 0.08;
      const direction = e.deltaY < 0 ? 1 : -1;
      setImageZoom(prev => {
        const nextZoom = prev + direction * zoomFactor;
        return Math.min(3, Math.max(1, nextZoom));
      });
    };

    container.addEventListener('wheel', preventDefaultWheel, { passive: false });
    return () => {
      container.removeEventListener('wheel', preventDefaultWheel);
    };
  }, [containerRef.current]);

  const getAdImageStyle = (x: number, y: number, z: number) => {
    return getCardFramingStyle({ x, y, zoom: z }, { isHovered: false });
  };

  const handleCountryChange = (newCountry: 'Portugal' | 'Reino Unido' | 'Ambos') => {
    const defaultCity = newCountry === 'Reino Unido' ? UK_CITIES[0] : PORTUGAL_CITIES[0];
    
    setFormData(prev => {
      let nextCoverage = prev.serviceCoverage;
      if (prev.serviceCoverage === 'uk' && newCountry === 'Portugal') {
        nextCoverage = 'city';
      } else if (prev.serviceCoverage === 'portugal' && newCountry === 'Reino Unido') {
        nextCoverage = 'city';
      }

      const updated = {
        ...prev,
        country: newCountry,
        city: prev.city || defaultCity,
        serviceCoverage: nextCoverage
      };
      
      return updated;
    });
  };

  const guideToCategory = (message: string) => {
    setPlanCategoryHint(message);
    setCategoryAttention(true);

    setTimeout(() => {
      const el = document.getElementById('listing-category');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => (el as HTMLSelectElement | null)?.focus(), 450);
    }, 80);

    window.setTimeout(() => {
      setCategoryAttention(false);
      setPlanCategoryHint(null);
    }, 4000);
  };

  const handleBoatPlanCardClick = (plan: 'standard' | 'featured' | 'premium') => {
    if (!isAdmin && isEditLocked) return;
    if (!isTieredListingCategory(formData.category)) {
      guideToCategory('To use these plans, choose Boats for Sale, Boats for Hire or Boat Services.');
      return;
    }
    setPlanCategoryHint(null);
    handlePlanChange(plan);
  };

  const handleUseProfilePhoneChange = (checked: boolean) => {
    setFormData(prev => {
      const updated = {
        ...prev,
        useProfilePhone: checked
      };
      
      return updated;
    });
  };
  const [settings, setSettings] = useState<MarketplaceSettings | null>(null);
  useEffect(() => {
    if (!id || !originalAd || administrativeExpirationDate || (originalAd as any).expirationDate) return;
    if (!(isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator')) return;

    const days = getPlanDurationDays(settings, originalAd.plan, originalAd.category, (originalAd as any).partnerVoucherDurationDays);
    setAdministrativeExpirationDate(addCalendarDaysFromToday(days));
  }, [id, originalAd, administrativeExpirationDate, settings, isAdmin, isModerator, profile?.role]);
  const enablePortugal = (globalSettings?.enablePortugalMarket ?? settings?.enablePortugalMarket) === true;
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [categoryAttention, setCategoryAttention] = useState(false);
  const [planCategoryHint, setPlanCategoryHint] = useState<string | null>(null);
  const uploadRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchSettings();
    if (id && !authLoading && user) {
      fetchAd();
    }
  }, [id, authLoading, user?.uid, isAdmin, isModerator]);

  const fetchSettings = async () => {
    try {
      const settingsSnap = await getDocWithCacheFallback(doc(db, 'settings', 'global'), 'settings/global');
      if (settingsSnap.exists()) {
        setSettings(settingsSnap.data());
      }
    } catch (err) {
      console.error('Error fetching settings:', err);
    }
  };

  const prefilledFromProfileRef = useRef(false);

  useEffect(() => {
    if (!id && !prefill && !authLoading && !prefilledFromProfileRef.current) {
      prefilledFromProfileRef.current = true;
      const saved = localStorage.getItem('selectedCountry') as 'Portugal' | 'Reino Unido' | null;
      let targetCountry: 'Portugal' | 'Reino Unido' = 'Reino Unido';
      
      if (enablePortugal) {
        if (profile?.country === 'Reino Unido' || profile?.country === 'Portugal') {
          targetCountry = profile.country;
        } else if (saved === 'Reino Unido' || saved === 'Portugal') {
          targetCountry = saved;
        }
      }
      
      let targetCity = targetCountry === 'Reino Unido' ? UK_CITIES[0] : PORTUGAL_CITIES[0];
      if (profile?.city) {
        targetCity = profile.city;
      }
      
      setFormData(prev => ({
        ...prev,
        country: targetCountry,
        city: targetCity
      }));
    }
  }, [profile, authLoading, id, prefill]);

  const fetchAd = async () => {
    setFetching(true);
    setEditLoadError(null);
    try {
      const docRef = doc(db, 'ads', id!);
      const result = await loadServerConfirmedEditableAd<Ad>({
        readFromServer: async () =>
          await withTimeout(getDocFromServer(docRef), 10000) as unknown as ServerAdSnapshot<Ad>,
        userId: user!.uid,
        isAdmin,
        isModerator,
      });

      if (result.status === 'forbidden') {
        navigate('/');
        return;
      }

      if (result.status === 'not-found') {
        setEditLoadError('This listing could not be found. It may have been removed.');
        return;
      }

      {
        const data = result.data;
        setOriginalAd(data);
        setAdministrativeExpirationDate(formatDateInputValue((data as any).expirationDate));
        const fetchedImages = normalizeAndLimitImages(data.images || (data.imageUrl ? [data.imageUrl] : []), getPhotoLimit(data.category, data.plan || 'standard'));
        const loadedWhatsappContact = splitContactNumber((data as any).contactWhatsapp || data.sellerPhone || '', 'GB');
        const loadedPhoneContact = splitContactNumber(data.contactPhone || '', 'GB');
        setWhatsappCountryIso(loadedWhatsappContact.countryIso);
        setPhoneCountryIso(loadedPhoneContact.countryIso);
        setFormData({
          title: data.title,
          description: data.description,
          price: data.price !== undefined && data.price !== null && data.price !== 0 ? formatPrice(data.price) : (data.price === 0 ? '0' : ''),
          images: fetchedImages.length > 0 ? fetchedImages : (data.images || []),
          city: data.city,
          country: data.country || 'Reino Unido',
          category: data.category,
          plan: data.plan || 'free',
          duration: 30, // Duration is only used for calculation on submit
          contactEmail: data.contactEmail || '',
          contactWhatsapp: loadedWhatsappContact.localNumber,
          contactPhone: loadedPhoneContact.localNumber,
          showWhatsapp: (data as any).showWhatsapp !== undefined ? !!(data as any).showWhatsapp : true,
          showPhone: (data as any).showPhone !== undefined ? !!(data as any).showPhone : false,
          showEmail: (data as any).showEmail !== undefined ? !!(data as any).showEmail : false,
          showEnquiry: (data as any).showEnquiry !== undefined ? !!(data as any).showEnquiry : false,
          externalUrl: data.externalUrl || '',
          moreInfoUrl: (data as any).moreInfoUrl || '',
          sellerPhone: data.sellerPhone || '',
          sourceUrl: data.sourceUrl || '',
          salary: data.salary || '',
          contractType: data.contractType || '',
          workSchedule: data.workSchedule || '',
          companyName: data.companyName || '',
          experienceRequired: data.experienceRequired || '',
          useProfilePhone: data.useProfilePhone !== undefined ? data.useProfilePhone : true,
          isPermanentFeatured: !!(data as any).isPermanentFeatured,
          listingType: data.listingType || 'normal',
          targetUrl: data.targetUrl || '',
          serviceCoverage: (data as any).serviceCoverage || 'city',
          listingIntent: data.listingIntent || (data.category === 'Boats for Hire' ? 'hire' : 'sale'),
          pricingUnit: data.pricingUnit || 'Per Day',
          rentalPrice: data.rentalPrice ? data.rentalPrice.toString() : '',
          departureLocation: data.departureLocation || '',
          passengerCapacity: data.passengerCapacity || '',
          skipperIncluded: data.skipperIncluded || 'No',
          fuelIncluded: data.fuelIncluded || 'No',
          minimumHireDuration: data.minimumHireDuration || '',
          securityDeposit: data.securityDeposit ? data.securityDeposit.toString() : '',
          availableEquipment: typeof data.availableEquipment === 'string' ? data.availableEquipment : (Array.isArray(data.availableEquipment) ? data.availableEquipment.join(', ') : ''),
          rentalRules: data.rentalRules || '',
          availabilityNotes: data.availabilityNotes || '',
          boatType: data.boatType || '',
          manufacturer: data.manufacturer || '',
          model: data.model || '',
          year: data.year ? data.year.toString() : '',
          condition: data.condition || '',
          length: data.length || '',
          beam: data.beam || '',
          draft: data.draft || '',
          fuelType: data.fuelType || '',
          engineBrand: data.engineBrand || '',
          horsepower: data.horsepower || '',
          engineHours: data.engineHours || '',
          cabins: data.cabins || '',
          berths: data.berths || '',
          bathrooms: data.bathrooms || '',
          hullMaterial: data.hullMaterial || '',
          trailerIncluded: data.trailerIncluded || '',
          vatPaid: data.vatPaid || '',
          ceCertified: data.ceCertified || '',
          // Media Boost fields
          mediaBoostEnabled: !!data.mediaBoostEnabled,
          videoUrl: data.videoUrl || null,
          videoStoragePath: data.videoStoragePath || null,
          tempVideoPath: data.tempVideoPath || null,
          tempVideoUrl: data.tempVideoUrl || null,
          videoDurationSeconds: data.videoDurationSeconds || null,
          videoFileSize: data.videoFileSize || null,
          videoMimeType: data.videoMimeType || null,
          videoPaid: !!data.videoPaid,
          externalPromotionConsent: !!data.externalPromotionConsent
        });
        const loadedFraming = getAdFraming(data);
        setImagePositionX(loadedFraming.x);
        setImagePositionY(loadedFraming.y);
        setImageZoom(loadedFraming.zoom);
      }
    } catch (err) {
      if (err instanceof EditAdServerVerificationError) {
        setEditLoadError('We could not confirm the latest listing data from the server. Check your connection and try again.');
      } else {
        setEditLoadError('We could not load this listing safely. Please try again.');
      }
      console.error(`[Edit Listing] Server verification failed for ads/${id}:`, err);
    } finally {
      setFetching(false);
    }
  };

  const normalizeListingPlan = (planKey?: string): 'standard' | 'featured' | 'premium' => {
    const normalized = (planKey || 'standard').toLowerCase();
    if (['premium', 'national'].includes(normalized)) return 'premium';
    if (['featured', 'highlight', 'local'].includes(normalized)) return 'featured';
    return 'standard';
  };

  const handlePlanChange = (nextPlan: 'standard' | 'featured' | 'premium') => {
    if (!isAdmin && isEditLocked) return;

    const currentPlan = normalizeListingPlan(formData.plan);
    if (currentPlan === nextPlan) return;

    const nextLimit = getMaxPhotosForPlan(nextPlan);
    const currentPhotoCount = formData.images.length;

    if (currentPhotoCount > nextLimit) {
      const photosToRemove = currentPhotoCount - nextLimit;
      const confirmed = window.confirm(
        `Your new plan allows up to ${nextLimit} photos.\n\n` +
        `You currently have ${currentPhotoCount} photos. If you continue, ${photosToRemove} photo${photosToRemove === 1 ? '' : 's'} will be removed from the end of your gallery.\n\n` +
        `Continue with the downgrade?`
      );

      if (!confirmed) return;

      setFormData(prev => ({
        ...prev,
        plan: nextPlan,
        images: prev.images.slice(0, nextLimit)
      }));
      return;
    }

    setFormData(prev => ({ ...prev, plan: nextPlan }));
  };

  const maxAllowed = React.useMemo(() => {
    return getMaxPhotosForPlan(formData.plan);
  }, [formData.plan, formData.category, settings]);

  useEffect(() => {
    if (!formData.category || isTieredListingCategory(formData.category)) return;
    if (formData.plan !== 'free' || formData.images.length > 3) {
      setFormData(prev => ({
        ...prev,
        plan: 'free',
        images: prev.images.slice(0, 3)
      }));
    }
  }, [formData.category]);

  // Compatibility guard for legacy plan values loaded from older listings.
  useEffect(() => {
    const allowed = getMaxPhotosForPlan(formData.plan);
    if (formData.images.length > allowed) {
      setFormData(prev => ({
        ...prev,
        images: prev.images.slice(0, allowed)
      }));
    }
  }, [formData.plan, formData.category, settings]);

  const processFiles = async (files: File[]) => {
    if (uploadRef.current) return;

    const currentImagesCount = formData.images.length;
    const remainingSlots = maxAllowed - currentImagesCount;

    if (remainingSlots <= 0) {
      if (!isTieredListingCategory(formData.category)) {
        alert('Photo limit reached. Marketplace category listings allow up to 3 photos.');
        if (fileInputRef.current) fileInputRef.current.value = '';
        if (cameraInputRef.current) cameraInputRef.current.value = '';
        return;
      }

      const currentPlan = normalizeListingPlan(formData.plan);
      const nextPlan =
        currentPlan === 'standard' ? 'featured' :
        currentPlan === 'featured' ? 'premium' :
        null;

      if (nextPlan) {
        const nextLimit = getMaxPhotosForPlan(nextPlan);
        const upgrade = window.confirm(
          `Photo limit reached.\n\n` +
          `${currentPlan === 'standard' ? 'Standard Listing' : 'Featured Listing'} allows up to ${maxAllowed} photos. ` +
          `${nextPlan === 'featured' ? 'Featured Listing' : 'Premium Featured'} allows up to ${nextLimit} photos.\n\n` +
          `Upgrade now to add more photos?`
        );

        if (upgrade) {
          handlePlanChange(nextPlan);
        }
      } else {
        alert(`Photo limit reached. Premium Featured allows up to ${maxAllowed} photos.`);
      }

      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      return;
    }

    const filesToUpload = files.slice(0, remainingSlots);

    // List any oversized files to warn the user
    const oversized = filesToUpload.filter(file => file.size > 5 * 1024 * 1024);
    if (oversized.length > 0) {
      alert(`As seguintes imagens excedem o limite de 5MB e foram puladas:\n${oversized.map(f => f.name).join('\n')}`);
    }

    const filesToProceed = filesToUpload.filter(file => file.size <= 5 * 1024 * 1024);
    if (filesToProceed.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      return;
    }

    if (!user) {
      const staged = filesToProceed.map(file => ({ preview: URL.createObjectURL(file), file }));
      stagedImagesRef.current = [...stagedImagesRef.current, ...staged];
      setFormData(prev => ({
        ...prev,
        images: [...prev.images, ...staged.map(item => item.preview)].slice(0, maxAllowed),
      }));
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
      return;
    }

    uploadRef.current = true;
    setUploading(true);

    try {
      const uploadPromises = filesToProceed.map(async (file) => {
        const compressedBlob = await compressImage(file, 1200, 0.8);
        const fileName = `${Date.now()}_${file.name}`;
        const imageRef = ref(storage, `ads/${user.uid}/${fileName}`);
        // Safari/iPad may provide extensionless photos with an empty MIME type.
        // Storage Rules require image/*, so send explicit image metadata instead
        // of relying on automatic inference from the filename or Blob.
        const contentType = [compressedBlob.type, file.type]
          .find(type => type?.startsWith('image/')) || 'image/jpeg';
        
        // Upload directly to Firebase Storage
        const uploadResult = await uploadBytes(imageRef, compressedBlob, { contentType });
        const downloadUrl = await getDownloadURL(uploadResult.ref);
        return downloadUrl;
      });

      const urls = await Promise.all(uploadPromises);
      const validUrls = urls.filter((url): url is string => url !== null);

      if (validUrls.length > 0) {
        setFormData(prev => ({
          ...prev,
          images: [...prev.images, ...validUrls].slice(0, maxAllowed)
        }));
      }

    } catch (err) {
      console.error('Erro no upload real:', err);
      alert(`Erro ao carregar imagens: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploading(false);
      uploadRef.current = false;
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    processFiles(files);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files || []) as File[];
    processFiles(files);
  };
  const removeImage = async (index: number) => {
    setFormData(prev => {
      const imageUrl = prev.images[index];
      const newImages = prev.images.filter((_, i) => i !== index);
      const staged = stagedImagesRef.current.find(item => item.preview === imageUrl);
      if (staged) {
        URL.revokeObjectURL(staged.preview);
        stagedImagesRef.current = stagedImagesRef.current.filter(item => item.preview !== imageUrl);
      }
      
      // Optional: Delete from storage if it's a firebase storage URL
      if (imageUrl && imageUrl.includes('firebasestorage.googleapis.com')) {
        const imageRef = ref(storage, imageUrl);
        deleteObject(imageRef).catch(err => {
          console.error('Error deleting image from storage:', err);
        });
      }
      
      return { ...prev, images: newImages };
    });
  };

  const moveImage = (index: number, direction: 'left' | 'right') => {
    if (index <= 0) return; // Main photo cannot be moved via arrows
    const targetIndex = direction === 'left' ? index - 1 : index + 1;
    // Arrows only reorder among secondary photos (index >= 1)
    if (direction === 'left' && targetIndex < 1) return;
    if (direction === 'right' && targetIndex >= formData.images.length) return;

    const updated = [...formData.images];
    const [moved] = updated.splice(index, 1);
    updated.splice(targetIndex, 0, moved);

    setFormData(prev => ({ ...prev, images: updated }));
  };

  const setAsMainImage = (index: number) => {
    if (index <= 0 || index >= formData.images.length) return;

    const updated = [...formData.images];
    const [moved] = updated.splice(index, 1);
    updated.splice(0, 0, moved);

    setFormData(prev => ({ ...prev, images: updated }));
  };

  const normalizeTextForDuplicates = (text: string) => {
    return text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // remove accents
      .replace(/[^a-z0-9]/g, "") // remove special chars/spaces
      .trim();
  };

  const areTitlesSimilarForDuplicates = (t1: string, t2: string) => {
    const n1 = normalizeTextForDuplicates(t1);
    const n2 = normalizeTextForDuplicates(t2);
    if (!n1 || !n2) return false;
    if (n1 === n2) return true;
    if (n1.includes(n2) || n2.includes(n1)) return true;
    
    const words1 = t1.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    const words2 = t2.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    if (words1.length === 0 || words2.length === 0) return false;
    const common = words1.filter(w => words2.includes(w));
    const ratio = common.length / Math.max(words1.length, words2.length);
    return ratio >= 0.7; // 70% of words in common
  };

  const executeSaveAd = async (finalAdData: any, targetAdId: string, consumeCourtesy = false) => {
    setLoading(true);
    try {
      const cleanPayload = sanitizeFirestorePayload(finalAdData);

      // During an edit, do not create optional fields that did not exist
      // in the original Firestore document. Adding an empty/null field still
      // counts as a field change and can be rejected by the security rules.
      if (id && originalAd) {
        const preserveOptionalFieldShape = [
          'sellerEmail',
          'userEmail',
          'tempVideoPath',
          'tempVideoUrl',
          // Security-sensitive listing/payment fields are server or staff owned.
          // A normal edit must reproduce their exact value and field shape.
          'sellerId',
          'adStatus',
          'plan',
          'planType',
          'isFeatured',
          'featuredLevel',
          'featuredReason',
          'featuredActivatedAt',
          'featuredUntil',
          'isPermanentFeatured',
          'expirationDate',
          'paymentStatus',
          'paidAt',
          'paymentCompletedAt',
          'stripeCheckoutSessionId',
          'stripePaymentIntentId',
          'videoPaid',
          'mediaBoostEnabled',
          'mediaBoostPrice',
          'isClaimableBusiness',
          'claimStatus',
          'claimedBy',
          'claimedAt',
          'invitationStatus',
          'invitationSentAt',
          'invitationLastMessage',
          'invitationCount',
          'invitationMilestonesSent',
          'businessViews',
          'listingMode',
          'priceOnRequest',
          'priceOnApplication',
          'adminCreatedStandardListing'
        ];

        preserveOptionalFieldShape.forEach((key) => {
          if (Object.prototype.hasOwnProperty.call(originalAd, key)) {
            (cleanPayload as any)[key] = (originalAd as any)[key];
          } else {
            delete (cleanPayload as any)[key];
          }
        });
      }

      const persistencePayload = id && originalAd
        ? prepareAdPayloadForClientWrite(cleanPayload, {
            isExisting: true,
            existingCreatedAt: originalAd.createdAt,
            existingExternalPromotionConsent: (originalAd as any).externalPromotionConsent === true,
            existingExternalPromotionConsentAt: (originalAd as any).externalPromotionConsentAt,
            serverTimestamp,
          })
        : prepareAdPayloadForTransport(cleanPayload, { isExisting: false });

      logFramingDiagnostic('CreateAd Save Payload', {
        targetAdId,
        imageUrl: persistencePayload.imageUrl,
        imagePositionX: persistencePayload.imagePositionX,
        imagePositionY: persistencePayload.imagePositionY,
        imageZoom: persistencePayload.imageZoom,
        coverImageSettings: persistencePayload.coverImageSettings,
      });
      let savedListingStatus: string | undefined;
      try {
        if (!id && user) {
          const idToken = await user.getIdToken();
          const response = await fetch('/api/stripe/create-checkout-session', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${idToken}`,
            },
            body: JSON.stringify({
              action: 'listing_save',
              adId: targetAdId,
              adData: persistencePayload,
            }),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || result?.success !== true) {
            throw new Error(result?.errorMessage || result?.error || `Listing save failed (HTTP ${response.status}).`);
          }
          savedListingStatus = typeof result?.status === 'string' ? result.status : undefined;
          if (consumeCourtesy) {
            const consumeResponse = await fetch('/api/stripe/create-checkout-session', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
              body: JSON.stringify({ action: 'courtesy_credit_consume', adId: targetAdId }),
            });
            const consumeResult = await consumeResponse.json().catch(() => ({}));
            if (!consumeResponse.ok || consumeResult?.success !== true) {
              throw new Error(consumeResult?.errorMessage || consumeResult?.error || 'Unable to use the Courtesy Listing Credit.');
            }
            setCourtesyCredit(null);
          }
        } else {
          await setDoc(doc(db, 'ads', targetAdId), persistencePayload, { merge: true });
        }
        if (cleanPayload.city) {
          try {
            await saveCustomCity(cleanPayload.city, cleanPayload.region, cleanPayload.country);
          } catch (err) {
            // The listing is already saved. Keep publishing available, but log the
            // location persistence failure so it can be diagnosed instead of racing
            // silently with the next navigation/payment step.
            console.error('[CreateAd] Error auto-saving custom city:', err);
          }
        }
      } catch (saveErr: any) {
        console.error('[Ad Save Failure]', saveErr);
        showValidationError(saveErr?.message || 'Unable to save this listing.');
        setLoading(false);
        return;
      }

      if (!id && user && hasAnalyticsConsent()) {
        try {
          const context = await getGA4ClientContext();
          if (context && hasAnalyticsConsent()) {
            const idToken = await user.getIdToken();
            const controller = new AbortController();
            const timeoutId = window.setTimeout(() => controller.abort(), 8000);
            try {
              const response = await fetch('/api/analytics/ad-events', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${idToken}`,
                },
                body: JSON.stringify({
                  action: 'record_submission',
                  adId: targetAdId,
                  clientId: context.clientId,
                  sessionId: context.sessionId,
                  consentChangedAt: getAnalyticsConsentTimestamp(),
                }),
                signal: controller.signal,
              });
              if (!response.ok) {
                console.warn('[Analytics] Submission event was not confirmed.', { status: response.status });
              }
            } finally {
              window.clearTimeout(timeoutId);
            }
          }
        } catch {
          // Analytics is best-effort and must never undo a successfully saved listing.
          console.warn('[Analytics] Submission tracking failed after the listing was saved.');
        }
      }

      const shouldNotifyModeration = shouldNotifyPendingModeration({
        isExistingListing: Boolean(id),
        previousStatus: originalAd?.status,
        nextStatus: savedListingStatus || cleanPayload.status,
        isStaffEdit: Boolean(isAdmin || isModerator),
      });

      // Notify staff for new Pending listings and for a real owner-driven
      // transition back to Pending. Re-saving Pending and staff edits stay quiet.
      if (shouldNotifyModeration) {
        console.log('[PENDING EMAIL] start');
        try {
          const staffQuery = query(
            collection(db, 'users'),
            where('role', 'in', ['admin', 'moderator'])
          );
          const staffSnapshot = await getDocs(staffQuery);
          
          const staffUids: string[] = [];
          const staffEmails: string[] = [];
          const creatorUid = user?.uid;
          const creatorEmail = (user?.email || profile?.email || '').toLowerCase().trim();

          staffSnapshot.forEach(docSnap => {
            const uid = docSnap.id;
            const sData = docSnap.data();
            
            if (uid !== creatorUid) {
              staffUids.push(uid);
              if (sData && sData.email) {
                const sEmail = sData.email.toLowerCase().trim();
                if (sEmail && sEmail !== creatorEmail) {
                  staffEmails.push(sData.email);
                }
              }
            }
          });

          for (const staffUid of staffUids) {
            const notifId = `pending_${targetAdId}_${staffUid}_${Date.now()}`;
            const notifData = {
              userId: staffUid,
              title: 'New listing pending',
              message: `A new listing is awaiting approval: "${finalAdData.title}"`,
              createdAt: serverTimestamp(),
              read: false,
              adId: targetAdId,
              type: 'ad_pending'
            };
            await setDoc(doc(db, 'notifications', notifId), notifData);
          }

          if (staffEmails.length > 0) {
            for (const email of staffEmails) {
              try {
                await sendEmailGeneric('anuncio_pendente_staff', email, {
                  staffEmails: [email],
                  adTitle: finalAdData.title,
                  adId: targetAdId,
                  sellerName: finalAdData.sellerName || 'Anunciante'
                });
              } catch (err: any) {
                console.warn('[PENDING EMAIL] error:', err.message || err);
              }
            }
          }

          // Send submission confirmation to seller if email is present
          if (user?.email) {
            try {
              await sendEmailGeneric('anuncio_submetido', user.email, {
                sellerName: profile?.name || user.displayName || 'Valued Member',
                adTitle: finalAdData.title,
                adId: targetAdId
              });
            } catch (err: any) {
              console.warn('[SELLER SUBMISSION EMAIL] error:', err.message || err);
            }
          }
        } catch (notifErr: any) {
          console.warn('[PENDING EMAIL] error:', notifErr.message || notifErr);
        }
      }

      clearHomeCache();
      if (id) {
        if ((isAdmin || isModerator) && originalAd?.sellerId !== user.uid) {
          setSaveSuccessMsg('Listing updated successfully (Staff Edit).');
          setTimeout(() => {
            setSaveSuccessMsg(null);
            navigate('/admin/ads');
          }, 2000);
        } else {
          setSaveSuccessMsg('Listing updated! Your listing has been returned to the admin queue for approval.');
          setTimeout(() => {
            setSaveSuccessMsg(null);
            navigate('/profile?tab=anuncios');
          }, 2000);
        }
      } else {
        setSaveSuccessMsg((savedListingStatus || cleanPayload.status) === 'approved'
          ? 'Listing published! It is now live.'
          : 'Listing submitted! You will receive a notification when your listing is approved.');
        setTimeout(() => {
          setSaveSuccessMsg(null);
          navigate('/profile?tab=anuncios');
        }, 2000);
      }
    } catch (err: any) {
      console.error('[Ad Save Execution Error]', err);
      handleFirestoreError(err, id ? OperationType.UPDATE : OperationType.CREATE, `ads/${targetAdId}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!user || !profile) {
      if (!user) {
        setAccountError('Create an account or log in above before continuing. Your listing and selected photos are still here.');
        return;
      }
      showValidationError('Your account is being prepared. Please wait a moment and try again.');
      return;
    }

    let imagesForSubmission = formData.images;
    const stagedFiles = stagedImagesRef.current.filter(item => formData.images.includes(item.preview));
    if (stagedFiles.length) {
      setLoading(true);
      try {
        const resolved = new Map<string, string>();
        for (const item of stagedFiles) {
          const alreadyUploaded = uploadedGuestImagesRef.current.get(item.preview);
          if (alreadyUploaded) {
            resolved.set(item.preview, alreadyUploaded);
            continue;
          }
          const compressedBlob = await compressImage(item.file, 1200, 0.8);
          const safeName = item.file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
          const storageRef = ref(storage, `ads/${user.uid}/guest_${crypto.randomUUID()}_${safeName}`);
          const contentType = [compressedBlob.type, item.file.type].find(type => type?.startsWith('image/')) || 'image/jpeg';
          const uploaded = await uploadBytes(storageRef, compressedBlob, { contentType });
          const downloadUrl = await getDownloadURL(uploaded.ref);
          uploadedGuestImagesRef.current.set(item.preview, downloadUrl);
          resolved.set(item.preview, downloadUrl);
        }
        imagesForSubmission = formData.images.map(image => resolved.get(image) || image);
        setFormData(prev => ({ ...prev, images: imagesForSubmission }));
        stagedImagesRef.current = stagedImagesRef.current.filter(item => !resolved.has(item.preview));
        resolved.forEach((_downloadUrl, preview) => URL.revokeObjectURL(preview));
      } catch (uploadError: any) {
        showValidationError(uploadError?.message || 'We could not upload your photos. Please try again; your listing details are still here.', 'sec-images-upload');
        return;
      } finally {
        setLoading(false);
      }
    }

    if (isMarketplaceListingCategory(formData.category) && looksLikeBoatSaleOrHire(formData.category, formData.title, formData.description)) {
      showValidationError('This appears to be a complete boat or yacht offered for sale or hire. Boats must be listed under Boats for Sale or Boats for Hire and use a boat listing plan.', 'listing-category');
      return;
    }

    const isJob = formData.category === 'Trabalho/Empregos' || formData.category === 'Boat Jobs';
    const isSpecialCategory = formData.category === 'Imigração' || isJob;
    // External listings use the original source link instead of direct contact details.
    if (!isExternalSourceListing && !isOwnerClaimCreation) {
      const selectedContactCount = [
        formData.showWhatsapp && !!formData.contactWhatsapp?.trim(),
        formData.showPhone && !!formData.contactPhone?.trim(),
        formData.showEmail && !!formData.contactEmail?.trim(),
        formData.showEnquiry
      ].filter(Boolean).length;

      if (selectedContactCount === 0) {
        showValidationError('Please select at least one contact option and enter its details.', 'contact-options-section');
        return;
      }
      if (formData.showWhatsapp && !formData.contactWhatsapp?.trim()) {
        showValidationError('Please enter the WhatsApp number or untick WhatsApp.', 'txt-contact-whatsapp');
        return;
      }
      if (formData.showPhone && !formData.contactPhone?.trim()) {
        showValidationError('Please enter the phone number or untick Phone.', 'txt-contact-phone');
        return;
      }
      if (formData.showEmail) {
        const email = formData.contactEmail?.trim() || '';
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          showValidationError('Please enter a valid email address or untick Email.', 'txt-contact-email');
          return;
        }
      }
    }

    if (!formData.title?.trim()) {
      showValidationError('Please enter a title for your listing.', 'txt-ad-title');
      return;
    }

    if (!formData.description?.trim()) {
      showValidationError('Please enter a detailed description for your listing.', 'txt-description');
      return;
    }

    const cleanFormImages = normalizeAndLimitImages(
      imagesForSubmission,
      getPhotoLimit(formData.category, formData.plan)
    );
    if (cleanFormImages.length === 0) {
      showValidationError('Please upload at least one valid image for your listing.', 'sec-images-upload');
      return;
    }

    setLoading(true);
    try {

      const adId = id || doc(collection(db, 'ads')).id;
      
      // Calculate expiration date
      const durationOverride = formData.plan === 'free' ? formData.duration : undefined;
      const days = getPlanDurationDays(settings, formData.plan, formData.category, durationOverride);
      const expirationDate = addPlanDuration(new Date(), days);
      const administrativeDate = isStaff && id
        ? parseDateInputAtEndOfDay(administrativeExpirationDate)
        : null;
      const effectiveExpirationDate = administrativeDate ||
        (id && originalAd ? (originalAd.expirationDate || expirationDate) : expirationDate);

      const validSourceUrl = (formData.sourceUrl && /^https?:\/\//i.test(formData.sourceUrl)) ? formData.sourceUrl.trim() : null;
      const normalizedMoreInfoUrl = isStaffForExternalListing ? normalizeExternalListingUrl(formData.moreInfoUrl) : '';
      const finalSourceUrl = validSourceUrl || normalizedMoreInfoUrl || (originalAd?.sourceUrl || null);
      const isExternalListingForSave = isStaffForExternalListing && !!finalSourceUrl;

      const useProfilePhoneValue = false;
      // Claimable listings, like external-source listings, must not expose
      // direct contact before the owner claims them. sellerPhone is still
      // sent as transport data so the server can run its existing free
      // Marketplace identity check; the server clears it from the stored
      // claimable listing.
      const hideDirectContactForSave = isExternalListingForSave || isOwnerClaimCreation;
      const rawContactWhatsappValue = buildInternationalContactNumber(whatsappCountryIso, formData.contactWhatsapp);
      const rawContactPhoneValue = buildInternationalContactNumber(phoneCountryIso, formData.contactPhone);
      const contactWhatsappValue = hideDirectContactForSave ? '' : rawContactWhatsappValue;
      const contactPhoneValue = hideDirectContactForSave ? '' : rawContactPhoneValue;
      const contactEmailValue = hideDirectContactForSave ? '' : formData.contactEmail.trim();
      // sellerPhone remains populated only for direct-contact listings.
      const finalSellerPhoneValue = isExternalListingForSave
        ? ''
        : (rawContactWhatsappValue || rawContactPhoneValue || profile.phone || '');

      const adData: any = {
        id: adId,
        title: formData.title,
        description: formData.description,
        price: (formData.category === 'Imigração' || isJob || formData.category === '💚 Doações & Solidariedade') ? 0 : (formData.price ? parsePrice(formData.price) : 0),
        imageUrl: cleanFormImages[0] || '', // Primary image
        images: cleanFormImages,
        city: formData.city,
        country: formData.country,
        category: formData.category,
        sellerId: id && originalAd ? (originalAd.sellerId || user.uid) : user.uid,
        sellerEmail: isOwnerClaimCreation
          ? ''
          : id && originalAd
            ? (Object.prototype.hasOwnProperty.call(originalAd, 'sellerEmail') ? originalAd.sellerEmail : '')
            : (user?.email || profile?.email || ''),
        userEmail: isOwnerClaimCreation
          ? ''
          : id && originalAd
            ? (Object.prototype.hasOwnProperty.call(originalAd, 'userEmail') ? originalAd.userEmail : '')
            : (user?.email || profile?.email || ''),
        sellerPhone: isExternalListingForSave ? '' : (finalSellerPhoneValue || (originalAd?.sellerPhone || '')),
        contactWhatsapp: contactWhatsappValue,
        contactPhone: contactPhoneValue,
        contactEmail: contactEmailValue,
        showWhatsapp: hideDirectContactForSave ? false : !!formData.showWhatsapp,
        showPhone: hideDirectContactForSave ? false : !!formData.showPhone,
        showEmail: hideDirectContactForSave ? false : !!formData.showEmail,
        showEnquiry: hideDirectContactForSave ? false : !!formData.showEnquiry,
        useProfilePhone: useProfilePhoneValue,
        sellerName: id && originalAd ? (originalAd.sellerName || profile.name || 'ConnectBoat') : (profile.name || 'ConnectBoat'),
        status: id && originalAd
          ? ((isAdmin || isModerator) ? originalAd.status : 'pending')
          : (isAdministrator && adminListingOptions.automaticallyApproveListing ? 'approved' : 'pending'),
        adStatus: id && originalAd ? originalAd.adStatus : 'active',
        plan: isTieredListingCategory(formData.category) ? normalizeListingPlan(formData.plan) : 'free',
        partnerVoucherCode: partnerVoucher?.partnerCode || undefined,
        marketplaceListingType: isMarketplaceListingCategory(formData.category)
          ? (id && originalAd
              ? ((originalAd as any).marketplaceListingType || 'paid_additional')
              : (profile?.marketplaceFreeListingUsed === true ? 'paid_additional' : 'free_first'))
          : undefined,
        marketplaceListingFee: isMarketplaceListingCategory(formData.category)
          ? (profile?.marketplaceFreeListingUsed === true ? getMarketplaceAdditionalPrice() : 0)
          : undefined,
        expirationDate: effectiveExpirationDate,
        userNotified: id && originalAd
          ? (Object.prototype.hasOwnProperty.call(originalAd, 'userNotified') ? originalAd.userNotified : false)
          : false,
        externalUrl: (formData.category === 'Imigração' || isJob) ? (formData.externalUrl || '') : (originalAd?.externalUrl || ''),
        moreInfoUrl: isStaff
          ? normalizedMoreInfoUrl
          : ((originalAd as any)?.moreInfoUrl || ''),
        sourceUrl: finalSourceUrl,
        imagePositionX: imagePositionX,
        imagePositionY: imagePositionY,
        imageZoom: imageZoom,
        coverImageSettings: {
          imageUrl: cleanFormImages[0] || '',
          x: imagePositionX,
          y: imagePositionY,
          zoom: imageZoom,
        },
        salary: isJob ? formData.salary.trim() : '',
        contractType: isJob ? formData.contractType : '',
        workSchedule: isJob ? formData.workSchedule : '',
        companyName: isJob ? formData.companyName.trim() : '',
        experienceRequired: isJob ? formData.experienceRequired : '',
        listingType: isStaff ? formData.listingType : (originalAd?.listingType || 'normal'),
        targetUrl: isStaff ? (formData.listingType === 'informativo' ? formData.targetUrl.trim() : '') : (originalAd?.targetUrl || ''),
        serviceCoverage: (formData.category === 'Serviços' || formData.category?.startsWith('Serviços') || formData.category?.includes('Serviços')) ? (formData.serviceCoverage || 'city') : 'city',
        // Rental / Hire Fields
        listingIntent: formData.listingIntent,
        pricingUnit: formData.category === 'Boats for Hire' ? formData.pricingUnit : '',
        rentalPrice: formData.listingIntent === 'hire' ? (formData.rentalPrice ? parsePrice(formData.rentalPrice) : (formData.price ? parsePrice(formData.price) : 0)) : 0,
        departureLocation: formData.listingIntent === 'hire' ? formData.departureLocation.trim() : '',
        passengerCapacity: formData.listingIntent === 'hire' ? (formData.passengerCapacity ? parseInt(formData.passengerCapacity.toString()) || formData.passengerCapacity : '') : '',
        skipperIncluded: formData.listingIntent === 'hire' ? formData.skipperIncluded : 'No',
        fuelIncluded: formData.listingIntent === 'hire' ? formData.fuelIncluded : 'No',
        minimumHireDuration: formData.listingIntent === 'hire' ? formData.minimumHireDuration.trim() : '',
        securityDeposit: formData.listingIntent === 'hire' ? (formData.securityDeposit ? parsePrice(formData.securityDeposit) : '') : '',
        availableEquipment: formData.listingIntent === 'hire' ? formData.availableEquipment.trim() : '',
        rentalRules: formData.listingIntent === 'hire' ? formData.rentalRules.trim() : '',
        availabilityNotes: formData.listingIntent === 'hire' ? formData.availabilityNotes.trim() : '',
        // Boating fields (Phase 4)
        boatType: formData.boatType || '',
        manufacturer: String(formData.manufacturer ?? '').trim(),
        model: String(formData.model ?? '').trim(),
        year: formData.year ? parseInt(formData.year.toString()) || formData.year : '',
        condition: formData.condition || '',
        length: String(formData.length ?? '').trim(),
        beam: String(formData.beam ?? '').trim(),
        draft: String(formData.draft ?? '').trim(),
        fuelType: formData.fuelType || '',
        engineBrand: String(formData.engineBrand ?? '').trim(),
        horsepower: String(formData.horsepower ?? '').trim(),
        engineHours: String(formData.engineHours ?? '').trim(),
        cabins: String(formData.cabins ?? '').trim(),
        berths: String(formData.berths ?? '').trim(),
        bathrooms: String(formData.bathrooms ?? '').trim(),
        hullMaterial: formData.hullMaterial || '',
        trailerIncluded: formData.trailerIncluded || '',
        vatPaid: formData.vatPaid || '',
        ceCertified: formData.ceCertified || '',
        // Media Boost fields
        mediaBoostEnabled: !!formData.mediaBoostEnabled,
        videoUrl: formData.mediaBoostEnabled ? (formData.videoUrl || null) : null,
        videoStoragePath: formData.mediaBoostEnabled ? (formData.videoStoragePath || null) : null,
        tempVideoPath: formData.mediaBoostEnabled ? (formData.tempVideoPath || (formData.videoStoragePath?.startsWith('temporary-listing-videos/') ? formData.videoStoragePath : null)) : null,
        tempVideoUrl: formData.mediaBoostEnabled ? (formData.tempVideoUrl || (formData.videoStoragePath?.startsWith('temporary-listing-videos/') ? formData.videoUrl : null)) : null,
        videoDurationSeconds: formData.mediaBoostEnabled ? (formData.videoDurationSeconds || null) : null,
        videoFileSize: formData.mediaBoostEnabled ? (formData.videoFileSize || null) : null,
        videoMimeType: formData.mediaBoostEnabled ? (formData.videoMimeType || null) : null,
        videoPaid: isStaff ? true : (originalAd?.videoPaid ? true : false),
        mediaBoostPrice: 2.00,
        // Optional, explicit permission for ConnectBoat to promote this listing outside the platform.
        externalPromotionConsent: !!formData.externalPromotionConsent
      };

      adData.planType = normalizeListingPlan(formData.plan);

      // Administrator-only creation options are sent as intent only. The
      // server re-verifies the administrator role and writes the canonical
      // Manage Listings fields; these intent fields are never stored.
      if (!id && isAdministrator) {
        adData.adminEnableOwnerClaim = adminListingOptions.enableOwnerClaim;
        adData.adminPriceOnRequest = adminListingOptions.priceOnRequest;
        adData.adminAutomaticallyApproveListing = adminListingOptions.automaticallyApproveListing;
      }

      // Preservar metadados e dados de pagamento de anúncios existentes
      if (id && originalAd) {
        if (originalAd.sourceUrl) adData.sourceUrl = originalAd.sourceUrl;
        if (originalAd.sourceSite) adData.sourceSite = originalAd.sourceSite;
        if (originalAd.sourceCheckedAt) adData.sourceCheckedAt = originalAd.sourceCheckedAt;
        if (originalAd.importedBy) adData.importedBy = originalAd.importedBy;
        if (originalAd.importedAt) adData.importedAt = originalAd.importedAt;
        if (originalAd.listingMode) adData.listingMode = originalAd.listingMode;
        if (originalAd.isClaimableBusiness !== undefined) adData.isClaimableBusiness = originalAd.isClaimableBusiness;
        if (originalAd.claimStatus !== undefined) adData.claimStatus = originalAd.claimStatus;
        if (originalAd.claimedBy) adData.claimedBy = originalAd.claimedBy;
        if (originalAd.claimedAt) adData.claimedAt = originalAd.claimedAt;
        if (Object.prototype.hasOwnProperty.call(originalAd, 'sellerEmail')) {
          adData.sellerEmail = originalAd.sellerEmail;
        }
        if (Object.prototype.hasOwnProperty.call(originalAd, 'userEmail')) {
          adData.userEmail = originalAd.userEmail;
        }
        if (originalAd.externalListing !== undefined) adData.externalListing = originalAd.externalListing;
        if (originalAd.externalStatus) adData.externalStatus = originalAd.externalStatus;
        if (originalAd.demoListing !== undefined) adData.demoListing = originalAd.demoListing;
        // Preservar dados de pagamento confirmados
        if (originalAd.paidAt) adData.paidAt = originalAd.paidAt;
        if ((originalAd as any).paymentCompletedAt) adData.paymentCompletedAt = (originalAd as any).paymentCompletedAt;
        if ((originalAd as any).paymentStatus) adData.paymentStatus = (originalAd as any).paymentStatus;
        if (originalAd.stripeCheckoutSessionId) adData.stripeCheckoutSessionId = originalAd.stripeCheckoutSessionId;
        if ((originalAd as any).paymentConfirmationEmailSent !== undefined) adData.paymentConfirmationEmailSent = (originalAd as any).paymentConfirmationEmailSent;
        if (originalAd.videoPaid !== undefined) adData.videoPaid = originalAd.videoPaid;
        if (originalAd.planStartedAt) adData.planStartedAt = originalAd.planStartedAt;
        if (originalAd.planExpiresAt) adData.planExpiresAt = originalAd.planExpiresAt;
        if (originalAd.isCourtesy !== undefined) adData.isCourtesy = originalAd.isCourtesy;
        if (originalAd.courtesyGrantedBy !== undefined) adData.courtesyGrantedBy = originalAd.courtesyGrantedBy;
        if (originalAd.courtesyReason !== undefined) adData.courtesyReason = originalAd.courtesyReason;
      }

      if (formData.category === '💚 Doações & Solidariedade') {
        const thirtyDaysOut = new Date();
        thirtyDaysOut.setDate(thirtyDaysOut.getDate() + 30);
        adData.isFeatured = true;
        adData.featuredUntil = thirtyDaysOut;
        adData.featuredLevel = "local";
        adData.featuredReason = "donation";
        adData.donationBoost = true;
        adData.donationBadge = true;
        adData.featuredActivatedAt = new Date();
      }

      if (isStaff) {
        const isFeaturedPlan = ['featured', 'highlight', 'local', 'national', 'intermediate', 'premium'].includes(formData.plan);
        const normalizedSelectedPlan = normalizeListingPlan(formData.plan);
        const normalizedOriginalPlan = normalizeListingPlan(originalAd?.plan || 'free');
        const originalBenefitExpiresAt = originalAd?.planExpiresAt || originalAd?.featuredUntil;
        const hasCompleteFeaturedBenefit = Boolean(originalAd?.isFeatured && originalBenefitExpiresAt);
        const isAdminPlanOverride =
          !originalAd ||
          normalizedSelectedPlan !== normalizedOriginalPlan ||
          (isFeaturedPlan && !hasCompleteFeaturedBenefit);
        if (isFeaturedPlan || formData.isPermanentFeatured) {
          adData.isFeatured = true;
          adData.featuredLevel = formData.plan === 'premium'
            ? 'premium'
            : formData.plan === 'featured'
              ? 'featured'
              : formData.plan === 'national'
                ? 'national'
                : 'local';
          if (formData.isPermanentFeatured) {
            const farFuture = new Date();
            farFuture.setFullYear(farFuture.getFullYear() + 100);
            adData.isPermanentFeatured = true;
            adData.featuredUntil = farFuture;
          } else {
            adData.featuredUntil = effectiveExpirationDate;
          }
          adData.featuredActivatedAt = (originalAd as any)?.featuredActivatedAt || new Date();
          adData.planType = normalizedSelectedPlan;
          adData.planStartedAt = isAdminPlanOverride ? new Date() : (originalAd?.planStartedAt || adData.featuredActivatedAt);
          adData.planExpiresAt = formData.isPermanentFeatured ? adData.featuredUntil : effectiveExpirationDate;
          if (isAdminPlanOverride) {
            adData.isCourtesy = true;
            adData.courtesyGrantedBy = user.uid;
            adData.courtesyReason = 'Admin plan override';
          }
        } else if (formData.plan === 'free' && !formData.isPermanentFeatured) {
          adData.isFeatured = false;
          adData.isPermanentFeatured = false;
        }
      }

      // Boats for Hire will be featured in the dedicated Boats for Hire section if plan is featured/premium
      if (formData.listingIntent === 'hire' || formData.category === 'Boats for Hire') {
        if (formData.plan === 'featured' || formData.plan === 'premium' || formData.plan === 'local' || formData.plan === 'national') {
          adData.isFeatured = true;
          adData.featuredLevel = formData.plan === 'premium' || formData.plan === 'national' ? 'premium' : 'featured';
          adData.featuredUntil = effectiveExpirationDate;
          adData.featuredActivatedAt = (originalAd as any)?.featuredActivatedAt || new Date();
        }
      }

      // Proteger contra edição não autorizada de campos estratégicos em anúncios destacados com mais de 24h
      if (!isAdmin && !isModerator && isEditLocked && originalAd) {
        if (
          formData.title !== originalAd.title ||
          formData.category !== originalAd.category ||
          formData.country !== originalAd.country ||
          formData.city !== originalAd.city ||
          formData.plan !== originalAd.plan
        ) {
          showValidationError('You cannot change the title, category, location or plan on featured listings after 24 hours. Photos can still be edited within the plan limit.');
          return;
        }
      }

      // --- VERIFICAÇÃO DE DUPLICIDADE ---
      setLoading(true);
      
      // 1. Verificar se sourceUrl igual já existe globalmente (Bloquear Direto!)
      if (validSourceUrl) {
        const qSource = query(collection(db, 'ads'), where('sourceUrl', '==', validSourceUrl));
        const snapSource = await getDocs(qSource);
        const dupSourceAd = snapSource.docs.find(docSnap => docSnap.id !== adId);
        if (dupSourceAd) {
          showValidationError('This import link has already been published or imported in another ConnectBoat listing. Duplicate listings are not allowed.');
          return;
        }
      }

      // 2. Buscar outros anúncios do mesmo vendedor para verificação inteligente de duplicidade
      const qSeller = query(collection(db, 'ads'), where('sellerId', '==', user.uid));
      const snapSeller = await getDocs(qSeller);
      const sellerAds = snapSeller.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as any));

      const dupEval = evaluateListingDuplicates(adData, sellerAds, adId);

      adData.isDuplicate = dupEval.isDuplicate;
      adData.duplicateLevel = dupEval.level;
      adData.duplicateReason = dupEval.explanationDetails || dupEval.reason;
      adData.duplicateOf = dupEval.matchedAdId || '';
      adData.duplicateScore = dupEval.score;
      adData.duplicateMatchedFields = dupEval.matchedFields || [];

      // Se for detetado duplicado (confirmado ou possível), exibe o aviso com opções adequadas
      if (dupEval.isDuplicate && dupEval.level !== 'none') {
        setDuplicateWarning({
          show: true,
          level: dupEval.level,
          reason: dupEval.reason,
          explanationDetails: dupEval.explanationDetails,
          matchedFields: dupEval.matchedFields,
          matchedAdId: dupEval.matchedAdId,
          matchedAdTitle: dupEval.matchedAdTitle,
          adData: adData,
          adId: adId,
          score: dupEval.score
        });
        setLoading(false);
        return;
      }

      // Se requerer pagamento (anúncio novo, upgrade de plano ou renovação), encaminhar para Stripe Checkout
      const canUseCourtesy = hasCourtesyForSelectedPlan();
      if (canUseCourtesy) {
        await executeSaveAd(adData, adId, true);
        return;
      }
      if (checkRequiresPayment()) {
        setPendingAdData(adData);
        setShowPaymentModal(true);
        setLoading(false);
        return;
      }

      await executeSaveAd(adData, adId);
    } catch (err: any) {
      console.error('[Submit Ad Exception]', err);
      handleFirestoreError(err, id ? OperationType.UPDATE : OperationType.CREATE, `ads/${id || 'new'}`);
    } finally {
      setLoading(false);
    }
  };

  const saveAdBeforeCheckout = async (finalAdData: any, targetAdId: string) => {
    if (!user) {
      throw new Error('You must be signed in to save this listing before payment.');
    }

    const cleanPayload = sanitizeFirestorePayload(finalAdData);
    const transportPayload = prepareAdPayloadForTransport(cleanPayload, {
      isExisting: Boolean(id && originalAd),
      existingCreatedAt: originalAd?.createdAt,
    });
    const idToken = await user.getIdToken();
    const response = await fetch('/api/stripe/create-checkout-session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        action: 'listing_save',
        adId: targetAdId,
        adData: transportPayload,
      }),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result?.success !== true) {
      throw new Error(result?.errorMessage || result?.error || `Listing save failed (HTTP ${response.status}).`);
    }
  };

  const handleStripeCheckout = async () => {
    if (!pendingAdData) return;
    setLoading(true);
    try {
      // 1. Guardar o anúncio base primeiro no Firestore para termos um ID válido
      const finalizedId = pendingAdData.id || `ad_${user?.uid?.substring(0, 5) || 'user'}_${Date.now()}`;
      const activePlan = isTieredListingCategory(formData.category)
        ? normalizeListingPlan(formData.plan)
        : 'free';
      const payloadToSave = { ...pendingAdData, id: finalizedId, plan: activePlan, status: 'pending' };
      
      await saveAdBeforeCheckout(payloadToSave, finalizedId);

      // 2. Criar sessão de Stripe Hosted Checkout
      if (!user) {
        throw new Error('You must be signed in to start Stripe Checkout.');
      }

      const idToken = await user.getIdToken();
      const analyticsContext = await getGA4ClientContext();

      const res = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({
          itemType: 'ad_listing',
          plan: activePlan,
          country: formData.country,
          category: formData.category,
          adId: finalizedId,
          marketplaceListingType: pendingAdData.marketplaceListingType || null,
          mediaBoostEnabled: !!formData.mediaBoostEnabled && (!originalAd || !originalAd.videoPaid),
          analyticsConsent: hasAnalyticsConsent() && !!analyticsContext,
          analyticsConsentChangedAt: getAnalyticsConsentTimestamp(),
          gaClientId: analyticsContext?.clientId || '',
          gaSessionId: analyticsContext?.sessionId || '',
          successUrl: `${window.location.origin}/create-ad?stripe_success=true&ad_id=${finalizedId}&plan=${activePlan}`,
          cancelUrl: `${window.location.origin}/create-ad?stripe_cancel=true`
        })
      });

      const data = await res.json();
      if (data.success && data.url) {
        window.location.href = data.url;
      } else {
        alert(data.errorMessage || data.error || 'Error starting the Stripe Checkout session.');
        setLoading(false);
      }
    } catch (err: any) {
      console.error('[Stripe Checkout Error]', err);
      alert(err?.message || 'Ocorreu um erro ao ligar ao servidor de pagamentos Stripe.');
      setLoading(false);
    }
  };

  const handleImportAd = async () => {
    const isStaff = isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator';
    if (!isStaff) {
      setImportError('You do not have permission to perform this action.');
      return;
    }

    if (!importUrl.trim()) {
      setImportError('Please paste a listing link.');
      return;
    }

    const regex = /^https?:\/\//i;
    if (!regex.test(importUrl)) {
      setImportError('Please enter a valid link starting with http:// or https://.');
      return;
    }

    setIsImporting(true);
    setImportError(null);
    setImportSuccess(null);

    console.log('[Import Pipeline Stage 1] Initiating import for URL:', importUrl);

    try {
      console.log('[Import Pipeline Stage 2] Sending request to /api/import-ad...');

      if (!user) {
        throw new Error('Authentication required.');
      }

      const idToken = await user.getIdToken();

      const response = await fetch('/api/import-ad', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({
          url: importUrl
        })
      });

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        const textResponse = await response.text();
        console.error('[Import Pipeline Error] Non-JSON response received:', response.status, response.statusText, textResponse.slice(0, 300));
        throw new Error(`[HTTP ${response.status}] Invalid response from API (/api/import-ad). Please try again.`);
      }

      const result = await response.json();

      if (response.ok && result?.success && result?.data) {
        console.log('[Import Pipeline Stage 3] Response received successfully:', result.data);
        const { title, description, price, city, country, category, images } = result.data;
        
        // Match category case-insensitively. If no correspondence, set to empty string for manual selection
        const matchedCategory = categories.find(
          (c: string) => c.toLowerCase() === (category || '').toString().toLowerCase()
        ) || '';

        setFormData(prev => {
          const importedCity = typeof city === 'string' ? city.trim() : '';
          const normalizedCountry = typeof country === 'string' ? country.trim().toLowerCase() : '';
          const importedCountryIsUk = ['united kingdom', 'uk', 'gb', 'great britain', 'reino unido'].includes(normalizedCountry);
          const importedCountryIsPortugal = normalizedCountry === 'portugal' || normalizedCountry === 'pt';

          // Country and city are independent import results. An unknown city must not
          // prevent a valid country returned by the importer from being applied.
          // In UK-only mode, stale profile/localStorage values can never leak Portugal
          // into a newly imported listing.
          let matchedCountry = !enablePortugal
            ? 'United Kingdom'
            : importedCountryIsUk
              ? 'United Kingdom'
              : importedCountryIsPortugal
                ? 'Portugal'
                : prev.country;

          // URL hints are only a last resort when the importer did not identify a
          // country. They never override an explicit country returned by the API.
          if (enablePortugal && !importedCountryIsUk && !importedCountryIsPortugal) {
            const normalizedUrl = importUrl.toLowerCase();
            if (normalizedUrl.includes('olx.pt')) matchedCountry = 'Portugal';
            if (normalizedUrl.includes('gumtree.com') || normalizedUrl.includes('gumtree.co.uk')) {
              matchedCountry = 'United Kingdom';
            }
          }

          const canonicalUkCity = importedCity
            ? UK_CITIES.find(c => c.toLowerCase() === importedCity.toLowerCase())
            : undefined;
          const matchedCity = importedCity
            ? (canonicalUkCity || importedCity)
            : matchedCountry === 'Portugal'
              ? PORTUGAL_CITIES[0]
              : UK_CITIES[0];

          console.log('[Import Pipeline Stage 4] Pre-filling form with extracted nautical and listing data...');

          return {
            ...prev,
            title: title || prev.title,
            description: description ? normalizeDescription(description) : prev.description,
            price: price !== undefined && price !== null ? formatPrice(parsePrice(price)) : prev.price,
            city: matchedCity || prev.city,
            country: matchedCountry || prev.country,
            category: matchedCategory || prev.category, // fallback nicely but keep empty choice as principal
            images: images && Array.isArray(images) && images.length > 0 ? images : prev.images,
            sourceUrl: importUrl,
            contactWhatsapp: '',
            contactPhone: '',
            contactEmail: '',
            sellerPhone: '',
            showWhatsapp: false,
            showPhone: false,
            showEmail: false,
            showEnquiry: false,
            useProfilePhone: false,
            boatType: result.data.boatType !== undefined && result.data.boatType !== null ? result.data.boatType : (prev.boatType || ''),
            manufacturer: result.data.manufacturer ?? '',
            model: result.data.model ?? '',
            year: result.data.year !== undefined && result.data.year !== null ? result.data.year.toString() : '',
            condition: result.data.condition !== undefined && result.data.condition !== null ? result.data.condition : (prev.condition || ''),
            length: result.data.length ?? '',
            beam: result.data.beam ?? '',
            draft: result.data.draft ?? '',
            fuelType: result.data.fuelType ?? '',
            engineBrand: result.data.engineBrand ?? '',
            horsepower:
          result.data.horsepower !== undefined && result.data.horsepower !== null
            ? result.data.horsepower.toString()
            : '',
            engineHours: result.data.engineHours ?? '',
            cabins: result.data.cabins ?? '',
            berths: result.data.berths ?? '',
            bathrooms: result.data.bathrooms ?? '',
            hullMaterial: result.data.hullMaterial ?? '',
            trailerIncluded: result.data.trailerIncluded ?? '',
            vatPaid: result.data.vatPaid ?? '',
            ceCertified: result.data.ceCertified ?? '',
          };
        });

        const detectedMarketplace = getSupportedMarketplace(importUrl);
        const sourceSiteName = detectedMarketplace ? detectedMarketplace.name : getSourceSiteFromUrl(importUrl);

        setImportSuccess(`Listing details imported from ${sourceSiteName}. Please review the information before publishing.`);
      } else {
        const stageMsg = result?.stage ? `[Stage: ${result.stage}] ` : '';
        const errorMsg = result?.error || 'Unable to import listing details. Please fill in manually.';
        console.error('[Import Pipeline Stage Failure]', stageMsg, errorMsg);
        throw new Error(`${stageMsg}${errorMsg}`);
      }
    } catch (err: any) {
      console.error('[Import Pipeline Error]:', err.message || err);
      setImportError(err.message || 'Unable to import listing details. Please fill in manually.');
    } finally {
      setIsImporting(false);
    }
  };

  const isPromoActive = settings?.launchPromoActive === true;
  const isStaff = isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator';

  const isBoatCategory = useMemo(() => {
    if (!formData.category) return true;
    const cat = formData.category.trim();
    const nonBoatCategories = [
      'Boat Parts',
      'Boat Engines',
      'Marine Electronics',
      'Trailers',
      'Marinas',
      'Boat Services',
      'Accessories',
      'Jobs & Crew',
      'Wanted',
      'Peças & Acessórios',
      'Motores',
      'Electrónica Marítima',
      'Serviços',
      'Trabalho/Empregos',
      'Imigração'
    ];
    return !nonBoatCategories.includes(cat);
  }, [formData.category]);

  const isEngineCategory = formData.category === 'Boat Engines' || formData.category === 'Motores';
  const isPartsCategory = formData.category === 'Boat Parts' || formData.category === 'Marine Electronics' || formData.category === 'Trailers' || formData.category === 'Accessories' || formData.category === 'Peças & Acessórios' || formData.category === 'Electrónica Marítima';
  const isJobCategory = formData.category === 'Jobs & Crew' || formData.category === 'Trabalho/Empregos' || formData.category === 'Boat Jobs';
  const isImmigrationCategory = formData.category === 'Imigração';
  const isServiceCategory = formData.category === 'Boat Services' || formData.category === 'Marinas' || formData.category === 'Serviços' || formData.category?.startsWith('Serviços') || formData.category?.includes('Serviços');
  const isDonationCategory = formData.category === '💚 Doações & Solidariedade';

  const previewContactInfo = isExternalSourceListing
    ? 'Original listing'
    : (formData.useProfilePhone ? profile?.phone : formData.contactPhone)?.trim() || '';

  if (fetching) return <div className="text-center py-20">Loading...</div>;

  if (id && editLoadError) {
    return (
      <div className="max-w-xl mx-auto px-4 py-20 text-center">
        <div className="rounded-3xl border border-amber-200 bg-amber-50 p-6 shadow-sm" role="alert">
          <AlertCircle className="mx-auto text-amber-600" size={36} />
          <h1 className="mt-4 text-xl font-black text-slate-900">Unable to verify this listing</h1>
          <p className="mt-2 text-sm font-medium text-slate-700">{editLoadError}</p>
          <div className="mt-6 flex flex-col sm:flex-row justify-center gap-3">
            <button
              type="button"
              onClick={fetchAd}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white hover:bg-indigo-700"
            >
              <RefreshCcw size={16} /> Try again
            </button>
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="rounded-xl border border-slate-300 bg-white px-5 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
            >
              Go back
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {!id && (partnerVoucher || partnerVoucherCode.trim().toUpperCase() === 'FREE90') && (
        <div className={`pointer-events-none fixed bottom-4 left-1/2 -translate-x-1/2 z-[9998] w-[calc(100%-2rem)] max-w-md rounded-2xl border-2 ${normalizeListingPlan(formData.plan) === 'standard' ? 'border-emerald-300 bg-emerald-600' : 'border-amber-300 bg-amber-500'} px-4 py-3 shadow-2xl text-center`} role="status">
          {normalizeListingPlan(formData.plan) === 'standard' ? (
            <p className="text-sm font-black text-white leading-snug">🎉 Your Standard listing will be FREE for 90 days with code FREE90</p>
          ) : (
            <p className="text-sm font-black text-white leading-snug">⚠️ FREE90 covers the Standard plan only — this plan is paid. Switch back to Standard to list free for 90 days.</p>
          )}
        </div>
      )}
      {planCategoryHint && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[9999] w-[calc(100%-2rem)] max-w-md rounded-2xl border-2 border-amber-300 bg-white px-4 py-3 shadow-2xl animate-in fade-in zoom-in-95 duration-200" role="alert" aria-live="assertive">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 w-8 h-8 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <AlertCircle size={18} />
            </div>
            <p className="text-sm font-bold text-slate-800 leading-snug">{planCategoryHint}</p>
          </div>
        </div>
      )}
    <div className="w-full max-w-7xl mx-auto px-2 sm:px-6 lg:px-8 py-3 sm:py-6 overflow-x-hidden">
      <button onClick={() => navigate(-1)} className="flex items-center gap-2 text-slate-500 hover:text-indigo-600 mb-6 font-medium transition-colors cursor-pointer">
        <ChevronLeft size={20} /> Back
      </button>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-8 items-start">
        {/* Left Column: Wizard Form */}
        <div className="lg:col-span-7 xl:col-span-8">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-white p-3.5 sm:p-8 rounded-2xl sm:rounded-3xl shadow-xl border border-slate-100"
          >
            <div className="flex items-start sm:items-center justify-between gap-2 mb-4 sm:mb-6">
              <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
                {id ? 'Edit Listing' : 'New Listing'}
              </h1>
              <span className="text-[10px] sm:text-xs font-bold text-slate-500 bg-slate-100 px-2 sm:px-3 py-1 rounded-full uppercase tracking-wide sm:tracking-wider text-right shrink-0">
                Step {currentStep} of 2 — {currentStep === 1 ? 'Listing' : 'Plan & Payment'}
              </span>
            </div>

            {/* Step Wizard Navigation Header */}
            <div className="mb-5 sm:mb-8 border-b border-slate-200/80 pb-4 sm:pb-6">
              <div className="flex items-center justify-between max-w-xl mx-auto">
                <button
                  type="button"
                  onClick={() => {
                    if (currentStep > 1) setCurrentStep(1);
                  }}
                  className={`flex items-center gap-2 text-xs sm:text-sm font-extrabold transition-all ${
                    currentStep === 1
                      ? 'text-indigo-600'
                      : currentStep > 1
                      ? 'text-slate-800 cursor-pointer hover:text-indigo-600'
                      : 'text-slate-400'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${
                    currentStep === 1 ? 'bg-indigo-600 text-white shadow-md shadow-indigo-200' : currentStep > 1 ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-400'
                  }`}>
                    {currentStep > 1 ? <Check size={16} strokeWidth={3} /> : '1'}
                  </div>
                  <span className="hidden sm:inline">1. Listing</span>
                  <span className="sm:hidden">Listing</span>
                </button>

                <div className={`flex-1 h-1 mx-2 sm:mx-3 rounded-full transition-all ${currentStep >= 2 ? 'bg-emerald-500' : 'bg-slate-100'}`} />

                <button
                  type="button"
                  onClick={() => {
                    if (currentStep < 2) validateStep1AndProceed();
                  }}
                  className={`flex items-center gap-2 text-xs sm:text-sm font-extrabold transition-all ${
                    currentStep === 2
                      ? 'text-indigo-600'
                      : 'text-slate-400'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${
                    currentStep === 2 ? 'bg-indigo-600 text-white shadow-md shadow-indigo-200' : 'bg-slate-100 text-slate-400'
                  }`}>
                    2
                  </div>
                  <span className="hidden sm:inline">2. Plan & Payment</span>
                  <span className="sm:hidden">Payment</span>
                </button>
              </div>
            </div>

        {id && isEditLocked && !isAdmin && (
          <div className="mb-8 p-6 bg-amber-50 border border-amber-200 rounded-3xl" id="edit-locked-warning">
            <h3 className="text-md font-extrabold text-amber-800 flex items-center gap-2 mb-1">
              <span>⚠️</span> Partial Edit Active (Protected Feature Status)
            </h3>
            <p className="text-xs sm:text-sm text-amber-700 leading-relaxed">
              This listing has an <strong>active feature status for over 24 hours</strong>. To ensure community safety and integrity (preventing post-payment product swaps), key fields such as <strong>Title, Images, Category, Location, and Featured Plan</strong> are locked.
            </p>
            <p className="text-xs sm:text-sm text-amber-700 mt-2 leading-relaxed">
              You can still freely modify the <strong>Description, Phone/WhatsApp contact info, or mark as Sold/Closed</strong>. Thank you for your understanding.
            </p>
          </div>
        )}

        {!id && (isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator') && (
          <div className="mb-8 p-6 bg-indigo-50/40 border border-indigo-100/80 rounded-2xl" id="import-ad-section">
            <h3 className="text-md font-bold text-slate-900 flex items-center gap-2 mb-1">
              <Link className="text-indigo-600" size={18} />
              Create listing from URL
            </h3>
            <p className="text-xs sm:text-sm text-slate-500 mb-4">
              Paste the link of an existing listing and we will try to fill in the details automatically.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                placeholder="Paste listing link (e.g. https://...)"
                value={importUrl}
                onChange={(e) => {
                  setImportUrl(e.target.value);
                  setImportError(null);
                  setImportSuccess(null);
                }}
                disabled={isImporting}
                className="flex-1 bg-white border border-slate-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              />
              <button
                type="button"
                onClick={handleImportAd}
                disabled={isImporting}
                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold px-6 py-3 rounded-xl text-sm transition-all shadow-md hover:shadow-lg flex items-center justify-center gap-2 disabled:bg-indigo-400 disabled:cursor-not-allowed cursor-pointer"
              >
                {isImporting ? (
                  <>
                    <RefreshCcw className="animate-spin text-white" size={16} />
                    Importing...
                  </>
                ) : (
                  'Import Data'
                )}
              </button>
            </div>
            
            {importError && (
              <div className="mt-3 text-xs text-rose-600 font-bold flex items-center gap-1">
                <AlertCircle size={14} className="shrink-0" />
                {importError}
              </div>
            )}
            
            {importSuccess && (
              <div className="mt-3 text-xs text-emerald-600 font-bold flex items-center gap-1">
                <Check size={14} className="shrink-0" />
                {importSuccess}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} onChangeCapture={handleAdCreationChange} className="space-y-8">
          {formError && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-5 bg-rose-50 border-2 border-rose-200 text-rose-800 rounded-2xl flex items-start justify-between gap-3 shadow-sm"
              id="form-error-banner"
            >
              <div className="flex items-start gap-3">
                <AlertCircle className="text-rose-600 shrink-0 mt-0.5" size={20} />
                <button
                  type="button"
                  onClick={() => navigateToValidationError()}
                  className="text-left"
                  aria-label={formErrorFieldId ? 'Go to the field with this validation error' : undefined}
                >
                  <h4 className="text-sm font-bold text-rose-900">Validation Notice</h4>
                  <p className="text-xs text-rose-700 mt-0.5 leading-relaxed font-medium">{formError}</p>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setFormError(null)}
                className="text-rose-500 hover:text-rose-700 p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </motion.div>
          )}

          {formData.sourceUrl && (
            <div className="p-4 bg-emerald-50 border border-emerald-100 rounded-2xl flex items-start gap-3">
              <Check className="text-emerald-600 shrink-0 mt-0.5" size={18} id="import-banner" />
              <div className="text-xs sm:text-sm text-slate-600">
                This listing was imported from {getSourceSiteFromUrl(formData.sourceUrl)}. The contact button will direct to the original listing.
              </div>
            </div>
          )}

          {!id && isAdministrator && (
            <div className="p-5 bg-indigo-50/70 border-2 border-indigo-200 rounded-3xl space-y-3" id="admin-listing-options">
              <div>
                <h3 className="text-sm font-black text-slate-900">Administrator options</h3>
                <p className="text-xs text-slate-600 mt-1">
                  Optional, for this new listing only. Leave unticked to publish as normal.
                </p>
              </div>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adminListingOptions.enableOwnerClaim}
                  onChange={(event) => setAdminListingOptions(prev => ({
                    ...prev,
                    enableOwnerClaim: event.target.checked,
                  }))}
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-black text-slate-900">Enable Owner Claim</span>
                  <span className="mt-0.5 block text-xs font-medium leading-relaxed text-slate-600">
                    The owner can claim this listing. Direct contact stays hidden until the claim is approved.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adminListingOptions.priceOnRequest}
                  onChange={(event) => setAdminListingOptions(prev => ({
                    ...prev,
                    priceOnRequest: event.target.checked,
                  }))}
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-black text-slate-900">Price on Request</span>
                  <span className="mt-0.5 block text-xs font-medium leading-relaxed text-slate-600">
                    Show “Price on Request” instead of the numeric price.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adminListingOptions.automaticallyApproveListing}
                  onChange={(event) => setAdminListingOptions(prev => ({
                    ...prev,
                    automaticallyApproveListing: event.target.checked,
                  }))}
                  className="mt-0.5 h-5 w-5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-black text-slate-900">Automatically Approve Listing</span>
                  <span className="mt-0.5 block text-xs font-medium leading-relaxed text-slate-600">
                    Publish immediately, without approving it afterwards in Manage Listings.
                  </span>
                </span>
              </label>
            </div>
          )}

          {/* STEP 1 OF 2: LISTING */}
          {currentStep === 1 && (
            <motion.div
              key="step-1"
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              className="space-y-4"
            >
              {/* Listing Intent Toggle */}
              <div className="bg-slate-50 dark:bg-slate-800/60 p-3 sm:p-4 rounded-2xl border-2 border-slate-100 dark:border-slate-700/80 space-y-3">
                <label className="block text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Listing Purpose <span className="text-red-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={formData.category === 'Boats for Sale'}
                    onClick={() => setFormData(prev => ({
                      ...prev,
                      listingIntent: 'sale',
                      category: 'Boats for Sale',
                      plan: prev.plan === 'free' ? 'standard' : prev.plan
                    }))}
                    className={`relative p-2.5 rounded-xl border-2 flex items-center justify-center gap-2.5 transition-all cursor-pointer font-bold text-sm ${
                      formData.category === 'Boats for Sale'
                        ? 'bg-sky-600 text-white border-sky-600 shadow-md listing-purpose-selected'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-sky-400'
                    }`}
                  >
                    <Tag size={18} />
                    <span>Boat for Sale</span>
                    {formData.category === 'Boats for Sale' && <Check aria-hidden="true" className="absolute right-2 top-2 text-emerald-200" size={14} strokeWidth={3} />}
                  </button>

                  <button
                    type="button"
                    aria-pressed={formData.listingIntent === 'hire'}
                    onClick={() => setFormData(prev => ({
                      ...prev,
                      listingIntent: 'hire',
                      category: 'Boats for Hire',
                      plan: prev.plan === 'free' ? 'standard' : prev.plan
                    }))}
                    className={`relative p-2.5 rounded-xl border-2 flex items-center justify-center gap-2.5 transition-all cursor-pointer font-bold text-sm ${
                      formData.listingIntent === 'hire'
                        ? 'bg-sky-600 text-white border-sky-600 shadow-md listing-purpose-selected'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-sky-400'
                    }`}
                  >
                    <Anchor size={18} />
                    <span>Boat for Hire</span>
                    {formData.listingIntent === 'hire' && <Check aria-hidden="true" className="absolute right-2 top-2 text-emerald-200" size={14} strokeWidth={3} />}
                  </button>
                </div>
              </div>
              {courtesyCredit?.status === 'available' && !id && (
                <div className="mb-4 rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-indigo-950">
                  <p className="text-sm font-black">Courtesy Listing Credit</p>
                  <p className="mt-1 text-xs font-medium text-indigo-800">
                    You have 1 complimentary paid listing available. Boats use Premium; other eligible categories keep their selected paid plan or listing type.
                  </p>
                  {formData.mediaBoostEnabled && (
                    <p className="mt-2 text-xs font-bold text-amber-700">
                      Media Boost is a separate paid extra. Turn it off to use this courtesy without checkout.
                    </p>
                  )}
                </div>
              )}

              {/* Listing plans: three boat plans + one clearly separated Marketplace option */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    Choose Listing Plan
                  </label>
                  <span className="text-[10px] font-semibold text-slate-400">
                    {isBoatServiceCategory(formData.category)
                      ? 'Choose the visibility level for your marine service'
                      : 'Boat plans and Marketplace are separate listing types'}
                  </span>
                </div>

                <div className={`grid grid-cols-2 ${isBoatServiceCategory(formData.category) ? 'sm:grid-cols-3' : 'sm:grid-cols-2 lg:grid-cols-4'} gap-2 sm:gap-2`}>
                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handleBoatPlanCardClick('standard')}
                    className={`relative min-h-[144px] sm:min-h-[108px] p-2.5 sm:p-2.5 rounded-xl border-2 text-left transition-all ${
                      !isTieredListingCategory(formData.category)
                        ? 'border-slate-200 bg-slate-50 opacity-70 cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/40'
                        : normalizeListingPlan(formData.plan) === 'standard'
                          ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100'
                          : 'border-slate-200 bg-white hover:border-emerald-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-base">🛥️</span>
                      {isTieredListingCategory(formData.category) && normalizeListingPlan(formData.plan) === 'standard' && (
                        <span className="w-4 h-4 rounded-full bg-emerald-500 text-white text-[10px] flex items-center justify-center">✓</span>
                      )}
                    </div>
                    <div className="mt-1">
                      <p className="font-black text-sm sm:text-xs text-slate-900 leading-tight">{isBoatServiceCategory(formData.category) ? 'Basic' : 'Standard'}</p>
                      <p className="text-[11px] sm:text-[10px] text-slate-600 mt-1 sm:mt-0.5">
                        {getPhotoLimit(formData.category || 'Boats for Sale', 'standard')} photos
                      </p>
                      <p className="text-[11px] sm:text-[10px] font-bold text-slate-600 mt-1 sm:mt-0.5">
                        {getPlanDurationDays(settings, 'standard', formData.category)} days
                      </p>
                    </div>
                    <p className="font-black text-base sm:text-sm mt-2 sm:mt-1 text-emerald-700">
                      {isBoatServiceCategory(formData.category) ? 'FREE' : `£${getPlanPrice('standard').toFixed(2)}`}
                    </p>
                    <p className="text-[9px] sm:text-[8px] text-slate-500 mt-1 leading-tight">{isBoatServiceCategory(formData.category) ? 'Boat Services' : 'Boats for Sale / Hire'}</p>
                  </button>

                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handleBoatPlanCardClick('featured')}
                    className={`relative min-h-[144px] sm:min-h-[108px] p-2.5 sm:p-2.5 rounded-xl border-2 text-left transition-all ${
                      !isTieredListingCategory(formData.category)
                        ? 'border-slate-200 bg-slate-50 opacity-70 cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/40'
                        : normalizeListingPlan(formData.plan) === 'featured'
                          ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-100'
                          : 'border-slate-200 bg-white hover:border-amber-300'
                    }`}
                  >
                    <div className="absolute -top-2 left-1/2 -translate-x-1/2 bg-amber-500 text-white text-[7px] sm:text-[8px] font-black px-2 py-0.5 rounded-full uppercase whitespace-nowrap">
                      Featured
                    </div>
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-base">⭐</span>
                      {isTieredListingCategory(formData.category) && normalizeListingPlan(formData.plan) === 'featured' && (
                        <span className="w-4 h-4 rounded-full bg-amber-500 text-white text-[10px] flex items-center justify-center">✓</span>
                      )}
                    </div>
                    <div className="mt-1">
                      <p className="font-black text-sm sm:text-xs text-slate-900 leading-tight">Featured</p>
                      <p className="text-[11px] sm:text-[10px] text-slate-600 mt-1 sm:mt-0.5">
                        {getPhotoLimit(formData.category || 'Boats for Sale', 'featured')} photos
                      </p>
                      <p className="text-[11px] sm:text-[10px] font-bold text-slate-600 mt-1 sm:mt-0.5">
                        {getPlanDurationDays(settings, 'featured', formData.category)} days
                      </p>
                    </div>
                    <p className="font-black text-base sm:text-sm mt-2 sm:mt-1 text-amber-600">
                      £{(isBoatServiceCategory(formData.category) ? getServicePlanPrice('featured') : getPlanPrice('featured')).toFixed(2)}
                    </p>
                    <p className="text-[9px] sm:text-[8px] text-slate-500 mt-1 leading-tight">{isBoatServiceCategory(formData.category) ? 'Boat Services' : 'Boats for Sale / Hire'}</p>
                  </button>

                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handleBoatPlanCardClick('premium')}
                    className={`relative min-h-[144px] sm:min-h-[108px] p-2.5 sm:p-2.5 rounded-xl border-2 text-left transition-all ${
                      !isTieredListingCategory(formData.category)
                        ? 'border-slate-200 bg-slate-50 opacity-70 cursor-pointer hover:border-indigo-300 hover:bg-indigo-50/40'
                        : normalizeListingPlan(formData.plan) === 'premium'
                          ? 'border-indigo-600 bg-indigo-50 ring-2 ring-indigo-100'
                          : 'border-slate-200 bg-white hover:border-indigo-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-base">👑</span>
                      {isTieredListingCategory(formData.category) && normalizeListingPlan(formData.plan) === 'premium' && (
                        <span className="w-4 h-4 rounded-full bg-indigo-600 text-white text-[10px] flex items-center justify-center">✓</span>
                      )}
                    </div>
                    <div className="mt-1">
                      <p className="font-black text-sm sm:text-xs text-slate-900 leading-tight">Premium</p>
                      <p className="text-[11px] sm:text-[10px] text-slate-600 mt-1 sm:mt-0.5">
                        {getPhotoLimit(formData.category || 'Boats for Sale', 'premium')} photos
                      </p>
                      <p className="text-[11px] sm:text-[10px] font-bold text-slate-600 mt-1 sm:mt-0.5">
                        {getPlanDurationDays(settings, 'premium', formData.category)} days
                      </p>
                    </div>
                    <p className="font-black text-base sm:text-sm mt-2 sm:mt-1 text-indigo-600">
                      £{(isBoatServiceCategory(formData.category) ? getServicePlanPrice('premium') : getPlanPrice('premium')).toFixed(2)}
                    </p>
                    <p className="text-[9px] sm:text-[8px] text-slate-500 mt-1 leading-tight">{isBoatServiceCategory(formData.category) ? 'Boat Services' : 'Boats for Sale / Hire'}</p>
                  </button>

                  {!isBoatServiceCategory(formData.category) && (
                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => {
                      if (!isAdmin && isEditLocked) return;
                      const alreadyMarketplace = isMarketplaceListingCategory(formData.category);
                      setFormData(prev => ({
                        ...prev,
                        category: alreadyMarketplace ? prev.category : '',
                        plan: 'free',
                        images: prev.images.slice(0, 3)
                      }));
                      if (!alreadyMarketplace) {
                        guideToCategory(
                          hasMarketplaceFreeBenefit()
                            ? 'Free Marketplace is only for Parts, Engines, Electronics, Trailers, Accessories, Marinas and Wanted. Choose one of these categories below.'
                            : `Marketplace listings are £${getMarketplaceAdditionalPrice().toFixed(2)} and are only for Marketplace categories. Choose the correct category below.`
                        );
                      }
                    }}
                    className={`relative min-h-[144px] sm:min-h-[108px] p-2.5 sm:p-2.5 rounded-xl border-2 text-left transition-all cursor-pointer ${
                      isMarketplaceListingCategory(formData.category) && formData.plan === 'free'
                        ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-100'
                        : 'border-slate-200 bg-white hover:border-emerald-400 hover:bg-emerald-50/40'
                    }`}
                  >
                    <div className="absolute -top-2 left-1/2 -translate-x-1/2 bg-emerald-600 text-white text-[7px] sm:text-[8px] font-black px-2 py-0.5 rounded-full uppercase whitespace-nowrap">
                      Marketplace Only
                    </div>
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-base">🧰</span>
                      {isMarketplaceListingCategory(formData.category) && formData.plan === 'free' && (
                        <span className="w-4 h-4 rounded-full bg-emerald-600 text-white text-[10px] flex items-center justify-center">✓</span>
                      )}
                    </div>
                    <div className="mt-1">
                      <p className="font-black text-sm sm:text-xs text-slate-900 leading-tight">
                        {hasMarketplaceFreeBenefit() ? 'Free Marketplace' : 'Marketplace'}
                      </p>
                      <p className="text-[11px] sm:text-[10px] text-slate-600 mt-1 sm:mt-0.5">Up to 3 photos</p>
                      <p className="text-[11px] sm:text-[10px] font-bold text-slate-600 mt-1 sm:mt-0.5">
                        {getPlanDurationDays(settings, 'standard', formData.category)} days
                      </p>
                    </div>
                    <p className="font-black text-sm sm:text-sm mt-2 sm:mt-1 text-emerald-700 leading-tight">
                      {hasMarketplaceFreeBenefit()
                        ? 'FREE — FIRST LISTING'
                        : `£${getMarketplaceAdditionalPrice().toFixed(2)} PER LISTING`}
                    </p>
                    <p className="text-[9px] sm:text-[8px] font-semibold text-slate-600 mt-1 leading-tight">
                      Parts, engines, electronics, trailers, accessories, marinas & wanted only
                    </p>
                  </button>
                  )}
                </div>

                {isPaidBoatListingCategory(formData.category) ? (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2">
                    <p className="text-[10px] sm:text-xs font-bold text-indigo-800">
                      🧰 Marketplace is for Parts, Engines, Electronics, Trailers, Accessories, Marinas and Wanted only. Boat Services has its own Basic, Featured and Premium plans.
                    </p>
                  </div>
                ) : isBoatServiceCategory(formData.category) ? (
                  <div className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2">
                    <p className="text-[10px] sm:text-xs font-bold text-sky-800">
                      ⚙️ Boat Services: Basic is FREE. Featured is £{getServicePlanPrice('featured').toFixed(2)} and Premium is £{getServicePlanPrice('premium').toFixed(2)} for {getPlanDurationDays(settings, formData.plan, formData.category)} days.
                    </p>
                    <p className="text-[9px] sm:text-[10px] text-sky-700 mt-0.5">
                      Basic: 3 photos • Featured: 6 photos • Premium: 10 photos. Paid tiers receive higher priority in Boat Services results.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
                    <p className="text-[10px] sm:text-xs font-bold text-emerald-800">
                      {hasMarketplaceFreeBenefit()
                        ? '✓ Your first Marketplace listing is FREE and includes up to 3 photos.'
                        : `✓ Your free Marketplace listing has already been used. Marketplace listings are £${getMarketplaceAdditionalPrice().toFixed(2)} each and include up to 3 photos.`}
                    </p>
                    <p className="text-[9px] sm:text-[10px] text-emerald-700 mt-0.5">
                      Marketplace applies only to Parts, Engines, Electronics, Trailers, Accessories, Marinas and Wanted listings — never to Boats for Sale or Hire.
                    </p>
                  </div>
                )}

                <div className="flex items-center justify-between gap-3 px-1">
                  <span className="text-[10px] text-slate-500">
                    Selected: <strong className="text-slate-700">
                      {isPaidBoatListingCategory(formData.category)
                        ? (normalizeListingPlan(formData.plan) === 'premium'
                            ? 'Premium Featured'
                            : normalizeListingPlan(formData.plan) === 'featured'
                              ? 'Featured Listing'
                              : 'Standard Listing')
                        : isBoatServiceCategory(formData.category)
                          ? (normalizeListingPlan(formData.plan) === 'premium' ? 'Boat Services Premium' : normalizeListingPlan(formData.plan) === 'featured' ? 'Boat Services Featured' : 'Boat Services Basic — FREE')
                          : (hasMarketplaceFreeBenefit() ? 'Free Marketplace' : `Marketplace £${getMarketplaceAdditionalPrice().toFixed(2)}`)}
                    </strong>
                  </span>
                  <span className="text-[10px] font-bold text-indigo-600">
                    Photo limit: {maxAllowed}
                  </span>
                </div>
              </div>

              {/* 1. Photos */}
              <div id="sec-images-upload" className="space-y-3 scroll-mt-28">
                <div className="flex justify-between items-end">
                  <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">
                    Photos *
                  </label>
                  <span className="text-xs font-bold text-slate-400">
                    {formData.images.length} of {maxAllowed} photos
                  </span>
                </div>
                
                <div className="flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1 scrollbar-none sm:grid sm:grid-cols-4 md:grid-cols-5 sm:overflow-visible sm:pb-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                    disabled={uploading}
                  />
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleImageUpload}
                    className="hidden"
                    disabled={uploading}
                  />
                  <AnimatePresence mode="popLayout">
                    {formData.images.map((url, index) => (
                      url && (
                        <motion.div
                          key={url}
                          initial={{ opacity: 0, scale: 0.9 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.8 }}
                          layout
                          className="relative shrink-0 w-[31%] min-w-[31%] sm:w-full sm:min-w-0 aspect-square bg-slate-100 rounded-xl overflow-hidden group border border-slate-200 select-none snap-start"
                        >
                          <img 
                            src={url} 
                            alt={`Preview ${index}`} 
                            className={formData.listingType === 'informativo' ? "w-full h-full object-contain p-2 bg-slate-50" : "w-full h-full object-cover"} 
                            style={index === 0 && formData.listingType !== 'informativo' ? getAdImageStyle(imagePositionX, imagePositionY, imageZoom) : undefined} 
                          />

                          {/* Compact Delete Button */}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeImage(index);
                            }}
                            className="absolute top-1.5 right-1.5 w-6 h-6 bg-red-500 hover:bg-red-600 text-white rounded-full flex items-center justify-center shadow-md z-20 cursor-pointer active:scale-90 transition-transform"
                            title="Remove photo"
                            aria-label="Remove photo"
                          >
                            <X size={12} strokeWidth={3} />
                          </button>

                          {/* Compact Main Badge / Secondary Photo Controls */}
                          {index === 0 ? (
                            <div className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 bg-indigo-600/95 text-white text-[8px] sm:text-[9px] font-black px-2 py-1 rounded-full uppercase tracking-wide z-10 shadow-md backdrop-blur-sm">
                              <span>★</span>
                              <span>Main</span>
                            </div>
                          ) : (
                            <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 flex items-center gap-1 z-10">
                                {index > 1 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      moveImage(index, 'left');
                                    }}
                                    className="w-6 h-6 bg-slate-900/75 hover:bg-slate-900 text-white rounded-full flex items-center justify-center shadow-sm backdrop-blur-sm cursor-pointer active:scale-90 transition-transform"
                                    title="Move left"
                                    aria-label="Move photo left"
                                  >
                                    <ChevronLeft size={13} strokeWidth={2.5} />
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAsMainImage(index);
                                  }}
                                  className="w-7 h-7 bg-indigo-600/95 hover:bg-indigo-500 text-white rounded-full flex items-center justify-center shadow-md backdrop-blur-sm cursor-pointer active:scale-90 transition-transform"
                                  title="Set as Main Photo"
                                  aria-label="Set as Main Photo"
                                >
                                  <span className="text-[15px] leading-none">☆</span>
                                </button>

                                {index < formData.images.length - 1 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      moveImage(index, 'right');
                                    }}
                                    className="w-6 h-6 bg-slate-900/75 hover:bg-slate-900 text-white rounded-full flex items-center justify-center shadow-sm backdrop-blur-sm cursor-pointer active:scale-90 transition-transform"
                                    title="Move right"
                                    aria-label="Move photo right"
                                  >
                                    <ChevronRight size={13} strokeWidth={2.5} />
                                  </button>
                                )}
                              </div>
                          )}
                        </motion.div>
                      )
                    ))}
                  </AnimatePresence>

                  {formData.images.length < maxAllowed && (
                    <button
                      type="button"
                      onClick={() => setShowPhotoSourceMenu(true)}
                      onDragOver={handleDragOver}
                      onDragLeave={handleDragLeave}
                      onDrop={handleDrop}
                      disabled={uploading}
                      className={`shrink-0 w-[31%] min-w-[31%] sm:w-full sm:min-w-0 aspect-square border-2 border-dashed rounded-xl flex items-center justify-center relative transition-colors duration-200 group disabled:opacity-50 disabled:cursor-not-allowed snap-start ${
                        isDragging
                          ? 'border-indigo-500 bg-indigo-50/50 text-indigo-600 scale-[1.02]'
                          : 'bg-slate-50 border-slate-200 hover:border-indigo-400 hover:bg-slate-100/50'
                      }`}
                    >
                      <div className="text-center p-2">
                        {uploading ? (
                          <div className="flex flex-col items-center gap-2">
                            <RefreshCcw className="animate-spin text-indigo-600" size={24} />
                            <span className="text-xs font-bold text-indigo-600">Uploading...</span>
                          </div>
                        ) : (
                          <>
                            <Plus className={`mx-auto mb-1 transition-colors ${isDragging ? 'text-indigo-600' : 'text-slate-300 group-hover:text-indigo-400'}`} size={24} />
                            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-tighter">
                              {isDragging ? 'Drop here' : 'Drag or Click'}
                            </p>
                            <p className="text-[9px] text-slate-400 mt-0.5 uppercase tracking-tighter font-semibold">
                              (Photos)
                            </p>
                          </>
                        )}
                      </div>
                    </button>
                  )}
                </div>
                <div className={`text-[11px] font-bold rounded-xl px-3 py-2 border ${
                  isTieredListingCategory(formData.category)
                    ? 'text-indigo-700 bg-indigo-50 border-indigo-100'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}>
                  {isPaidBoatListingCategory(formData.category)
                    ? `📷 Your ${normalizeListingPlan(formData.plan)} plan allows up to ${maxAllowed} photos.`
                    : isBoatServiceCategory(formData.category)
                      ? `⚙️ Boat Services ${normalizeListingPlan(formData.plan) === 'standard' ? 'Basic' : normalizeListingPlan(formData.plan)} includes up to ${maxAllowed} photos.`
                      : `✓ Marketplace listing — this category includes up to 3 photos.`}
                </div>
                <p className="text-[10px] text-slate-400 font-medium">
                  * First photo is the cover photo. Use arrows or &quot;Set as Main&quot; to reorder photos. Max 5MB per file.
                </p>
              </div>

              {/* Media Boost Optional Add-on Block */}
              <div id="media-boost-section" className="p-6 bg-gradient-to-br from-indigo-50/80 via-white to-sky-50/60 border-2 border-indigo-200/90 rounded-3xl space-y-4 shadow-sm relative overflow-hidden">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="bg-indigo-600 text-white p-1.5 rounded-xl text-xs font-black shadow-sm flex items-center justify-center">
                        📹
                      </span>
                      <h3 className="text-base font-black text-slate-900">
                        Media Boost — +£2.00
                      </h3>
                      <span className="text-[10px] font-extrabold bg-indigo-100 text-indigo-700 px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                        Optional Extra
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 font-medium max-w-xl leading-relaxed">
                      {isBoatServiceCategory(formData.category)
                        ? '“Add a video of up to 60 seconds to showcase your marine service or business and attract more customers.”'
                        : '“Add a video of up to 60 seconds to showcase your boat and increase buyer or renter confidence.”'}
                    </p>
                  </div>

                  <label className="relative inline-flex items-center cursor-pointer shrink-0 mt-1 select-none">
                    <input
                      type="checkbox"
                      checked={formData.mediaBoostEnabled}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setFormData(prev => ({ ...prev, mediaBoostEnabled: checked }));
                        if (!checked && videoUploading) {
                          handleCancelVideoUpload();
                        }
                      }}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                  </label>
                </div>

                {formData.mediaBoostEnabled && (
                  <div className="pt-4 border-t border-indigo-100/90 space-y-3">
                    {formData.videoUrl ? (
                      <div className="p-4 bg-white border border-indigo-200 rounded-2xl flex items-center justify-between gap-4 shadow-sm">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-12 h-12 bg-indigo-50 rounded-xl flex items-center justify-center text-indigo-600 shrink-0 text-xl">
                            🎬
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-800 truncate">Video attached to listing</p>
                            <div className="flex items-center gap-2 text-[11px] text-slate-500 font-medium flex-wrap mt-0.5">
                              {formData.videoDurationSeconds && <span>⏱️ {formData.videoDurationSeconds}s</span>}
                              {formData.videoFileSize && <span>• 📁 {(formData.videoFileSize / (1024 * 1024)).toFixed(1)} MB</span>}
                              <span className="text-emerald-600 font-bold">✅ Video Ready</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <a
                            href={formData.videoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-xl transition-all"
                          >
                            Preview
                          </a>
                          <button
                            type="button"
                            onClick={handleRemoveVideo}
                            className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 font-bold text-xs rounded-xl transition-all"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : videoUploading ? (
                      <div className="p-4 bg-white border border-indigo-200 rounded-2xl space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-slate-700 flex items-center gap-2">
                            <RefreshCcw className="animate-spin text-indigo-600" size={14} />
                            Uploading video... {videoUploadProgress}%
                          </span>
                          <button
                            type="button"
                            onClick={handleCancelVideoUpload}
                            className="text-xs font-bold text-rose-600 hover:underline"
                          >
                            Cancel
                          </button>
                        </div>
                        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-indigo-600 transition-all duration-300"
                            style={{ width: `${videoUploadProgress}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <label className="block border-2 border-dashed border-indigo-200 hover:border-indigo-400 bg-white hover:bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer transition-all">
                          <input
                            type="file"
                            accept="video/mp4,video/quicktime,video/webm"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleVideoFileSelect(file);
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                          <div className="flex flex-col items-center gap-1.5">
                            <div className="w-10 h-10 bg-indigo-50 rounded-full flex items-center justify-center text-indigo-600">
                              <Upload size={20} />
                            </div>
                            <p className="text-xs font-bold text-slate-800">
                              Click to upload video
                            </p>
                            <p className="text-[11px] text-slate-500 font-medium">
                              MP4, MOV or WebM • Max 60 seconds • Max 150 MB
                            </p>
                          </div>
                        </label>
                      </div>
                    )}

                    {videoError && (
                      <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold flex items-center gap-2">
                        <AlertCircle size={16} className="shrink-0" />
                        <span>{videoError}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 2. Listing Title */}
              <div className="space-y-2">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Listing Title *</label>
                <div className="relative">
                  <Tag className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={17} />
                  <input
                    id="txt-ad-title"
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    required
                    disabled={!isAdmin && isEditLocked}
                    className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border-2 border-slate-100 rounded-xl focus:border-indigo-600 focus:bg-white outline-none transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                    placeholder="Ex: Princess V48 Yacht (2021)"
                  />
                </div>
              </div>

              {/* 3. Description */}
              <div className="space-y-2">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Description *</label>
                <div className="relative">
                  <FileText className="absolute left-3 top-3 text-slate-400" size={17} />
                  <textarea
                    id="txt-description"
                    value={formData.description}
                    onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                    required
                    rows={3}
                    className="w-full pl-10 pr-3 py-2.5 bg-slate-50 border-2 border-slate-100 rounded-xl focus:border-indigo-600 focus:bg-white outline-none transition-all resize-none"
                    placeholder="Describe item condition, history, included accessories, etc."
                  />
                </div>
              </div>

              {(isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator') && (
                <div className="space-y-2 rounded-2xl border border-indigo-100 bg-indigo-50/40 p-4">
                  <label className="text-sm font-bold text-slate-700 uppercase tracking-wider flex items-center gap-2">
                    <ExternalLink size={16} className="text-indigo-600" />
                    Original Listing URL
                    <span className="text-[10px] normal-case tracking-normal text-indigo-600 bg-indigo-100 px-2 py-0.5 rounded-full">Admin / Moderator</span>
                  </label>
                  <input
                    type="url"
                    value={formData.moreInfoUrl}
                    onChange={(e) => setFormData({ ...formData, moreInfoUrl: e.target.value })}
                    placeholder="https://original-marketplace.com/listing/..."
                    className="w-full px-3 py-2.5 bg-white border-2 border-slate-100 rounded-xl focus:border-indigo-600 outline-none transition-all font-medium"
                  />
                  <p className="text-[11px] text-slate-500 font-medium">
                    When filled in, this listing is treated as external. WhatsApp, Phone and Email are disabled, and visitors are directed to the original listing.
                  </p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
              {/* 4. Category */}
              <div className="space-y-1.5">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Category *</label>
                <select
                  id="listing-category"
                  value={formData.category}
                  disabled={!isAdmin && isEditLocked}
                  onChange={(e) => {
                    const cat = e.target.value;
                    setPlanCategoryHint(null);
                    setCategoryAttention(false);
                    const tieredListing = isTieredListingCategory(cat);
                    const nextPlan: typeof formData.plan = tieredListing
                      ? (formData.plan === 'free' ? 'standard' : formData.plan)
                      : 'free';
                    setFormData(prev => ({
                      ...prev,
                      category: cat,
                      plan: nextPlan,
                      images: tieredListing ? prev.images.slice(0, getPhotoLimit(cat, nextPlan)) : prev.images.slice(0, 3)
                    }));
                  }}
                  className={`w-full px-3 py-2.5 bg-slate-50 border-2 rounded-xl focus:border-indigo-600 focus:bg-white outline-none transition-all font-medium ${
                    categoryAttention
                      ? 'border-amber-500 ring-4 ring-amber-200 animate-pulse bg-amber-50'
                      : 'border-slate-100'
                  }`}
                >
                  <option value="">Select a category...</option>
                  {categories
                    .filter(c => {
                      const isStaffOnly = c === 'Imigração' || c === 'Trabalho/Empregos';
                      if (isStaffOnly) {
                        return isAdmin || isModerator || profile?.role === 'admin' || profile?.role === 'moderator';
                      }
                      return true;
                    })
                    .map((c, index) => <option key={`category-${c}-${index}`} value={c}>{c}</option>)}
                </select>

                {formData.category && isMarketplaceListingCategory(formData.category) && (
                  <div className="mt-2.5 rounded-2xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 flex items-start gap-3">
                    <div className="w-12 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black shrink-0 text-xs">
                      {hasMarketplaceFreeBenefit() ? 'FREE' : `£${getMarketplaceAdditionalPrice().toFixed(2)}`}
                    </div>
                    <div>
                      <p className="text-sm font-black text-emerald-900">
                        {hasMarketplaceFreeBenefit() ? 'FIRST MARKETPLACE LISTING FREE' : 'MARKETPLACE LISTING'}
                      </p>
                      <p className="text-xs font-semibold text-emerald-700 mt-0.5">
                        {hasMarketplaceFreeBenefit()
                          ? `${formData.category} is eligible for your one-time free Marketplace listing and includes up to 3 photos.`
                          : `${formData.category} costs £${getMarketplaceAdditionalPrice().toFixed(2)} per listing and includes up to 3 photos.`}
                        {' '}Boats for Sale and Boats for Hire always require a boat listing plan.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* 5. Price */}
              {formData.category === '💚 Doações & Solidariedade' ? (
                <div className="space-y-1.5">
                  <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Price</label>
                  <div className="w-full px-3 py-2.5 bg-emerald-50 border-2 border-emerald-150 text-emerald-800 rounded-xl font-extrabold flex items-center gap-2 select-none">
                    <span>💚 Free (Community Donation)</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">
                    Price ({formData.country === 'Reino Unido' ? '£' : '€'})
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xl select-none leading-none z-10">
                      {formData.country === 'Reino Unido' ? '£' : '€'}
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={formData.price}
                      onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border-2 border-slate-100 rounded-xl focus:border-indigo-600 focus:bg-white outline-none transition-all font-bold text-slate-800"
                      placeholder="Ex: 799,950"
                    />
                  </div>
                </div>
              )}

              </div>

              <div id="city-location-section" className="grid grid-cols-2 gap-2.5 scroll-mt-28">
              {/* Region */}
              <div className="space-y-1.5">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Region *</label>
                <div className="relative">
                  <select
                    value={formData.region}
                    disabled={!isAdmin && isEditLocked}
                    onChange={(e) => {
                      const newRegion = e.target.value;
                      const regionCities = CITIES_BY_REGION[newRegion] || UK_CITIES;
                      setFormData(prev => ({
                        ...prev,
                        region: newRegion,
                        city: regionCities.includes(prev.city) ? prev.city : (regionCities[0] || 'Southampton')
                      }));
                    }}
                    className="w-full px-3 py-2.5 bg-slate-50 border-2 border-slate-100 rounded-xl font-bold text-slate-800 outline-none cursor-pointer appearance-none shadow-sm hover:border-slate-200 transition-all font-sans disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {UK_REGIONS.map(reg => (
                      <option key={reg} value={reg} className="font-bold text-slate-900 bg-white">
                        {reg}
                      </option>
                    ))}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-slate-400 font-bold select-none">
                    ▼
                  </div>
                </div>
              </div>

              {/* City / Town */}
              <div className="space-y-1.5">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">City / Town *</label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 z-10" size={20} />
                  <SearchableCitySelect
                    value={formData.city}
                    disabled={!isAdmin && isEditLocked}
                    onChange={(val) => setFormData(prev => ({ ...prev, city: val, region: prev.region || getRegionForCity(val) }))}
                    placeholder="e.g. Southampton, Glasgow, Cardiff..."
                    region={formData.region}
                  />
                </div>
              </div>

              </div>

              {/* 8. Contact Options */}
              <div id="contact-options-section" className="space-y-3 p-3.5 bg-slate-50 border-2 border-slate-100 rounded-xl">
                <div className="flex items-center justify-between gap-3">
                  <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wider">Contact Options</h4>
                  <span className="text-[10px] font-semibold text-slate-500">
                    {isExternalSourceListing ? 'External listing — direct contacts disabled' : 'Tick the methods you want shown publicly'}
                  </span>
                </div>

                {isExternalSourceListing && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2.5 text-xs font-semibold text-indigo-800">
                    <ExternalLink size={16} className="mt-0.5 shrink-0 text-indigo-600" />
                    <span>
                      This is an external listing. WhatsApp, Phone, Email and ConnectBoat Enquiry are disabled; visitors will be directed to the original listing.
                    </span>
                  </div>
                )}

                <div className={`space-y-2 ${isExternalSourceListing ? 'opacity-60' : ''}`}>
                  <div className="grid grid-cols-[minmax(0,1fr)_28px] sm:grid-cols-[90px_minmax(0,1fr)_28px] items-center gap-2">
                    <label htmlFor="txt-contact-whatsapp" className="col-span-2 sm:col-span-1 flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <MessageCircle size={15} className="text-emerald-600" />
                      WhatsApp
                    </label>
                    <div className="min-w-0 grid grid-cols-[106px_minmax(0,1fr)] sm:flex gap-2">
                      <select
                        aria-label="WhatsApp country code"
                        value={whatsappCountryIso}
                        onChange={(e) => setWhatsappCountryIso(e.target.value)}
                        disabled={isExternalSourceListing}
                        className="w-full sm:w-[190px] shrink-0 px-2 py-2.5 bg-white border border-slate-200 rounded-xl focus:border-emerald-500 focus:outline-none text-xs sm:text-sm font-semibold text-slate-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                      >
                        {CONTACT_COUNTRIES.map(country => (
                          <option key={`whatsapp-${country.iso}`} value={country.iso}>
                            {countryFlag(country.iso)} {country.name} {country.dialCode}
                          </option>
                        ))}
                      </select>
                      <input
                        id="txt-contact-whatsapp"
                        type="tel"
                        inputMode="tel"
                        value={formData.contactWhatsapp}
                        onChange={(e) => setFormData(prev => ({ ...prev, contactWhatsapp: e.target.value }))}
                        disabled={isExternalSourceListing}
                        className="min-w-0 flex-1 px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:border-emerald-500 focus:outline-none text-sm disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                        placeholder="7508 309536"
                      />
                    </div>
                    <input
                      aria-label="Show WhatsApp on listing"
                      type="checkbox"
                      checked={formData.showWhatsapp}
                      onChange={(e) => setFormData(prev => ({ ...prev, showWhatsapp: e.target.checked }))}
                      disabled={isExternalSourceListing}
                      className="w-5 h-5 rounded text-emerald-600 border-slate-300 focus:ring-emerald-500 cursor-pointer"
                    />
                  </div>

                  <div className="grid grid-cols-[minmax(0,1fr)_28px] sm:grid-cols-[90px_minmax(0,1fr)_28px] items-center gap-2">
                    <label htmlFor="txt-contact-phone" className="col-span-2 sm:col-span-1 flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Phone size={15} className="text-sky-600" />
                      Phone
                    </label>
                    <div className="min-w-0 grid grid-cols-[106px_minmax(0,1fr)] sm:flex gap-2">
                      <select
                        aria-label="Phone country code"
                        value={phoneCountryIso}
                        onChange={(e) => setPhoneCountryIso(e.target.value)}
                        disabled={isExternalSourceListing}
                        className="w-full sm:w-[190px] shrink-0 px-2 py-2.5 bg-white border border-slate-200 rounded-xl focus:border-sky-500 focus:outline-none text-xs sm:text-sm font-semibold text-slate-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                      >
                        {CONTACT_COUNTRIES.map(country => (
                          <option key={`phone-${country.iso}`} value={country.iso}>
                            {countryFlag(country.iso)} {country.name} {country.dialCode}
                          </option>
                        ))}
                      </select>
                      <input
                        id="txt-contact-phone"
                        type="tel"
                        inputMode="tel"
                        value={formData.contactPhone}
                        onChange={(e) => setFormData(prev => ({ ...prev, contactPhone: e.target.value }))}
                        disabled={isExternalSourceListing}
                        className="min-w-0 flex-1 px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:border-sky-500 focus:outline-none text-sm disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                        placeholder="23 9999 9999"
                      />
                    </div>
                    <input
                      aria-label="Show phone on listing"
                      type="checkbox"
                      checked={formData.showPhone}
                      onChange={(e) => setFormData(prev => ({ ...prev, showPhone: e.target.checked }))}
                      disabled={isExternalSourceListing}
                      className="w-5 h-5 rounded text-sky-600 border-slate-300 focus:ring-sky-500 cursor-pointer"
                    />
                  </div>

                  <div className="grid grid-cols-[90px_minmax(0,1fr)_28px] items-center gap-2">
                    <label htmlFor="txt-contact-email" className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Mail size={15} className="text-indigo-600" />
                      Email
                    </label>
                    <input
                      id="txt-contact-email"
                      type="email"
                      value={formData.contactEmail}
                      onChange={(e) => setFormData(prev => ({ ...prev, contactEmail: e.target.value }))}
                      disabled={isExternalSourceListing}
                      className="min-w-0 w-full px-3 py-2.5 bg-white border border-slate-200 rounded-xl focus:border-indigo-500 focus:outline-none text-sm disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                      placeholder="seller@example.com"
                    />
                    <input
                      aria-label="Show email on listing"
                      type="checkbox"
                      checked={formData.showEmail}
                      onChange={(e) => setFormData(prev => ({ ...prev, showEmail: e.target.checked }))}
                      disabled={isExternalSourceListing}
                      className="w-5 h-5 rounded text-indigo-600 border-slate-300 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>

                  <div className="grid grid-cols-[minmax(0,1fr)_28px] sm:grid-cols-[90px_minmax(0,1fr)_28px] items-center gap-2">
                    <label className="col-span-2 sm:col-span-1 flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Mail size={15} className="text-violet-600" />
                      Enquiry
                    </label>
                    <div className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-600">
                      Let signed-in users send a ConnectBoat Enquiry to your private account email.
                    </div>
                    <input
                      aria-label="Enable ConnectBoat Enquiry"
                      type="checkbox"
                      checked={formData.showEnquiry}
                      onChange={(e) => setFormData(prev => ({ ...prev, showEnquiry: e.target.checked }))}
                      disabled={isExternalSourceListing}
                      className="w-5 h-5 rounded text-violet-600 border-slate-300 focus:ring-violet-500 cursor-pointer"
                    />
                  </div>
                </div>
              </div>

              {id && originalAd && formData.category === 'Boats for Sale' && (
                <div className={`rounded-2xl border-2 p-4 ${
                  (originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                    ? 'border-rose-200 bg-rose-50'
                    : 'border-slate-200 bg-white'
                }`}>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-3">
                      <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                        (originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                          ? 'bg-rose-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}>
                        <Tag size={19} />
                      </div>
                      <div>
                        <p className="text-sm font-black text-slate-900">
                          {(originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                            ? 'This listing is marked as SOLD'
                            : 'Has this boat been sold?'}
                        </p>
                        <p className="mt-1 text-xs font-medium leading-relaxed text-slate-500">
                          {(originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                            ? 'You can reactivate it if the deal falls through. The original expiration date will not be extended.'
                            : 'The listing will remain visible with a SOLD banner until it expires, and buyer contact will be disabled.'}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleToggleSoldFromEdit}
                      disabled={soldStatusUpdating}
                      className={`shrink-0 rounded-xl px-4 py-2.5 text-sm font-black text-white transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                        (originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                          ? 'bg-emerald-600 hover:bg-emerald-700'
                          : 'bg-rose-600 hover:bg-rose-700'
                      }`}
                    >
                      {soldStatusUpdating
                        ? 'Updating...'
                        : (originalAd.status === 'sold' || originalAd.adStatus === 'sold')
                          ? 'Reactivate Listing'
                          : 'Mark as Sold'}
                    </button>
                  </div>
                </div>
              )}

            </motion.div>
          )}

          {/* Optional details from the former second step, now part of Listing */}
          {currentStep === 1 && (
            <motion.div
              key="additional-details"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              className="space-y-6"
            >
              <details className="group rounded-3xl border-2 border-slate-200 bg-white overflow-hidden">
                <summary className="cursor-pointer list-none p-5 sm:p-6 flex items-center justify-between gap-4 bg-slate-50 hover:bg-slate-100 transition-colors">
                  <span>
                    <span className="block text-sm font-black text-slate-900">Additional details (optional)</span>
                    <span className="block mt-1 text-xs font-medium text-slate-600">Add more information about your boat to help buyers. You can skip this step.</span>
                  </span>
                  <span className="text-xl font-black text-indigo-600 transition-transform group-open:rotate-180" aria-hidden="true">⌄</span>
                </summary>
                <div className="p-5 sm:p-6 space-y-6 border-t border-slate-200">
              {/* Hire / Charter Specifications Block */}
              {(formData.listingIntent === 'hire' || formData.category === 'Boats for Hire') && (
                <div className="p-6 bg-gradient-to-br from-sky-900 to-slate-900 text-white rounded-3xl space-y-5 shadow-xl border border-sky-800">
                  <div className="flex items-center gap-3 border-b border-white/10 pb-3">
                    <div className="w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-300">
                      <Anchor size={20} />
                    </div>
                    <div>
                      <h3 className="text-base font-black text-white">Hire & Charter Specifications</h3>
                      <p className="text-xs text-sky-200/80">Configure rental pricing, capacity, location & conditions</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Rental Price & Unit */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Rental Rate ({formData.country === 'Reino Unido' ? '£' : '€'})</label>
                      <div className="flex gap-2 mt-1">
                        <input
                          type="text"
                          value={formData.rentalPrice || formData.price}
                          onChange={(e) => setFormData({ ...formData, rentalPrice: e.target.value, price: e.target.value })}
                          placeholder="e.g. 250"
                          className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm font-bold"
                        />
                        <select
                          value={formData.pricingUnit}
                          onChange={(e) => setFormData({ ...formData, pricingUnit: e.target.value })}
                          className="px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm font-bold cursor-pointer shrink-0"
                        >
                          {PRICING_UNITS.map(unit => (
                            <option key={unit} value={unit}>{unit}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Departure Location */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Departure Location / Marina</label>
                      <input
                        type="text"
                        value={formData.departureLocation}
                        onChange={(e) => setFormData({ ...formData, departureLocation: e.target.value })}
                        placeholder="e.g. Southampton Marina, Pontoon 4"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Passenger Capacity */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Passenger Capacity</label>
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={formData.passengerCapacity}
                        onChange={(e) => setFormData({ ...formData, passengerCapacity: e.target.value })}
                        placeholder="e.g. 8 passengers"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Minimum Hire Duration */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Minimum Hire Duration</label>
                      <input
                        type="text"
                        value={formData.minimumHireDuration}
                        onChange={(e) => setFormData({ ...formData, minimumHireDuration: e.target.value })}
                        placeholder="e.g. 2 Hours or 1 Day"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Skipper Included */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Skipper / Captain Included?</label>
                      <select
                        value={formData.skipperIncluded === true ? 'Yes' : (formData.skipperIncluded === false ? 'No' : formData.skipperIncluded)}
                        onChange={(e) => setFormData({ ...formData, skipperIncluded: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1 cursor-pointer font-bold"
                      >
                        <option value="Yes">Yes (Skipper Included)</option>
                        <option value="No">No (Bareboat / Self-Drive)</option>
                        <option value="Optional">Optional (On Request)</option>
                      </select>
                    </div>

                    {/* Fuel Included */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Fuel Included?</label>
                      <select
                        value={formData.fuelIncluded === true ? 'Yes' : (formData.fuelIncluded === false ? 'No' : formData.fuelIncluded)}
                        onChange={(e) => setFormData({ ...formData, fuelIncluded: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1 cursor-pointer font-bold"
                      >
                        <option value="Yes">Yes (Fuel Included)</option>
                        <option value="No">No (Pay Fuel Used)</option>
                      </select>
                    </div>

                    {/* Security Deposit */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Security Deposit ({formData.country === 'Reino Unido' ? '£' : '€'})</label>
                      <input
                        type="text"
                        value={formData.securityDeposit}
                        onChange={(e) => setFormData({ ...formData, securityDeposit: e.target.value })}
                        placeholder="e.g. 500 (Refundable)"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Equipment Included */}
                    <div>
                      <label className="text-xs font-bold uppercase text-sky-200">Available Equipment</label>
                      <input
                        type="text"
                        value={formData.availableEquipment}
                        onChange={(e) => setFormData({ ...formData, availableEquipment: e.target.value })}
                        placeholder="e.g. Life jackets, GPS, Fishing gear, Watersports"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Rental Rules */}
                    <div className="md:col-span-2">
                      <label className="text-xs font-bold uppercase text-sky-200">Rental Rules & Licensing Requirements</label>
                      <input
                        type="text"
                        value={formData.rentalRules}
                        onChange={(e) => setFormData({ ...formData, rentalRules: e.target.value })}
                        placeholder="e.g. RYA Level 2 required for bareboat, Age 21+, No pets, Max 8 people"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>

                    {/* Availability Notes */}
                    <div className="md:col-span-2">
                      <label className="text-xs font-bold uppercase text-sky-200">Availability & Seasonal Notes</label>
                      <input
                        type="text"
                        value={formData.availabilityNotes}
                        onChange={(e) => setFormData({ ...formData, availabilityNotes: e.target.value })}
                        placeholder="e.g. Available April - October, weekend bookings require 48h advance notice"
                        className="w-full px-3.5 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm mt-1"
                      />
                    </div>
                  </div>
                </div>
              )}
              {/* Mobile Sticky Preview Header */}
              <div className="lg:hidden sticky top-16 z-30 bg-white/95 backdrop-blur-md border border-indigo-100 rounded-2xl p-3 shadow-lg mb-4 flex items-center gap-3">
                {formData.images[0] ? (
                  <img src={formData.images[0]} alt="Cover" className="w-12 h-12 object-cover rounded-xl shrink-0" />
                ) : (
                  <div className="w-12 h-12 bg-slate-100 rounded-xl flex items-center justify-center text-slate-400 shrink-0">
                    📷
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-black text-slate-900 truncate">{formData.title || 'Untitled Listing'}</p>
                  <p className="text-xs font-black text-indigo-600">
                    {formData.category === '💚 Doações & Solidariedade' ? 'Free (Donation)' : formData.price ? (formData.country === 'Reino Unido' ? `£${formData.price}` : `€${formData.price}`) : 'Price on request'}
                  </p>
                  <p className="text-[10px] text-slate-500 font-semibold truncate">{formData.category} • {formData.city || 'No city'}</p>
                </div>
              </div>

              {/* Boat Category Technical Specs */}
              {isBoatCategory && (
                <div className="space-y-6">
                  {/* Boat Specs Group 1: Type, Manufacturer, Model, Year, Condition */}
                  <div className="p-6 bg-gradient-to-br from-slate-900 to-indigo-950 text-white rounded-3xl space-y-5 shadow-xl border border-slate-800">
                    <div className="flex items-center gap-3 border-b border-white/10 pb-3">
                      <div className="w-9 h-9 rounded-xl bg-indigo-600/30 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
                        <Anchor size={20} />
                      </div>
                      <div>
                        <h3 className="text-base font-black text-white">Boat Identification</h3>
                        <p className="text-xs text-slate-300">Enter technical boat details</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase text-slate-300">Boat Type</label>
                        <select
                          value={formData.boatType}
                          onChange={(e) => setFormData({ ...formData, boatType: e.target.value })}
                          disabled={!isAdmin && isEditLocked}
                          className="w-full px-3.5 py-3 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm"
                        >
                          <option value="">Select boat type...</option>
                          {BOAT_TYPES.map((type) => (
                            <option key={type} value={type}>{type}</option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase text-slate-300">Manufacturer</label>
                        <input
                          type="text"
                          value={formData.manufacturer}
                          onChange={(e) => setFormData({ ...formData, manufacturer: e.target.value })}
                          placeholder="Ex: Princess, Sunseeker"
                          disabled={!isAdmin && isEditLocked}
                          className="w-full px-3.5 py-3 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase text-slate-300">Model</label>
                        <input
                          type="text"
                          value={formData.model}
                          onChange={(e) => setFormData({ ...formData, model: e.target.value })}
                          placeholder="Ex: V48, Oceanis 40.1"
                          disabled={!isAdmin && isEditLocked}
                          className="w-full px-3.5 py-3 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-bold uppercase text-slate-300">Year</label>
                        <input
                          type="number"
                          min="1900"
                          max={new Date().getFullYear() + 1}
                          value={formData.year}
                          onChange={(e) => setFormData({ ...formData, year: e.target.value })}
                          placeholder="Ex: 2021"
                          disabled={!isAdmin && isEditLocked}
                          className="w-full px-3.5 py-3 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm"
                        />
                      </div>

                      <div className="space-y-1.5 md:col-span-2">
                        <label className="text-xs font-bold uppercase text-slate-300">Condition</label>
                        <select
                          value={formData.condition}
                          onChange={(e) => setFormData({ ...formData, condition: e.target.value })}
                          disabled={!isAdmin && isEditLocked}
                          className="w-full px-3.5 py-3 bg-slate-800 border border-slate-700 rounded-xl text-white outline-none text-sm"
                        >
                          <option value="">Select condition...</option>
                          {BOAT_CONDITIONS.map((cond) => (
                            <option key={cond} value={cond}>{cond}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Dimensions */}
                  <div className="p-6 bg-slate-50 border-2 border-slate-100 rounded-3xl space-y-4">
                    <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                      <Ruler size={18} className="text-indigo-600" /> Dimensions & Construction
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                      <div>
                        <label className="text-xs font-bold text-slate-700">Length (LOA)</label>
                        <input
                          type="text"
                          value={formData.length}
                          onChange={(e) => setFormData({ ...formData, length: e.target.value })}
                          placeholder="Ex: 38 ft / 11.6 m"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Beam (Width)</label>
                        <input
                          type="text"
                          value={formData.beam}
                          onChange={(e) => setFormData({ ...formData, beam: e.target.value })}
                          placeholder="Ex: 12 ft / 3.6 m"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Draft</label>
                        <input
                          type="text"
                          value={formData.draft}
                          onChange={(e) => setFormData({ ...formData, draft: e.target.value })}
                          placeholder="Ex: 3.5 ft / 1.0 m"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Hull Material</label>
                        <select
                          value={formData.hullMaterial}
                          onChange={(e) => setFormData({ ...formData, hullMaterial: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        >
                          <option value="">Select material...</option>
                          {BOAT_HULL_MATERIALS.map((mat) => (
                            <option key={mat} value={mat}>{mat}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Engine & Mechanics */}
                  <div className="p-6 bg-slate-50 border-2 border-slate-100 rounded-3xl space-y-4">
                    <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                      <Gauge size={18} className="text-indigo-600" /> Engine & Mechanics
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                      <div>
                        <label className="text-xs font-bold text-slate-700">Engine Brand</label>
                        <input
                          type="text"
                          value={formData.engineBrand}
                          onChange={(e) => setFormData({ ...formData, engineBrand: e.target.value })}
                          placeholder="Ex: Volvo Penta"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Horsepower</label>
                        <input
                          type="text"
                          value={formData.horsepower}
                          onChange={(e) => setFormData({ ...formData, horsepower: e.target.value })}
                          placeholder="Ex: 300 HP"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Engine Hours</label>
                        <input
                          type="text"
                          value={formData.engineHours}
                          onChange={(e) => setFormData({ ...formData, engineHours: e.target.value })}
                          placeholder="Ex: 250 hrs"
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Fuel Type</label>
                        <select
                          value={formData.fuelType}
                          onChange={(e) => setFormData({ ...formData, fuelType: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        >
                          <option value="">Select fuel...</option>
                          {BOAT_FUEL_TYPES.map((fuel) => (
                            <option key={fuel} value={fuel}>{fuel}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Accommodations & Compliance */}
                  <div className="p-6 bg-slate-50 border-2 border-slate-100 rounded-3xl space-y-4">
                    <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                      <Compass size={18} className="text-indigo-600" /> Accommodations & Extras
                    </h3>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                      <div>
                        <label className="text-xs font-bold text-slate-700">Cabins</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.cabins}
                          onChange={(e) => setFormData({ ...formData, cabins: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Berths</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.berths}
                          onChange={(e) => setFormData({ ...formData, berths: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Bathrooms</label>
                        <input
                          type="number"
                          min="0"
                          value={formData.bathrooms}
                          onChange={(e) => setFormData({ ...formData, bathrooms: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-slate-700">Trailer</label>
                        <select
                          value={formData.trailerIncluded}
                          onChange={(e) => setFormData({ ...formData, trailerIncluded: e.target.value })}
                          className="w-full px-3.5 py-3 bg-white border border-slate-200 rounded-xl text-sm"
                        >
                          <option value="No">No</option>
                          <option value="Yes">Yes</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Non-boat category specs if applicable */}
              {!isBoatCategory && (
                <div className="p-6 bg-slate-50 border-2 border-slate-100 rounded-3xl space-y-4">
                  <p className="text-xs text-slate-500 font-medium">
                    Technical boat specifications are skipped for <strong>{formData.category || 'this category'}</strong>. Click continue to proceed.
                  </p>
                </div>
              )}
                </div>
              </details>

              {/* Step 1 Actions */}
              <div className="flex items-center justify-between pt-6 border-t border-slate-200 mt-8">
                <button
                  type="button"
                  onClick={() => navigate(-1)}
                  className="px-6 py-3.5 rounded-2xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors flex items-center gap-2 cursor-pointer"
                >
                  ← Cancel
                </button>

                <button
                  type="button"
                  onClick={validateStep1AndProceed}
                  className="px-8 py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold transition-all shadow-lg shadow-indigo-100 flex items-center gap-2 cursor-pointer"
                >
                  Continue →
                </button>
              </div>
            </motion.div>
          )}

          {/* STEP 2 OF 2: PLAN & PAYMENT */}
          {currentStep === 2 && (
            <motion.div
              key="step-2"
              initial={{ opacity: 0, x: 10 }}
              animate={{ opacity: 1, x: 0 }}
              className="space-y-6"
            >
              {!user && (
                <section aria-labelledby="listing-account-heading" className="p-5 sm:p-6 rounded-3xl border-2 border-indigo-100 bg-white shadow-sm space-y-4">
                  <div>
                    <h2 id="listing-account-heading" className="text-xl font-black text-slate-900">
                      {authMode === 'register' ? 'Create your ConnectBoat account' : 'Log in to ConnectBoat'}
                    </h2>
                    <p className="mt-1 text-sm text-slate-600">Create your free account to continue with your listing and manage it anytime.</p>
                  </div>
                  {accountError && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-sm font-semibold text-rose-700">{accountError}</div>}
                  {accountSuccess && <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm font-semibold text-emerald-700">{accountSuccess}</div>}
                  <div className="grid gap-3 sm:grid-cols-2">
                    {authMode === 'register' && <input aria-label="Full name" autoComplete="name" value={accountName} onChange={event => setAccountName(event.target.value)} placeholder="Full name" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500" />}
                    <input aria-label="Email address" type="email" autoComplete="email" value={accountEmail} onChange={event => setAccountEmail(event.target.value)} placeholder="Email address" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500" />
                    <input aria-label="Password" type="password" autoComplete={authMode === 'register' ? 'new-password' : 'current-password'} value={accountPassword} onChange={event => setAccountPassword(event.target.value)} placeholder="Password" className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl outline-none focus:border-indigo-500" />
                  </div>
                  {authMode === 'register' && <label className="flex items-start gap-2 text-sm text-slate-600"><input type="checkbox" checked={acceptedAccountTerms} onChange={event => setAcceptedAccountTerms(event.target.checked)} className="mt-1" /><span>I agree to the <a href="/terms" target="_blank" rel="noreferrer" className="font-semibold text-indigo-600 underline">Terms of Use</a>.</span></label>}
                  <div className="flex flex-wrap items-center gap-3">
                    <button type="button" disabled={loading || authLoading} onClick={() => { void handleInlineAuthentication(); }} className="px-5 py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold disabled:opacity-50">
                      {loading ? 'Please wait…' : authMode === 'register' ? 'Create account' : 'Log in'}
                    </button>
                    <button type="button" onClick={() => { setAuthMode(mode => mode === 'register' ? 'login' : 'register'); setAccountError(''); setAccountSuccess(''); }} className="text-sm font-semibold text-indigo-700 hover:underline">
                      {authMode === 'register' ? 'Already have an account? Log in' : 'New to ConnectBoat? Create an account'}
                    </button>
                  </div>
                  <p className="text-xs text-slate-500">Your listing details and photos stay in this browser until you sign in. Refreshing this page before signing in will clear them.</p>
                </section>
              )}
              {user && accountSuccess && (
                <div role="status" className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm font-semibold text-emerald-800">
                  {accountSuccess}
                </div>
              )}

              {/* Mobile Sticky Preview Header */}
              <div className="lg:hidden sticky top-16 z-30 bg-white/95 backdrop-blur-md border border-indigo-100 rounded-2xl p-3 shadow-lg mb-4 flex items-center gap-3">
                {formData.images[0] ? (
                  <img src={formData.images[0]} alt="Cover" className="w-12 h-12 object-cover rounded-xl shrink-0" />
                ) : (
                  <div className="w-12 h-12 bg-slate-100 rounded-xl flex items-center justify-center text-slate-400 shrink-0">
                    📷
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-black text-slate-900 truncate">{formData.title || 'Untitled Listing'}</p>
                  <p className="text-xs font-black text-indigo-600">
                    {formData.category === '💚 Doações & Solidariedade' ? 'Free (Donation)' : formData.price ? (formData.country === 'Reino Unido' ? `£${formData.price}` : `€${formData.price}`) : 'Price on request'}
                  </p>
                  <p className="text-[10px] text-slate-500 font-semibold truncate">{formData.category} • {formData.city || 'No city'}</p>
                </div>
              </div>

              {/* Complete Listing Summary */}
              <div className="lg:hidden p-5 bg-slate-50 border-2 border-slate-100 rounded-3xl space-y-3">
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <span>📋</span> Complete Listing Summary
                </h3>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs bg-white p-4 rounded-2xl border border-slate-200">
                  <div>
                    <span className="text-slate-400 block font-semibold">Title</span>
                    <span className="font-extrabold text-slate-800">{formData.title || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-semibold">Price</span>
                    <span className="font-extrabold text-indigo-600">
                      {formData.category === '💚 Doações & Solidariedade' ? 'Free' : formData.price ? (formData.country === 'Reino Unido' ? `£${formData.price}` : `€${formData.price}`) : 'On request'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-semibold">Category</span>
                    <span className="font-bold text-slate-800">{formData.category || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-semibold">Region & City</span>
                    <span className="font-bold text-slate-800">{formData.region ? `${formData.region} • ` : ''}{formData.city || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-semibold">
                      {isExternalSourceListing ? 'Contact Destination' : 'Contact Phone'}
                    </span>
                    <span className="font-bold text-slate-800 break-all">
                      {isExternalSourceListing
                        ? 'Original listing'
                        : (formData.useProfilePhone ? (profile?.phone || 'Profile Phone') : (formData.contactPhone || '—'))}
                    </span>
                  </div>
                  {formData.year && (
                    <div>
                      <span className="text-slate-400 block font-semibold">Year / Specs</span>
                      <span className="font-bold text-slate-800">{formData.year} {formData.length ? `• ${formData.length}` : ''}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Selected plan summary */}
              {isBoatServiceCategory(formData.category) ? (
                <div className="p-5 rounded-3xl border-2 border-sky-200 bg-sky-50/70">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <h3 className="text-sm font-black text-sky-900 uppercase tracking-wider">
                        ⚙️ Boat Services {normalizeListingPlan(formData.plan) === 'premium' ? 'Premium' : normalizeListingPlan(formData.plan) === 'featured' ? 'Featured' : 'Basic'}
                      </h3>
                      <p className="text-xs text-sky-700 mt-1 font-semibold">
                        {maxAllowed} photos • {getPlanDurationDays(settings, formData.plan, formData.category)} days • {normalizeListingPlan(formData.plan) === 'standard' ? 'Standard placement' : normalizeListingPlan(formData.plan) === 'featured' ? 'Priority placement' : 'Top priority placement'}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="block text-xl font-black text-sky-700">
                        {getServicePlanPrice(formData.plan) === 0 ? 'FREE' : `£${getServicePlanPrice(formData.plan).toFixed(2)}`}
                      </span>
                      <button type="button" onClick={() => setCurrentStep(1)} className="mt-1 text-xs font-black text-indigo-700 underline">Change plan</button>
                    </div>
                  </div>
                </div>
              ) : !isPaidBoatListingCategory(formData.category) ? (
                <div className="p-5 rounded-3xl border-2 border-emerald-200 bg-emerald-50/70">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <h3 className="text-sm font-black text-emerald-900 uppercase tracking-wider">
                        ✓ {hasMarketplaceFreeBenefit() ? 'Free Marketplace Listing' : 'Marketplace Listing'}
                      </h3>
                      <p className="text-xs text-emerald-700 mt-1 font-semibold">
                        Up to 3 photos • Marketplace categories only • Not valid for Boats for Sale, Hire or Boat Services.
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="block text-xl font-black text-emerald-700">
                        {hasMarketplaceFreeBenefit() ? '£0.00' : `£${getMarketplaceAdditionalPrice().toFixed(2)}`}
                      </span>
                      <button type="button" onClick={() => setCurrentStep(1)} className="mt-1 text-xs font-black text-indigo-700 underline">Change plan</button>
                    </div>
                  </div>
                </div>
              ) : (
              <div className="space-y-4">
                <div className="p-5 rounded-3xl border-2 border-indigo-200 bg-indigo-50/60 flex items-center justify-between gap-4">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-wider text-indigo-600">Selected plan</p>
                    <h3 className="mt-1 text-base font-black text-slate-900">
                      {normalizeListingPlan(formData.plan) === 'premium'
                        ? 'Premium'
                        : normalizeListingPlan(formData.plan) === 'featured'
                          ? 'Featured'
                          : 'Standard'}
                    </h3>
                    <p className="mt-1 text-xs font-semibold text-slate-600">
                      {getPlanDurationDays(settings, formData.plan, formData.category)} days • Up to {maxAllowed} photos • {normalizeListingPlan(formData.plan) === 'premium'
                        ? 'Top priority placement and maximum exposure'
                        : normalizeListingPlan(formData.plan) === 'featured'
                          ? 'Homepage highlight and priority placement'
                          : 'Standard search and category placement'}
                    </p>
                  </div>

                  <span className="text-xl font-black text-indigo-700">
                    £{getPlanPrice(formData.plan).toFixed(2)}
                  </span>
                </div>
                <details className="group rounded-2xl border border-slate-200 bg-white p-4">
                <summary className="flex cursor-pointer list-none items-center justify-between">
                  <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                    <span>⭐</span> Change plan
                  </h3>
                  <span className="text-[11px] font-bold text-slate-500">
                    {formData.listingIntent === 'hire' || formData.category === 'Boats for Hire' ? '⚓ Boat for Hire' : '🛥️ Boat for Sale'}
                  </span>
                </summary>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4 mt-4">
                  {/* Standard Listing */}
                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handlePlanChange('standard')}
                    className={`p-4 sm:p-5 rounded-2xl sm:rounded-3xl border-2 text-left transition-all relative overflow-hidden cursor-pointer ${
                      formData.plan === 'standard' || (!formData.plan || formData.plan === 'free')
                        ? 'border-emerald-600 bg-emerald-50/40 ring-4 ring-emerald-100'
                        : 'border-slate-200 bg-white hover:border-emerald-300'
                    }`}
                  >
                    <div className="absolute top-0 right-0 bg-slate-800 text-white text-[9px] font-black px-3 py-1 rounded-bl-xl uppercase tracking-wider">
                      Standard
                    </div>
                    <p className="font-black text-slate-900 text-base">Standard Listing</p>
                    <p className="text-sm sm:text-xs text-slate-600 mt-1 sm:mt-0.5 leading-relaxed">{getPlanDurationDays(settings, formData.plan, formData.category)} days active listing in marketplace search</p>

                    <ul className="text-sm sm:text-xs text-slate-700 space-y-2 sm:space-y-1.5 my-3 sm:my-4 font-medium leading-relaxed">
                      <li>📷 <strong>Up to {getMaxPhotosForPlan('standard')} Photos</strong></li>
                      <li>💬 Direct Contact Options</li>
                      <li>🔍 Standard Search & Category</li>
                    </ul>

                    <div className="mt-3 pt-3 border-t border-slate-100 flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-500">Duration: {getPlanDurationDays(settings, formData.plan, formData.category)} Days</span>
                      <span className="font-black text-emerald-700 text-base">
                        £{getPlanPrice('standard').toFixed(2)}
                      </span>
                    </div>
                  </button>

                  {/* Featured Listing */}
                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handlePlanChange('featured')}
                    className={`p-4 sm:p-5 rounded-2xl sm:rounded-3xl border-2 text-left transition-all relative overflow-hidden cursor-pointer ${
                      formData.plan === 'featured' || formData.plan === 'local' || formData.plan === 'highlight'
                        ? 'border-amber-500 bg-amber-50/40 ring-4 ring-amber-100'
                        : 'border-slate-200 bg-white hover:border-amber-300'
                    }`}
                  >
                    <div className="absolute top-0 right-0 bg-gradient-to-l from-amber-500 to-yellow-500 text-white text-[9px] font-black px-3 py-1 rounded-bl-xl uppercase tracking-wider">
                      Featured ⭐
                    </div>
                    <p className="font-black text-slate-900 text-base">Featured Listing</p>
                    <p className="text-sm sm:text-xs text-slate-600 mt-1 sm:mt-0.5 leading-relaxed">Homepage highlight & priority placement</p>

                    <ul className="text-sm sm:text-xs text-slate-700 space-y-2 sm:space-y-1.5 my-3 sm:my-4 font-medium leading-relaxed">
                      <li>🌟 <strong>Includes Standard benefits</strong></li>
                      <li>📷 <strong>Up to {getMaxPhotosForPlan('featured')} Photos</strong></li>
                      <li>🌟 <strong>Homepage Highlight</strong></li>
                      <li>🌟 Priority in Search Results</li>
                    </ul>

                    <div className="mt-3 pt-3 border-t border-slate-100 flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-500">Duration: {getPlanDurationDays(settings, formData.plan, formData.category)} Days</span>
                      <span className="font-black text-amber-600 text-base">
                        £{getPlanPrice('featured').toFixed(2)}
                      </span>
                    </div>
                  </button>

                  {/* Premium Featured */}
                  <button
                    type="button"
                    disabled={!isAdmin && isEditLocked}
                    onClick={() => handlePlanChange('premium')}
                    className={`p-4 sm:p-5 rounded-2xl sm:rounded-3xl border-2 text-left transition-all relative overflow-hidden cursor-pointer ${
                      formData.plan === 'premium' || formData.plan === 'national'
                        ? 'border-indigo-600 bg-indigo-50/40 ring-4 ring-indigo-100'
                        : 'border-slate-200 bg-white hover:border-indigo-300'
                    }`}
                  >
                    <div className="absolute top-0 right-0 bg-gradient-to-l from-indigo-600 to-indigo-500 text-white text-[9px] font-black px-3 py-1 rounded-bl-xl uppercase tracking-wider">
                      Premium 👑
                    </div>
                    <p className="font-black text-slate-900 text-base">Premium Featured</p>
                    <p className="text-sm sm:text-xs text-slate-600 mt-1 sm:mt-0.5 leading-relaxed">Top positions inside featured section & max reach</p>

                    <ul className="text-sm sm:text-xs text-slate-700 space-y-2 sm:space-y-1.5 my-3 sm:my-4 font-medium leading-relaxed">
                      <li>👑 <strong>Includes Featured benefits</strong></li>
                      <li>📷 <strong>Up to {getMaxPhotosForPlan('premium')} Photos</strong></li>
                      <li>🚀 <strong>Top Spot Priority</strong></li>
                      <li>💥 Maximum Exposure</li>
                    </ul>

                    <div className="mt-3 pt-3 border-t border-slate-100 flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-500">Duration: {getPlanDurationDays(settings, formData.plan, formData.category)} Days</span>
                      <span className="font-black text-indigo-600 text-base">
                        £{getPlanPrice('premium').toFixed(2)}
                      </span>
                    </div>
                  </button>
                </div>

                {isStaff && (
                  <div className="p-4 bg-amber-500/10 border-2 border-amber-500/25 rounded-2xl flex items-center gap-3 mt-4">
                    <input
                      id="isPermanentFeatured"
                      type="checkbox"
                      checked={formData.isPermanentFeatured}
                      onChange={(e) => setFormData(prev => ({ ...prev, isPermanentFeatured: e.target.checked }))}
                      className="w-5 h-5 accent-amber-600 rounded cursor-pointer"
                    />
                    <label htmlFor="isPermanentFeatured" className="text-xs font-bold text-slate-800 cursor-pointer">
                      ⭐ Permanent Staff Highlight (Never Expires)
                    </label>
                  </div>
                )}

                {id && isStaff && (
                  <div className="mt-4 rounded-2xl border-2 border-indigo-100 bg-indigo-50/60 p-4 sm:p-5">
                    <h4 className="text-sm font-black text-slate-900">Administrative Expiration</h4>
                    <div className="mt-3 flex flex-col gap-3">
                      <label className="block">
                        <span className="text-xs font-black text-slate-600">Expiration date</span>
                        <input
                          type="date"
                          value={administrativeExpirationDate}
                          onChange={(event) => setAdministrativeExpirationDate(event.target.value)}
                          className="mt-2 w-full sm:w-64 rounded-xl border border-indigo-200 bg-white px-4 py-3 text-sm font-bold text-slate-800 outline-none focus:border-indigo-500"
                        />
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {[30, 60, 90].map((daysToAdd) => (
                          <button
                            key={daysToAdd}
                            type="button"
                            onClick={() => setAdministrativeExpirationDate(addCalendarDaysFromToday(daysToAdd))}
                            className="rounded-xl border border-indigo-200 bg-white px-4 py-2.5 text-xs font-black text-indigo-700 hover:bg-indigo-100"
                          >
                            +{daysToAdd} days
                          </button>
                        ))}
                      </div>
                      <p className="text-[11px] font-semibold text-slate-500">
                        Admin/Moderator only. Changing this date does not create a Stripe charge.
                      </p>
                    </div>
                  </div>
                )}
                </details>
              </div>

              )}

              {!id && (isPaidBoatListingCategory(formData.category) || isMarketplaceListingCategory(formData.category)) && (
                <div className="p-5 bg-emerald-50/70 border-2 border-emerald-200 rounded-3xl space-y-3">
                  <div>
                    <h3 className="text-sm font-black text-slate-900">Partner Voucher</h3>
                    <p className="text-xs text-slate-600 mt-1">
                      Have a partner code? Enter it here. No code? Use FREE90 for a free Standard listing for 90 days.
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={partnerVoucherCode}
                      onChange={(event) => {
                        setPartnerVoucherCode(event.target.value.toUpperCase());
                        setPartnerVoucher(null);
                        setPartnerVoucherError('');
                      }}
                      placeholder="Partner code"
                      className="min-w-0 flex-1 rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-emerald-400"
                    />
                    <button
                      type="button"
                      onClick={validatePartnerVoucher}
                      disabled={!partnerVoucherCode.trim() || validatingPartnerVoucher}
                      className="rounded-xl bg-emerald-600 px-5 py-3 text-sm font-extrabold text-white disabled:opacity-50"
                    >
                      {validatingPartnerVoucher ? 'Checking…' : 'Apply'}
                    </button>
                  </div>
                  {partnerVoucher && (
                    <p className="text-xs font-bold text-emerald-800">
                      ✓ {partnerVoucher.partnerName} ({partnerVoucher.partnerCode}) — partner origin will be recorded.
                      {isPaidBoatListingCategory(formData.category) && normalizeListingPlan(formData.plan) === 'standard'
                        ? ` Standard listing is free for ${getPlanDurationDays(settings, formData.plan, formData.category)} days.`
                        : ''}
                    </p>
                  )}

                  {hasCourtesyForSelectedPlan() && (
                    <div className="flex items-center justify-between font-bold text-violet-700">
                      <span>Courtesy Listing Credit</span>
                      <span>-£{getCourtesyEligibleAmount().toFixed(2)}</span>
                    </div>
                  )}
                  {partnerVoucherError && <p className="text-xs font-bold text-rose-700">{partnerVoucherError}</p>}
                  <p className="text-[11px] font-semibold text-slate-500">Media Boost is always charged separately at £2.00.</p>
                </div>
              )}

              {/* Optional external promotion permission */}
              <div className="p-5 bg-cyan-50/70 border-2 border-cyan-200 rounded-3xl">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!formData.externalPromotionConsent}
                    onChange={(event) => setFormData(prev => ({
                      ...prev,
                      externalPromotionConsent: event.target.checked
                    }))}
                    className="mt-1 h-5 w-5 rounded border-slate-300 text-cyan-600 focus:ring-cyan-500"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-black text-slate-900">
                      Promote my listing outside ConnectBoat
                    </span>
                    <span className="mt-1 block text-xs font-medium leading-relaxed text-slate-600">
                      Allow ConnectBoat to promote this listing on social media, boating groups and other marketing channels, using the listing photos and information, to help reach more potential buyers.
                    </span>
                    <span className="mt-1.5 block text-[11px] font-bold text-cyan-800">
                      Optional — you can leave this unticked.
                    </span>
                  </span>
                </label>
              </div>

              {/* Order Summary Breakdown */}
              <div className="p-6 bg-slate-50/80 border-2 border-slate-200/80 rounded-3xl space-y-3">
                <h4 className="text-xs font-black text-slate-900 uppercase tracking-wider flex items-center gap-2">
                  <span>💳</span> Order Summary
                </h4>

                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between font-medium text-slate-700">
                    <span>
                      {isPaidBoatListingCategory(formData.category)
                        ? `${formData.plan === 'premium' ? 'Premium Featured Listing' : formData.plan === 'featured' ? 'Featured Listing' : 'Standard Listing'} (${getPlanDurationDays(settings, formData.plan, formData.category)} Days)`
                        : isBoatServiceCategory(formData.category)
                          ? `Boat Services ${normalizeListingPlan(formData.plan) === 'premium' ? 'Premium' : normalizeListingPlan(formData.plan) === 'featured' ? 'Featured' : 'Basic'} (${getPlanDurationDays(settings, formData.plan, formData.category)} Days)`
                          : (hasMarketplaceFreeBenefit() ? 'Free Marketplace Listing' : 'Marketplace Listing')}
                    </span>
                    <span className="font-bold text-slate-900">
                      {isPaidBoatListingCategory(formData.category)
                        ? (partnerVoucher && normalizeListingPlan(formData.plan) === 'standard' ? '£0.00' : `£${getPlanPrice(formData.plan).toFixed(2)}`)
                        : isBoatServiceCategory(formData.category)
                          ? (getServicePlanPrice(formData.plan) === 0 ? '£0.00' : `£${getServicePlanPrice(formData.plan).toFixed(2)}`)
                          : (hasMarketplaceFreeBenefit() || partnerVoucher ? '£0.00' : `£${getMarketplaceAdditionalPrice().toFixed(2)}`)}
                    </span>
                  </div>

                  {partnerVoucher && (
                    <div className="flex items-center justify-between font-bold text-emerald-700">
                      <span>Partner Voucher — {partnerVoucher.partnerName}</span>
                      <span>
                        {isPaidBoatListingCategory(formData.category) && normalizeListingPlan(formData.plan) !== 'standard'
                          ? 'Partner attribution'
                          : 'Applied'}
                      </span>
                    </div>
                  )}

                  {formData.mediaBoostEnabled && (
                    <div className="flex items-center justify-between font-medium text-slate-700">
                      <span className="flex items-center gap-1.5 text-indigo-700 font-bold">
                        <span>📹</span> Media Boost — 60s Video Extra
                      </span>
                      <span className="font-bold text-indigo-600">
                        {originalAd?.videoPaid ? 'Included (Paid)' : '£2.00'}
                      </span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-sm font-black text-slate-900">
                    <span>{hasCourtesyForSelectedPlan() ? 'Total' : 'Total Payment'}</span>
                    <span className="text-indigo-600 text-lg">
                      £{getCheckoutTotalAmountFormatted()}
                    </span>
                  </div>
                </div>
              </div>

              {formError && (
                <div className="p-4 bg-rose-50 border-2 border-rose-200 text-rose-800 rounded-2xl flex items-center justify-between gap-3 text-xs font-bold">
                  <button type="button" onClick={() => navigateToValidationError()} className="text-left leading-relaxed">{formError}</button>
                  <button type="button" onClick={() => setFormError(null)}>
                    <X size={16} />
                  </button>
                </div>
              )}

              {/* Step 2 Actions */}
              <div className="flex items-center justify-between pt-6 border-t border-slate-200 mt-8">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentStep(1);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="px-6 py-3.5 rounded-2xl font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors flex items-center gap-2 cursor-pointer"
                >
                  ← Back
                </button>

                <button
                  id="btn-submit-ad"
                  type="submit"
                  disabled={loading}
                  className="px-8 py-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-extrabold text-base transition-all shadow-xl shadow-indigo-200 disabled:opacity-50 flex items-center gap-2 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <RefreshCcw className="animate-spin text-white" size={18} />
                      <span>Processing...</span>
                    </>
                  ) : (
                    <span>
                      {hasCourtesyForSelectedPlan()
                        ? 'Use Courtesy Credit →'
                        : checkRequiresPayment()
                        ? 'Proceed to Payment →'
                        : (id ? 'Save Changes' : 'Publish Listing')}
                    </span>
                  )}
                </button>
              </div>
            </motion.div>
          )}
        </form>
      </motion.div>
    </div>

    {/* Right Column: Sticky Live Listing Preview Panel (Desktop) */}
    <div className="hidden lg:block lg:col-span-5 xl:col-span-4 lg:sticky lg:top-24 self-start">
      <div className="bg-white border border-slate-200/80 rounded-3xl p-6 shadow-xl space-y-4 max-h-[calc(100vh-7rem)] overflow-y-auto">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <span className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <span>👁️</span> Live Listing Preview
          </span>
          <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-2.5 py-0.5 rounded-full border border-indigo-100">
            Real-time
          </span>
        </div>

        {/* Live Rendered Card */}
        <div className="bg-slate-50 border border-slate-200/80 rounded-2xl overflow-hidden shadow-sm transition-all duration-200">
          {/* Photo Container */}
          <div className="aspect-[4/3] bg-slate-900 relative overflow-hidden">
            {formData.images.length > 0 ? (
              <img
                src={formData.images[0]}
                alt={formData.title || 'Preview'}
                className={formData.listingType === 'informativo' ? "w-full h-full object-contain p-2 bg-slate-50" : "w-full h-full object-cover"}
                style={formData.listingType !== 'informativo' ? getAdImageStyle(imagePositionX, imagePositionY, imageZoom) : undefined}
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-2 bg-slate-100/80">
                <ImageIcon size={32} className="opacity-30" />
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Photo Preview</span>
              </div>
            )}

            {/* Badge Overlay */}
            <div className="absolute top-3 left-3 bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-black px-2.5 py-1 rounded-lg uppercase tracking-wider flex items-center gap-1 shadow-md">
              <span>
                {normalizeListingPlan(formData.plan) === 'premium'
                  ? 'Premium 👑'
                  : normalizeListingPlan(formData.plan) === 'featured'
                    ? 'Featured ⭐'
                    : isMarketplaceListingCategory(formData.category)
                      ? 'Marketplace'
                      : isBoatServiceCategory(formData.category)
                        ? 'Basic'
                        : 'Standard'}
              </span>
            </div>

            {/* Photos Count */}
            {formData.images.length > 0 && (
              <div className="absolute bottom-3 right-3 bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-bold px-2 py-0.5 rounded-md">
                📷 {formData.images.length}
              </div>
            )}
          </div>

          {/* Card Body */}
          <div className="p-4 space-y-2 text-left">
            <div className="flex items-center justify-between text-[11px] text-slate-500 font-bold">
              <span className="text-indigo-600 uppercase tracking-wider truncate max-w-[140px]">
                {formData.category || 'Category'}
              </span>
              <span className="flex items-center gap-1 text-slate-600 shrink-0">
                <MapPin size={12} /> {formData.city || 'City'}
              </span>
            </div>

            <h4 className="font-extrabold text-slate-900 text-sm line-clamp-2 leading-snug">
              {formData.title || 'Listing Title'}
            </h4>

            <div className="text-base font-black text-indigo-600 pt-1">
              {!id && isAdministrator && adminListingOptions.priceOnRequest
                ? 'Price on Request'
                : formData.category === '💚 Doações & Solidariedade'
                ? 'Free (Donation)'
                : formData.price
                ? (formData.country === 'Reino Unido' ? `£${formData.price}` : `€${formData.price}`)
                : 'Price on Application'}
            </div>

            {/* Technical specs summary */}
            {(formData.year || formData.boatType || formData.length || formData.horsepower) && (
              <div className="pt-2 border-t border-slate-200/60 flex flex-wrap gap-1 text-[10px] text-slate-600 font-semibold">
                {formData.boatType && <span className="bg-slate-200/70 px-2 py-0.5 rounded-md">{formData.boatType}</span>}
                {formData.year && <span className="bg-slate-200/70 px-2 py-0.5 rounded-md">{formData.year}</span>}
                {formData.length && <span className="bg-slate-200/70 px-2 py-0.5 rounded-md">{formData.length}</span>}
                {formData.horsepower && <span className="bg-slate-200/70 px-2 py-0.5 rounded-md">{formData.horsepower}</span>}
              </div>
            )}

            {currentStep === 2 && formData.description?.trim() && (
              <div className="pt-3 border-t border-slate-200/60">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Description</span>
                <p className="mt-1 text-xs leading-5 text-slate-600 whitespace-pre-line break-words line-clamp-4">
                  {formData.description.trim()}
                </p>
              </div>
            )}
          </div>
        </div>

        {currentStep === 2 && previewContactInfo && (
          <div className="border-t border-slate-100 pt-3">
            <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
              {isExternalSourceListing ? 'Contact Destination' : 'Contact Phone'}
            </p>
            <p className="mt-1 break-all text-xs font-semibold text-slate-700">{previewContactInfo}</p>
          </div>
        )}

        <p className="text-[11px] text-slate-400 font-medium text-center leading-relaxed">
          This live preview updates automatically as you fill in details across all 3 steps.
        </p>
      </div>


    </div>
  </div>

      {/* Stripe Checkout Modal */}
      <AnimatePresence>
        {showPaymentModal && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-100"
            >
              {/* Header */}
              <div className="relative p-6 bg-gradient-to-br from-indigo-900 to-slate-950 text-white">
                <button
                  onClick={() => {
                    setShowPaymentModal(false);
                    setLoading(false);
                  }}
                  className="absolute top-4 right-4 text-white/75 hover:text-white bg-white/10 p-2 rounded-full transition-all"
                >
                  <X size={16} />
                </button>
                <div className="flex items-center gap-2 text-indigo-400 font-black tracking-widest text-[10px] uppercase">
                  <ShieldCheck size={14} />
                  <span>Stripe Secure Hosted Checkout</span>
                </div>
                <h3 className="text-xl font-bold mt-2">Highlight Your Listing</h3>
                <p className="text-xs text-slate-300 mt-1">Multiply your views by up to 10x and sell faster.</p>
              </div>

              {/* Body */}
              <div className="p-6 space-y-5">
                {/* Summary */}
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 space-y-2">
                  <div className="flex justify-between text-xs text-slate-600">
                    <span>
                      {isPaidBoatListingCategory(formData.category)
                        ? (formData.plan === 'premium' ? `Premium Featured Listing (${getPlanDurationDays(settings, formData.plan, formData.category)} days)` : formData.plan === 'featured' || formData.plan === 'local' || formData.plan === 'national' ? `Featured Listing (${getPlanDurationDays(settings, formData.plan, formData.category)} days)` : `Standard Listing (${getPlanDurationDays(settings, formData.plan, formData.category)} days)`)
                        : isBoatServiceCategory(formData.category)
                          ? `Boat Services ${normalizeListingPlan(formData.plan) === 'premium' ? 'Premium' : normalizeListingPlan(formData.plan) === 'featured' ? 'Featured' : 'Basic'} (${getPlanDurationDays(settings, formData.plan, formData.category)} days)`
                          : (hasMarketplaceFreeBenefit() ? 'Free Marketplace Listing' : 'Marketplace Listing')}
                    </span>
                    <span className="font-bold text-slate-900">
                      {isPaidBoatListingCategory(formData.category)
                        ? (partnerVoucher && normalizeListingPlan(formData.plan) === 'standard' ? '£0.00' : `£${getPlanPrice(formData.plan).toFixed(2)}`)
                        : isBoatServiceCategory(formData.category)
                          ? (getServicePlanPrice(formData.plan) === 0 ? '£0.00' : `£${getServicePlanPrice(formData.plan).toFixed(2)}`)
                          : (hasMarketplaceFreeBenefit() || partnerVoucher ? '£0.00' : `£${getMarketplaceAdditionalPrice().toFixed(2)}`)}
                    </span>
                  </div>
                  {formData.mediaBoostEnabled && (
                    <div className="flex justify-between text-xs text-slate-600">
                      <span className="font-bold text-indigo-700">Media Boost — Listing Video (60s)</span>
                      <span className="font-bold text-indigo-600">
                        {originalAd?.videoPaid ? 'Paid' : '£2.00'}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-xs text-slate-600">
                    <span>Fees & processing</span>
                    <span className="font-semibold text-emerald-600">Free</span>
                  </div>
                  <div className="border-t border-slate-200/50 pt-2 flex justify-between text-sm font-bold text-slate-900">
                    <span>Total due</span>
                    <span className="text-indigo-600">
                      £{getCheckoutTotalAmountFormatted()}
                    </span>
                  </div>
                </div>

                {/* Stripe Hosted Checkout Notice */}
                {brokerDiscount > 0 && isPaidBoatListingCategory(formData.category) && (
                  <p className="rounded-xl bg-sky-50 p-3 text-sm font-semibold text-sky-900">
                    Broker discount: {brokerDiscount}% off the listing plan. Media Boost remains £2. The final amount is confirmed by Stripe.
                  </p>
                )}
                <div className="p-4 bg-indigo-50/70 border border-indigo-100 rounded-2xl flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm mt-0.5">
                    <CreditCard size={20} />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">Encrypted Stripe Checkout</h4>
                    <p className="text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                      You will be redirected securely to Stripe's encrypted payment checkout to complete your transaction with Visa, Mastercard, or Apple Pay.
                    </p>
                  </div>
                </div>

                {/* Security and Logos */}
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="flex items-center gap-1">🔒 256-bit SSL Secure</span>
                  <div className="flex gap-1.5 opacity-60">
                    <span className="px-1 py-0.5 border border-slate-200 rounded bg-slate-50 font-black text-[8px] tracking-tighter">VISA</span>
                    <span className="px-1 py-0.5 border border-slate-200 rounded bg-slate-50 font-black text-[8px] tracking-tighter">MC</span>
                    <span className="px-1 py-0.5 border border-slate-200 rounded bg-slate-50 font-black text-[8px] tracking-tighter">STRIPE</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="space-y-2 pt-2">
                  <button
                    onClick={handleStripeCheckout}
                    disabled={loading}
                    className="w-full bg-indigo-600 text-white font-extrabold py-4 rounded-xl hover:bg-indigo-700 transition-all shadow-lg hover:shadow-indigo-100 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {loading ? (
                      <span className="flex items-center gap-2">
                        <RefreshCcw className="animate-spin" size={16} /> Connecting to Stripe Checkout...
                      </span>
                    ) : (
                      <span>
                        Pay £{getCheckoutTotalAmountFormatted()} with Stripe
                      </span>
                    )}
                  </button>
                  
                  <button
                    onClick={() => {
                      setShowPaymentModal(false);
                      setLoading(false);
                    }}
                    className="w-full text-center py-2 text-xs font-bold text-slate-400 hover:text-slate-600 transition-all cursor-pointer"
                  >
                    Cancel and return to listing
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
        {duplicateWarning && duplicateWarning.show && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-white rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100"
            >
              {/* Header */}
              {duplicateWarning.level === 'confirmed' ? (
                <div className="relative p-6 bg-red-50 border-b border-red-100 text-slate-900 flex items-start gap-4">
                  <div className="w-12 h-12 bg-red-100 text-red-600 rounded-full flex items-center justify-center shrink-0">
                    <AlertCircle size={24} />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-red-950">Exact Duplicate Listing</h3>
                    <p className="text-xs text-red-700 mt-1 font-medium">
                      This listing appears to be an exact duplicate of one you already published.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="relative p-6 bg-amber-50 border-b border-amber-100 text-slate-900 flex items-start gap-4">
                  <div className="w-12 h-12 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center shrink-0">
                    <AlertCircle size={24} />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold text-amber-950">Similar Listing Found</h3>
                    <p className="text-xs text-amber-800 mt-1 font-medium">
                      We found a similar listing. Please confirm that this is a different boat before continuing.
                    </p>
                  </div>
                </div>
              )}

              {/* Body */}
              <div className="p-6 space-y-4">
                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-100 space-y-3">
                  <span className="text-[10px] uppercase font-black tracking-wider text-slate-500 block">Matching Details:</span>
                  <p className="text-sm text-slate-800 leading-relaxed font-semibold">
                    {duplicateWarning.reason}
                  </p>
                  {duplicateWarning.explanationDetails && (
                    <p className="text-xs text-slate-600 leading-relaxed bg-white p-2.5 rounded-xl border border-slate-100 font-mono">
                      {duplicateWarning.explanationDetails}
                    </p>
                  )}
                  {duplicateWarning.matchedFields && duplicateWarning.matchedFields.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {duplicateWarning.matchedFields.map((field) => (
                        <span key={field} className="px-2 py-0.5 bg-slate-200 text-slate-700 text-[10px] font-bold rounded-md uppercase tracking-wider">
                          {field.replace(/_/g, ' ')}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {duplicateWarning.level === 'confirmed' ? (
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Duplicate listings are strictly prevented to maintain marketplace quality. Please review or update your existing advertisement.
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 leading-relaxed">
                    If this is a different boat (e.g. same price or marina, but different specifications/photos), you can safely continue publishing.
                  </p>
                )}
              </div>

              {/* Actions */}
              <div className="p-6 pt-0 flex flex-col sm:flex-row gap-3">
                {duplicateWarning.matchedAdId && (
                  <button
                    type="button"
                    onClick={() => {
                      window.open(`/listing/${duplicateWarning.matchedAdId}`, '_blank');
                    }}
                    className="flex-1 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold py-3.5 px-4 rounded-xl transition-all text-center text-sm cursor-pointer border border-slate-200 flex items-center justify-center gap-1.5"
                  >
                    View existing listing
                  </button>
                )}

                {duplicateWarning.level === 'confirmed' ? (
                  <button
                    type="button"
                    onClick={() => setDuplicateWarning(null)}
                    className="flex-1 bg-red-600 hover:bg-red-700 text-white font-extrabold py-3.5 px-4 rounded-xl transition-all text-center text-sm shadow-md cursor-pointer"
                  >
                    Edit listing details
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      const finalAdData = duplicateWarning.adData;
                      const finalAdId = duplicateWarning.adId;
                      finalAdData.duplicateUserChoice = 'continued_different_boat';
                      setDuplicateWarning(null);
                      
                      const canUseCourtesy = hasCourtesyForSelectedPlan();
                      if (canUseCourtesy) {
                        await executeSaveAd(finalAdData, finalAdId, true);
                      } else if (checkRequiresPayment()) {
                        setPendingAdData(finalAdData);
                        setShowPaymentModal(true);
                      } else {
                        await executeSaveAd(finalAdData, finalAdId);
                      }
                    }}
                    className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold py-3.5 px-4 rounded-xl transition-all text-center text-sm shadow-md cursor-pointer"
                  >
                    Continue — this is a different boat
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}

        {/* Global Save Success Temporary Overlay (2 seconds feedback) */}
        {saveSuccessMsg && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.95, y: 15 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 15 }}
              className="bg-white border border-slate-100 rounded-3xl p-8 max-w-md w-full text-center shadow-2xl flex flex-col items-center gap-4"
            >
              <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center">
                <Check size={32} strokeWidth={3} className="animate-pulse" />
              </div>
              <h3 className="text-xl font-brand font-black text-slate-900">Saved Successfully!</h3>
              <p className="text-slate-500 text-sm font-medium leading-relaxed">{saveSuccessMsg}</p>
            </motion.div>
          </motion.div>
        )}

        {/* Foto Source Selector Menu Modality */}
        {showPhotoSourceMenu && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-4 z-50">
            {/* Dark dismissable backdrop overlay */}
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowPhotoSourceMenu(false)}
              className="absolute inset-0 bg-slate-950/40"
            />

            <motion.div
              initial={{ y: "100%", opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: "100%", opacity: 0 }}
              transition={{ type: "spring", damping: 25, stiffness: 350 }}
              className="relative w-full max-w-sm bg-white rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl border border-slate-100 p-6 space-y-4 z-10 text-slate-800"
            >
              {/* Header */}
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-wider">Add Photo</h3>
                <button
                  type="button"
                  onClick={() => setShowPhotoSourceMenu(false)}
                  className="text-slate-400 hover:text-slate-600 bg-slate-100 p-1.5 rounded-full transition-all cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>

              {/* Options */}
              <div className="grid grid-cols-1 gap-3 pt-2">
                {/* Clean Camera option */}
                <button
                  type="button"
                  onClick={() => {
                    setShowPhotoSourceMenu(false);
                    // Minimal delay to let backdrop clear properly
                    setTimeout(() => cameraInputRef.current?.click(), 150);
                  }}
                  className="w-full flex items-center gap-3.5 px-4 py-3.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-2xl font-black text-sm text-left border border-indigo-150 transition-all active:scale-95 cursor-pointer shadow-2xs"
                >
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-bold">
                    <Camera size={20} />
                  </div>
                  <div className="flex-1">
                    <p className="font-extrabold text-sm text-slate-900">Take Photo (Camera)</p>
                    <p className="text-[11px] text-slate-500 font-medium">Opens native camera to take a photo</p>
                  </div>
                </button>

                {/* Gallery option */}
                <button
                  type="button"
                  onClick={() => {
                    setShowPhotoSourceMenu(false);
                    setTimeout(() => fileInputRef.current?.click(), 150);
                  }}
                  className="w-full flex items-center gap-3.5 px-4 py-3.5 bg-slate-50 hover:bg-slate-100 text-slate-800 rounded-2xl font-black text-sm text-left border border-slate-200 transition-all active:scale-95 cursor-pointer shadow-2xs"
                >
                  <div className="w-10 h-10 rounded-xl bg-slate-200 text-slate-600 flex items-center justify-center font-bold">
                    <ImageIcon size={20} />
                  </div>
                  <div className="flex-1">
                    <p className="font-extrabold text-sm text-slate-900">Choose from Gallery</p>
                    <p className="text-[11px] text-slate-500 font-medium">Select one or more saved images</p>
                  </div>
                </button>
              </div>

              {/* Cancel Button */}
              <button
                type="button"
                onClick={() => setShowPhotoSourceMenu(false)}
                className="w-full text-center py-3 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl font-bold text-xs uppercase tracking-wider transition-all cursor-pointer"
              >
                Back
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
    </>
  );
};

export default CreateAd;

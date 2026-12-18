import { parsePrice } from './utils/textUtils.js';
import { getRegionForCity } from './types.js';

export { parsePrice };

export const formatPrice = (price: number | string | undefined | null, country?: string): string => {
  if (price === undefined || price === null || price === '') return 'Free';
  const num = typeof price === 'number' ? (isNaN(price) ? 0 : price) : parsePrice(price);
  if (num === 0) return 'Free';
  const isEUR = country === 'Portugal';
  return new Intl.NumberFormat(isEUR ? 'pt-PT' : 'en-GB', {
    style: 'currency',
    currency: isEUR ? 'EUR' : 'GBP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(num);
};

export const formatRentalPriceUnit = (unit?: string): string => {
  if (!unit) return '/ day';
  const u = unit.toLowerCase().trim();
  if (u.includes('hour') || u === 'per hour') return '/ hour';
  if (u.includes('half') || u === 'per half day') return '/ half day';
  if (u.includes('week') || u === 'per week') return '/ week';
  if (u.includes('day') || u === 'per day') return '/ day';
  return `/ ${unit.replace(/^per\s+/i, '').toLowerCase()}`;
};

export const formatAdPrice = (ad: { price?: number; rentalPrice?: number; listingIntent?: string; category?: string; pricingUnit?: string; country?: string }): string => {
  const isHire = ad.listingIntent === 'hire' || ad.category === 'Boats for Hire';
  const val = isHire ? (ad.rentalPrice ?? ad.price) : ad.price;
  const base = formatPrice(val, ad.country);
  if (isHire) {
    if (base === 'Free') return 'Free Hire';
    return `${base} ${formatRentalPriceUnit(ad.pricingUnit)}`;
  }
  return base;
};

export const generateSlug = (title: string): string => {
  if (!title) return '';
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[-\s]+/g, '-');
};

export const getAdUrl = (ad: { id: string; title: string }): string => {
  const slug = generateSlug(ad.title);
  return `/anuncio/${slug ? `${slug}-` : ''}${ad.id}`;
};

export const isUnitedKingdomCountry = (country?: string | null): boolean =>
  !country?.trim() || ['united kingdom', 'reino unido', 'uk', 'gb', 'great britain'].includes(country.trim().toLowerCase());

export const isPubliclyIndexableAd = (ad: {
  status?: string;
  adStatus?: string;
  isHidden?: boolean;
  isArchived?: boolean;
  deleted?: boolean;
  isDeleted?: boolean;
  expirationDate?: unknown;
}): boolean => {
  const status = (ad.status || '').toLowerCase();
  const adStatus = (ad.adStatus || '').toLowerCase();
  const sold = status === 'sold' || adStatus === 'sold';
  if (ad.isHidden || ad.isArchived || ad.deleted || ad.isDeleted) return false;
  if ((!sold && !['approved', 'active'].includes(status)) || ['expired', 'archived', 'deleted', 'hidden'].includes(status) || ['expired', 'archived', 'deleted', 'hidden'].includes(adStatus)) return false;
  const expiration = ad.expirationDate as any;
  const expiryDate = expiration?.toDate?.() ?? (expiration ? new Date(expiration as string | number) : null);
  return sold || !expiryDate || Number.isNaN(expiryDate.getTime()) || expiryDate.getTime() > Date.now();
};

export const extractIdFromSlug = (param: string | undefined): string => {
  if (!param) return '';
  const parts = param.split('-');
  return parts[parts.length - 1];
};

export const getAdLocationLabel = (ad: { category: string; city: string; region?: string; country?: string; serviceCoverage?: string }): string => {
  const isService = ad.category === 'Marine Services' || ad.category?.toLowerCase() === 'marine services' || ad.category?.includes('Service');
  const regionName = ad.region || getRegionForCity(ad.city);
  if (isService) {
    const coverage = ad.serviceCoverage || 'city';
    switch (coverage) {
      case 'radius20':
        return `${ad.city} + 20 miles`;
      case 'radius50':
        return `${ad.city} + 50 miles`;
      case 'county':
        return regionName ? `${regionName} (${ad.city})` : `Region (${ad.city})`;
      case 'uk':
      case 'portugal':
        return 'UK Nationwide Service';
      case 'online':
        return 'Online Service';
      case 'city':
      default:
        break;
    }
  }
  if (regionName && ad.city) {
    return `${regionName} • ${ad.city}`;
  }
  return ad.city || regionName || 'United Kingdom';
};

import React, { useState, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { collection, query, orderBy, limit, updateDoc, doc, serverTimestamp, setDoc, deleteDoc, getDoc, getDocs, where, writeBatch } from 'firebase/firestore';
import { deleteObject, ref } from 'firebase/storage';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { db, storage, handleFirestoreError, OperationType, getDocsWithCacheFallback } from '../firebase';
import { Ad, UserProfile } from '../types';
import { clearHomeCache } from '../utils/cache';
import { isCurrentlyArchived } from '../utils/listingArchive';
import { collectFirebaseStoragePaths, deleteFirebaseStoragePaths } from '../utils/firebaseStorageMedia';
import { motion, AnimatePresence } from 'motion/react';
import OptimizedImage from '../components/OptimizedImage';
import { awardAdApprovalPoints } from '../utils/rewards';
import { brokerRequest } from '../utils/brokers';
import { 
  Clock, 
  Archive, 
  Trash2, 
  Edit,
  RefreshCcw,
  CheckCircle, 
  XCircle, 
  Eye, 
  EyeOff,
  MessageSquare,
  Search,
  Filter,
  AlertCircle,
  X,
  MapPin,
  Tag,
  Image as ImageIcon,
  LayoutGrid,
  List,
  ShieldAlert,
  ShieldCheck,
  CreditCard,
  Mail,
  Phone,
  UserRound,
  ExternalLink,
  Copy,
  MessageCircle
} from 'lucide-react';
import { format, formatDistanceToNow, addDays } from 'date-fns';
import { pt } from 'date-fns/locale';
import { formatPrice } from '../utils';
import { sendEmailGeneric, getSellerEmail } from '../utils/emailService';
import { useAuth } from '../context/AuthContext';
import { useSettings } from '../context/SettingsContext';
import { addPlanDuration, getPlanDurationDays, normalizeListingPlan } from '../utils/planDuration';
import {
  buildListingApprovalActivationFields,
  buildOwnerClaimFields,
  buildPriceOnRequestFields,
  buildRemoveOwnerClaimFields,
  isAdminCreatedStandardBoatListing,
} from '../utils/adminListingOptions';
import AdminTimestampAudit from '../components/AdminTimestampAudit';
import { 
  isPaidAd, 
  getAdPlanLabel, 
  formatUKDate, 
  formatUKDateTime, 
  getAdPaymentClassification 
} from '../utils/paymentUtils';

export { 
  isPaidAd, 
  getAdPlanLabel, 
  formatUKDate, 
  formatUKDateTime, 
  getAdPaymentClassification 
};

interface ColumnOption {
  id: string;
  label: string;
  mandatory?: boolean;
}

const ALL_COLUMNS: ColumnOption[] = [
  { id: 'foto', label: 'Photo' },
  { id: 'titulo', label: 'Title', mandatory: true },
  { id: 'preco', label: 'Price' },
  { id: 'status', label: 'Status' },
  { id: 'pagamento', label: 'Payment' },
  { id: 'vendedor', label: 'Seller' },
  { id: 'pais', label: 'Country' },
  { id: 'cidade', label: 'City' },
  { id: 'criacao', label: 'Created' },
  { id: 'expiracao', label: 'Expiry' },
  { id: 'vistas', label: 'Views' },
  { id: 'cliques', label: 'Clicks' },
  { id: 'acoes', label: 'Quick actions', mandatory: true },
];

const AdminAds = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, profile, isAdmin } = useAuth();
  const { settings, categories } = useSettings();

  // Synchronized horizontal scrollbars for the wide admin table.
  const topTableScrollRef = useRef<HTMLDivElement>(null);
  const mainTableScrollRef = useRef<HTMLDivElement>(null);
  const filtersSectionRef = useRef<HTMLDivElement>(null);

  const syncTableScroll = (source: 'top' | 'main') => {
    const top = topTableScrollRef.current;
    const main = mainTableScrollRef.current;
    if (!top || !main) return;

    if (source === 'top') {
      if (main.scrollLeft !== top.scrollLeft) main.scrollLeft = top.scrollLeft;
    } else if (top.scrollLeft !== main.scrollLeft) {
      top.scrollLeft = main.scrollLeft;
    }
  };
  const assistedPlanPrices = {
    standard: Number(settings?.planPrices?.standard ?? 4.99),
    featured: Number(settings?.planPrices?.featured ?? 7.99),
    premium: Number(settings?.planPrices?.premium ?? 12.99),
  };
  const [ads, setAds] = useState<Ad[]>([]);
  const [loading, setLoading] = useState(true);
  const [adFilter, setAdFilter] = useState<string>(searchParams.get('status') || 'all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAd, setSelectedAd] = useState<Ad | null>(null);
  const [sellerProfile, setSellerProfile] = useState<UserProfile | null>(null);
  const [sellerProfileLoading, setSellerProfileLoading] = useState(false);
  const [sellerProfileError, setSellerProfileError] = useState<string | null>(null);
  const [sellerAdsCount, setSellerAdsCount] = useState<number | null>(null);

  const [selectedAdIds, setSelectedAdIds] = useState<string[]>([]);
  const [batchLoading, setBatchLoading] = useState(false);

  useEffect(() => {
    const status = searchParams.get('status');
    if (status) {
      setAdFilter(status);
    }
    const selectAllParam = searchParams.get('selectAll') === 'true';
    if (selectAllParam && ads.length > 0) {
      const targetFilter = status || 'all';
      const targetFiltered = ads.filter(ad => {
        const matchesFilter = targetFilter === 'all' 
          ? true 
          : targetFilter === 'duplicates' 
            ? ad.isDuplicate === true 
            : targetFilter === 'paid'
              ? isPaidAd(ad)
              : targetFilter === 'archived'
                ? isCurrentlyArchived(ad)
              : (ad.status === targetFilter || ad.adStatus === targetFilter);
        return matchesFilter;
      });
      if (targetFiltered.length > 0) {
        setSelectedAdIds(targetFiltered.map(a => a.id));
      }
    }
  }, [searchParams, ads]);

  // New States for ERP / Scalability TabelaMode
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() => {
    return (localStorage.getItem('admin_ads_view_mode') as 'cards' | 'table') || 'cards';
  });
  const [countryFilter, setCountryFilter] = useState<'all' | 'Portugal' | 'Reino Unido'>('all');
  const [listingTypeFilter, setListingTypeFilter] = useState<'all' | 'sale' | 'hire'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [batchCategorySelection, setBatchCategorySelection] = useState<string>('Boats for Sale');
  const [periodFilter, setPeriodFilter] = useState<'all' | 'today' | '7days' | '30days'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [fetchLimit, setFetchLimit] = useState(100);
  const pageSize = 50;

  const [visibleColumns, setVisibleColumns] = useState<string[]>(() => {
    const saved = localStorage.getItem('admin_ads_visible_columns');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Garante que os campos obrigatorios estão sempre presentes
          return Array.from(new Set([...parsed, 'titulo', 'acoes']));
        }
      } catch (e) {
        console.error('Erro ao processar as colunas visíveis salvas:', e);
      }
    }
    // Por padrão exibe todas as colunas
    return ALL_COLUMNS.map(col => col.id);
  });

  useEffect(() => {
    localStorage.setItem('admin_ads_visible_columns', JSON.stringify(visibleColumns));
  }, [visibleColumns]);

  const isColVisible = (id: string) => visibleColumns.includes(id);

  const [adminImagePositionX, setAdminImagePositionX] = useState<number>(50);
  const [adminImagePositionY, setAdminImagePositionY] = useState<number>(50);
  const [adminImageZoom, setAdminImageZoom] = useState<number>(1);
  const [savingPosition, setSavingPosition] = useState(false);
  const [savedPositionSuccess, setSavedPositionSuccess] = useState(false);
  const [claimActionLoading, setClaimActionLoading] = useState(false);
  const [resendingEmailId, setResendingEmailId] = useState<string | null>(null);
  const [assistedPaymentAd, setAssistedPaymentAd] = useState<Ad | null>(null);
  const [assistedPaymentPlan, setAssistedPaymentPlan] = useState<'standard' | 'featured' | 'premium'>('standard');
  const [assistedPaymentLoading, setAssistedPaymentLoading] = useState(false);
  const [assistedPaymentUrl, setAssistedPaymentUrl] = useState('');
  const [assistedPaymentError, setAssistedPaymentError] = useState<string | null>(null);
  const [courtesyPlan, setCourtesyPlan] = useState<'standard' | 'featured' | 'premium'>('featured');
  const [courtesyDuration, setCourtesyDuration] = useState<'7' | '30' | '60' | 'custom'>('30');
  const [courtesyCustomDate, setCourtesyCustomDate] = useState('');
  const [courtesyReason, setCourtesyReason] = useState('');
  const [courtesySaving, setCourtesySaving] = useState(false);

  const openAssistedPayment = (ad: Ad) => {
    setAssistedPaymentAd(ad);
    setAssistedPaymentPlan('standard');
    setAssistedPaymentUrl('');
    setAssistedPaymentError(null);
  };

  const closeAssistedPayment = () => {
    setAssistedPaymentAd(null);
    setAssistedPaymentUrl('');
    setAssistedPaymentError(null);
    setAssistedPaymentLoading(false);
  };

  const handleGenerateAssistedPayment = async () => {
    if (!assistedPaymentAd || !user) return;

    setAssistedPaymentLoading(true);
    setAssistedPaymentError(null);
    setAssistedPaymentUrl('');

    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/admin/create-assisted-payment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          adId: assistedPaymentAd.id,
          plan: assistedPaymentPlan,
        }),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok || !data?.url) {
        throw new Error(data?.errorMessage || data?.error || 'Could not create the assisted payment link.');
      }

      setAssistedPaymentUrl(data.url);
    } catch (err: any) {
      console.error('[AdminAds] Assisted payment error:', err);
      setAssistedPaymentError(err?.message || 'Could not create the assisted payment link.');
    } finally {
      setAssistedPaymentLoading(false);
    }
  };

  const copyAssistedPaymentLink = async () => {
    if (!assistedPaymentUrl) return;
    try {
      await navigator.clipboard.writeText(assistedPaymentUrl);
      alert('Payment link copied!');
    } catch (err) {
      console.error('[AdminAds] Failed to copy payment link:', err);
      alert('Could not copy the payment link.');
    }
  };

  const shareAssistedPaymentWhatsApp = () => {
    if (!assistedPaymentUrl || !assistedPaymentAd) return;
    const planLabels = {
      standard: `Standard Listing (£${assistedPlanPrices.standard.toFixed(2)})`,
      featured: `Featured Listing (£${assistedPlanPrices.featured.toFixed(2)})`,
      premium: `Premium Featured (£${assistedPlanPrices.premium.toFixed(2)})`,
    };
    const message = `ConnectBoat payment for "${assistedPaymentAd.title}" - ${planLabels[assistedPaymentPlan]}: ${assistedPaymentUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
  };

  const formatSellerDate = (value: any): string => {
    if (!value) return 'Not available';
    try {
      const dateValue = typeof value?.toDate === 'function'
        ? value.toDate()
        : value instanceof Date
          ? value
          : value?.seconds
            ? new Date(value.seconds * 1000)
            : new Date(value);

      if (Number.isNaN(dateValue.getTime())) return 'Not available';
      return format(dateValue, 'dd MMM yyyy HH:mm');
    } catch {
      return 'Not available';
    }
  };

  const handleGrantCourtesy = async () => {
    if (!selectedAd || !user) return;
    if (!courtesyReason.trim()) {
      alert('Please enter the reason for the courtesy.');
      return;
    }

    const startedAt = new Date();
    const expiresAt = courtesyDuration === 'custom'
      ? new Date(`${courtesyCustomDate}T23:59:59`)
      : addDays(startedAt, Number(courtesyDuration));

    if (Number.isNaN(expiresAt.getTime()) || expiresAt <= startedAt) {
      alert('Please choose a valid future expiration date.');
      return;
    }

    const isFeaturedPlan = courtesyPlan === 'featured' || courtesyPlan === 'premium';
    const updates = {
      plan: courtesyPlan,
      planType: courtesyPlan,
      planStartedAt: startedAt,
      planExpiresAt: expiresAt,
      isCourtesy: true,
      courtesyGrantedBy: user.uid,
      courtesyReason: courtesyReason.trim(),
      isFeatured: isFeaturedPlan,
      featuredLevel: courtesyPlan,
      featuredActivatedAt: startedAt,
      featuredUntil: expiresAt,
      isPermanentFeatured: false,
      updatedAt: serverTimestamp()
    };

    setCourtesySaving(true);
    try {
      await updateDoc(doc(db, 'ads', selectedAd.id), updates);
      clearHomeCache();
      setAds(prev => prev.map(ad => ad.id === selectedAd.id ? ({ ...ad, ...updates } as Ad) : ad));
      setSelectedAd(prev => prev ? ({ ...prev, ...updates } as Ad) : null);
      setCourtesyReason('');
      setCourtesyCustomDate('');
      alert('Courtesy plan granted without creating a charge.');
    } catch (err) {
      console.error('[AdminAds] Failed to grant courtesy plan:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${selectedAd.id}`);
    } finally {
      setCourtesySaving(false);
    }
  };

  const handleRemovePlanBenefit = async () => {
    if (!selectedAd || !user) return;
    if (!window.confirm('Remove the current courtesy or plan benefit? The listing category will not change.')) return;

    const now = new Date();
    const updates = {
      plan: 'standard' as const,
      planType: 'standard' as const,
      planStartedAt: null,
      planExpiresAt: now,
      isCourtesy: false,
      courtesyGrantedBy: null,
      courtesyReason: null,
      isFeatured: false,
      featuredLevel: 'standard',
      featuredUntil: now,
      isPermanentFeatured: false,
      planBenefitRemovedAt: serverTimestamp(),
      planBenefitRemovedBy: user.uid,
      updatedAt: serverTimestamp()
    };

    setCourtesySaving(true);
    try {
      await updateDoc(doc(db, 'ads', selectedAd.id), updates);
      clearHomeCache();
      setAds(prev => prev.map(ad => ad.id === selectedAd.id ? ({ ...ad, ...updates } as Ad) : ad));
      setSelectedAd(prev => prev ? ({ ...prev, ...updates } as Ad) : null);
      alert('Plan benefit removed. The original category was preserved.');
    } catch (err) {
      console.error('[AdminAds] Failed to remove plan benefit:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${selectedAd.id}`);
    } finally {
      setCourtesySaving(false);
    }
  };

  useEffect(() => {
    let cancelled = false;

    const loadSellerProfile = async () => {
      const sellerId = selectedAd?.sellerId?.trim();

      setSellerProfile(null);
      setSellerAdsCount(null);
      setSellerProfileError(null);

      if (!sellerId) return;

      setSellerProfileLoading(true);
      try {
        const [profileSnap, sellerAdsSnap] = await Promise.all([
          getDoc(doc(db, 'users', sellerId)),
          getDocs(query(collection(db, 'ads'), where('sellerId', '==', sellerId)))
        ]);

        if (cancelled) return;

        if (profileSnap.exists()) {
          setSellerProfile({
            id: profileSnap.id,
            ...(profileSnap.data() as UserProfile)
          });
        } else {
          setSellerProfileError('The user profile was not found in users/{uid}.');
        }

        setSellerAdsCount(sellerAdsSnap.size);
      } catch (err) {
        console.error('[AdminAds] Failed to load seller profile:', err);
        if (!cancelled) {
          setSellerProfileError('Could not load the seller account details.');
        }
      } finally {
        if (!cancelled) setSellerProfileLoading(false);
      }
    };

    loadSellerProfile();

    return () => {
      cancelled = true;
    };
  }, [selectedAd?.id, selectedAd?.sellerId]);

  useEffect(() => {
    if (selectedAd) {
      setAdminImagePositionX(selectedAd.imagePositionX !== undefined ? selectedAd.imagePositionX : 50);
      setAdminImagePositionY(selectedAd.imagePositionY !== undefined ? selectedAd.imagePositionY : 50);
      setAdminImageZoom(selectedAd.imageZoom !== undefined ? selectedAd.imageZoom : 1);
    }
  }, [selectedAd]);

  const handleSaveEnquadramento = async () => {
    if (!selectedAd) return;
    setSavingPosition(true);
    try {
      const coverUrl = selectedAd.imageUrl || (selectedAd.images && selectedAd.images[0]) || '';
      await updateDoc(doc(db, 'ads', selectedAd.id), {
        imagePositionX: adminImagePositionX,
        imagePositionY: adminImagePositionY,
        imageZoom: adminImageZoom,
        coverImageSettings: {
          imageUrl: coverUrl,
          x: adminImagePositionX,
          y: adminImagePositionY,
          zoom: adminImageZoom,
        },
        updatedAt: serverTimestamp()
      });
      clearHomeCache();
      setAds(prevAds => prevAds.map(ad => ad.id === selectedAd.id ? { 
        ...ad, 
        imagePositionX: adminImagePositionX, 
        imagePositionY: adminImagePositionY,
        imageZoom: adminImageZoom,
        coverImageSettings: {
          imageUrl: coverUrl,
          x: adminImagePositionX,
          y: adminImagePositionY,
          zoom: adminImageZoom,
        }
      } as Ad : ad));
      setSelectedAd(prev => prev ? {
        ...prev,
        imagePositionX: adminImagePositionX,
        imagePositionY: adminImagePositionY,
        imageZoom: adminImageZoom,
        coverImageSettings: {
          imageUrl: coverUrl,
          x: adminImagePositionX,
          y: adminImagePositionY,
          zoom: adminImageZoom,
        }
      } : null);
      setSavedPositionSuccess(true);
      setTimeout(() => {
        setSavedPositionSuccess(false);
      }, 2000);
    } catch (err) {
      console.error(err);
      alert('Erro ao guardar enquadramento.');
    } finally {
      setSavingPosition(false);
    }
  };

  useEffect(() => {
    fetchAds();
  }, []);

  const [renewingId, setRenewingId] = useState<string | null>(null);

  const fetchAds = async (customLimit?: number | null) => {
    try {
      setLoading(true);
      const currentLimit = customLimit !== undefined && customLimit !== null ? customLimit : fetchLimit;
      const q = query(collection(db, 'ads'), orderBy('createdAt', 'desc'), limit(currentLimit));
      const querySnapshot = await getDocsWithCacheFallback(q, 'admin/ads');
      const adsData = querySnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as Ad));
      setAds(adsData);
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'ads');
    } finally {
      setLoading(false);
    }
  };

  const handleLoadMore = () => {
    const newLimit = fetchLimit + 100;
    setFetchLimit(newLimit);
    fetchAds(newLimit);
  };

  const handleAdAction = async (adId: string, status: string) => {
    try {
      const adToUpdate = ads.find(a => a.id === adId) || (selectedAd?.id === adId ? selectedAd : null);

      const updatePayload: Record<string, any> = {
        status,
        updatedAt: serverTimestamp()
      };

      const isPartnerVoucherPendingApproval = Boolean(
        status === 'approved' && adToUpdate && adToUpdate.status === 'pending' &&
        Boolean((adToUpdate as any).partnerCode) &&
        Number((adToUpdate as any).partnerVoucherDurationDays) > 0
      );

      const isPaidPendingApproval = Boolean(
        status === 'approved' &&
        adToUpdate &&
        (isPaidAd(adToUpdate) || isPartnerVoucherPendingApproval) &&
        adToUpdate.status === 'pending'
      );

      const isCourtesyPendingApproval = Boolean(
        status === 'approved' && adToUpdate?.status === 'pending' &&
        (adToUpdate as any)?.isCourtesy === true && (adToUpdate as any)?.courtesyCreditId
      );

      // An unpaid Standard boat listing created by an administrator and
      // left pending gets the configured Standard duration from manual
      // approval. Paid, voucher-funded and courtesy listings keep their
      // existing activation paths below, and an expiry or permanent
      // featured benefit already on the listing is never overwritten.
      const isAdminStandardManualApproval = Boolean(
        status === 'approved' &&
        adToUpdate?.status === 'pending' &&
        isAdminCreatedStandardBoatListing(adToUpdate as Record<string, any>) &&
        !isPaidPendingApproval &&
        !isCourtesyPendingApproval &&
        !(adToUpdate as any)?.expirationDate &&
        !(adToUpdate as any)?.planExpiresAt &&
        (adToUpdate as any)?.isPermanentFeatured !== true
      );
      const shouldActivateOnApproval = isPaidPendingApproval || isAdminStandardManualApproval;

      if (isCourtesyPendingApproval && adToUpdate && user) {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/stripe/create-checkout-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ action: 'courtesy_credit_approve', userId: adToUpdate.sellerId, adId }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result?.success !== true) {
          throw new Error(result?.errorMessage || result?.error || 'Could not activate the Courtesy Listing Credit.');
        }
      }

      if (shouldActivateOnApproval && adToUpdate) {
        const voucherDuration = Number(isPartnerVoucherPendingApproval ? (adToUpdate as any).partnerVoucherDurationDays : 0);

        // Listing duration starts when moderation activates the plan. A
        // voucher duration, when present, still wins over global settings.
        Object.assign(updatePayload, buildListingApprovalActivationFields({
          settings,
          plan: adToUpdate.plan,
          category: adToUpdate.category,
          explicitDurationDays: voucherDuration > 0 ? voucherDuration : undefined,
          timestamp: () => serverTimestamp(),
        }));
        if ((adToUpdate as any).adminCreatedStandardListing === true) {
          updatePayload.adminCreatedStandardListing = false;
        }
        if (isPaidPendingApproval) {
          updatePayload.isCourtesy = false;
          updatePayload.courtesyGrantedBy = null;
          updatePayload.courtesyReason = null;
        }
      }

      if (!isCourtesyPendingApproval) await updateDoc(doc(db, 'ads', adId), updatePayload);
      else if (adToUpdate) {
        const duration = getPlanDurationDays(settings, adToUpdate.plan, adToUpdate.category, (adToUpdate as any).courtesyDurationDays || (adToUpdate as any).partnerVoucherDurationDays);
        const expiresAt = addPlanDuration(new Date(), duration);
        updatePayload.adStatus = 'active';
        updatePayload.activatedAt = serverTimestamp();
        updatePayload.expirationDate = expiresAt;
        updatePayload.planType = normalizeListingPlan(adToUpdate.plan);
        updatePayload.planStartedAt = serverTimestamp();
        updatePayload.planExpiresAt = expiresAt;
        updatePayload.isFeatured = ['featured', 'premium'].includes(normalizeListingPlan(adToUpdate.plan));
        if (updatePayload.isFeatured) {
          updatePayload.featuredActivatedAt = serverTimestamp();
          updatePayload.featuredUntil = expiresAt;
        }
        updatePayload.isCourtesy = true;
        if ((adToUpdate as any).adminCreatedStandardListing === true) {
          updatePayload.adminCreatedStandardListing = false;
        }
        updatePayload.courtesyGrantedBy = (adToUpdate as any).courtesyGrantedBy || user?.uid;
        await updateDoc(doc(db, 'ads', adId), updatePayload);
      }
      if (status === 'approved' && adToUpdate?.status === 'pending' && user) {
        try {
          const idToken = await user.getIdToken();
          await fetch('/api/analytics/ad-events', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify({ action: 'published', adId }),
          });
        } catch (error) {
          console.warn('[Analytics] Listing publication tracking unavailable:', error);
        }
      }
      if (status === 'approved' && adToUpdate?.brokerPaymentVerified) {
        try { await brokerRequest('recordApproval', { adId }); }
        catch (error) { console.warn('[Broker Programme] Approval ledger will be reconciled on the next broker request.', error); }
      }
      clearHomeCache();

      if (adToUpdate && adToUpdate.sellerId) {
        const isSelfOwned = user?.uid && (adToUpdate.sellerId.trim() === user.uid);

        if (status === 'approved') {
          try {
            await awardAdApprovalPoints(adToUpdate.sellerId, adId);
          } catch (pointsErr) {
            console.error("Error awarding ad approved points:", pointsErr);
          }

          if (!isSelfOwned) {
            try {
              const notifId = `approval_${adId}_${Date.now()}`;
              const notifData = {
                userId: adToUpdate.sellerId.trim(),
                title: 'Listing approved',
                message: `Your listing "${adToUpdate.title}" has been approved and is now live.`,
                createdAt: serverTimestamp(),
                read: false,
                adId: adId,
                type: 'ad_approved'
              };
              await setDoc(doc(db, 'notifications', notifId), notifData);
              console.log('[AdminAds] Approval notification saved!');
            } catch (notifErr) {
              console.warn('[AdminAds] Failed to create approval notification:', notifErr);
            }

            // Normal flow: resolve the seller account e-mail from sellerId.
            getSellerEmail(adToUpdate.sellerId.trim()).then((email) => {
              if (email) {
                sendEmailGeneric('anuncio_aprovado', email, {
                  sellerName: adToUpdate.sellerName || 'Advertiser',
                  adTitle: adToUpdate.title,
                  adId: adId
                }).catch(err => console.warn('[AdminAds] Failed to send approval email:', err));
              }
            }).catch(err => console.warn('[AdminAds] Failed to get seller email:', err));
          } else {
            const isAdminAssisted = (adToUpdate as any).paymentFlow === 'admin_assisted';
            const adminEmail = String(user?.email || (profile as any)?.email || '').trim().toLowerCase();
            const customerEmailCandidates = [
              (adToUpdate as any).contactEmail,
              (adToUpdate as any).sellerEmail,
              (adToUpdate as any).userEmail,
            ]
              .map(value => String(value || '').trim())
              .filter(value => value.includes('@'));

            const assistedCustomerEmail = customerEmailCandidates.find(
              email => email.toLowerCase() !== adminEmail
            );

            if (isAdminAssisted && assistedCustomerEmail) {
              sendEmailGeneric('anuncio_aprovado', assistedCustomerEmail, {
                sellerName: adToUpdate.sellerName || 'Advertiser',
                adTitle: adToUpdate.title,
                adId: adId
              })
                .then(() => console.log(`[AdminAds] Assisted approval email sent to customer ${assistedCustomerEmail}`))
                .catch(err => console.warn('[AdminAds] Failed to send assisted customer approval email:', err));
            } else {
              console.log('[AdminAds] Skipping approval email & notification for self-owned ad without a different customer email');
            }
          }

        } else if (status === 'rejected') {
          if (!isSelfOwned) {
            try {
              const notifId = `rejection_${adId}_${Date.now()}`;
              const notifData = {
                userId: adToUpdate.sellerId.trim(),
                title: 'Listing rejected',
                message: `Your listing "${adToUpdate.title}" could not be approved by the moderation team.`,
                createdAt: serverTimestamp(),
                read: false,
                adId: adId,
                type: 'ad_rejected'
              };
              await setDoc(doc(db, 'notifications', notifId), notifData);
            } catch (notifErr) {
              console.warn('[AdminAds] Failed to create rejection notification:', notifErr);
            }

            // Send rejection email (async)
            getSellerEmail(adToUpdate.sellerId.trim()).then((email) => {
              if (email) {
                sendEmailGeneric('anuncio_rejeitado', email, {
                  sellerName: adToUpdate.sellerName || 'Advertiser',
                  adTitle: adToUpdate.title,
                  reason: 'Description inadequacy, invalid price or content contrary to terms.'
                }).catch(err => console.warn('[AdminAds] Failed to send rejection email:', err));
              }
            }).catch(err => console.warn('[AdminAds] Failed to get seller email:', err));
          } else {
            console.log('[AdminAds] Skipping rejection email & notification for self-owned ad');
          }
        }
      }

      const activatedAt = shouldActivateOnApproval || isCourtesyPendingApproval ? new Date() : null;
      const activatedAd = adToUpdate;
      setAds(prevAds => prevAds.map(ad => ad.id === adId ? {
        ...ad,
        status,
        ...((shouldActivateOnApproval || isCourtesyPendingApproval) && activatedAt && activatedAd ? {
          awaitingAdminActivation: false,
          awaitingAdminApproval: false,
          adStatus: 'active',
          activatedAt,
          expirationDate: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          featuredUntil: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          planType: (ad.plan || 'standard') as any,
          planStartedAt: activatedAt,
          planExpiresAt: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          isCourtesy: isCourtesyPendingApproval,
          isFeatured: (ad.plan || '').toLowerCase() === 'featured' || (ad.plan || '').toLowerCase() === 'premium',
          featuredLevel: (ad.plan || '').toLowerCase() === 'premium' ? 'premium' : (ad.plan || '').toLowerCase() === 'featured' ? 'featured' : 'standard'
        } : {})
      } as Ad : ad));
      setSelectedAd(prev => prev && prev.id === adId ? {
        ...prev,
        status: status as any,
        ...((shouldActivateOnApproval || isCourtesyPendingApproval) && activatedAt && activatedAd ? {
          awaitingAdminActivation: false,
          awaitingAdminApproval: false,
          adStatus: 'active',
          activatedAt,
          expirationDate: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          featuredUntil: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          planType: (prev.plan || 'standard') as any,
          planStartedAt: activatedAt,
          planExpiresAt: addPlanDuration(activatedAt, getPlanDurationDays(settings, activatedAd.plan, activatedAd.category, (activatedAd as any).courtesyDurationDays || (activatedAd as any).partnerVoucherDurationDays)),
          isCourtesy: isCourtesyPendingApproval
        } : {})
      } as Ad : prev);
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `ads/${adId}`);
      return false;
    }
  };

  const deleteListingMedia = async (ad: Ad) => {
    const bucket = storage.app.options.storageBucket;
    const paths = collectFirebaseStoragePaths(
      [ad.imageUrl, ...(Array.isArray(ad.images) ? ad.images : []), ad.videoUrl, ad.tempVideoUrl],
      bucket
    );
    await deleteFirebaseStoragePaths(paths, path => deleteObject(ref(storage, path)));
  };

  const permanentlyDeleteListing = async (ad: Ad) => {
    if (!user) throw new Error('Administrator session unavailable.');
    const auditRef = doc(db, 'deletedListingAudits', ad.id);
    const existingAudit = await getDoc(auditRef);
    if (!existingAudit.exists()) {
      await setDoc(auditRef, {
        listingId: ad.id,
        sellerId: ad.sellerId || null,
        deletedAt: serverTimestamp(),
        deletedBy: user.uid,
        deletionSource: 'admin_manage_listings',
        listingSnapshot: ad
      });
    }
    await deleteListingMedia(ad);
    await deleteDoc(doc(db, 'ads', ad.id));
  };

  const handleDeleteAd = async (adId: string) => {
    if (!window.confirm('Are you sure you want to permanently delete this listing? This action is irreversible.')) return;
    try {
      const ad = ads.find(item => item.id === adId);
      if (!ad) throw new Error('Listing not found in the current administrative view.');
      await permanentlyDeleteListing(ad);
      clearHomeCache();
      setAds(prevAds => prevAds.filter(ad => ad.id !== adId));
      setSelectedAdIds(prev => prev.filter(id => id !== adId));
      if (selectedAd?.id === adId) setSelectedAd(null);
      alert('Listing permanently deleted successfully!');
    } catch (err: any) {
      console.error('Error deleting listing:', err);
      alert(err?.message || 'Permanent Delete failed. The listing was kept so the cleanup can be retried safely.');
    }
  };

  const handleToggleHideAd = async (adId: string, currentIsHidden?: boolean) => {
    const newIsHidden = !currentIsHidden;
    try {
      await updateDoc(doc(db, 'ads', adId), { 
        isHidden: newIsHidden,
        updatedAt: serverTimestamp()
      });
      clearHomeCache();
      setAds(prevAds => prevAds.map(ad => ad.id === adId ? { ...ad, isHidden: newIsHidden } as Ad : ad));
      if (selectedAd?.id === adId) {
        setSelectedAd(prev => prev ? { ...prev, isHidden: newIsHidden } : null);
      }
    } catch (err) {
      console.error('Error toggling hide status:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${adId}`);
    }
  };

  const handleTogglePriceOnRequest = async (adId: string, currentValue?: boolean) => {
    const newValue = !Boolean(currentValue);
    try {
      await updateDoc(doc(db, 'ads', adId), {
        ...buildPriceOnRequestFields(newValue),
        updatedAt: serverTimestamp()
      });
      clearHomeCache();

      setAds(prevAds => prevAds.map(ad =>
        ad.id === adId ? ({ ...ad, priceOnRequest: newValue } as any) : ad
      ));

      if (selectedAd?.id === adId) {
        setSelectedAd(prev => prev ? ({ ...prev, priceOnRequest: newValue } as any) : null);
      }

      alert(newValue
        ? 'Price on Request enabled for this listing.'
        : 'Price on Request disabled. The normal listing price will be shown again.'
      );
    } catch (err) {
      console.error('Error toggling Price on Request:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${adId}`);
    }
  };

  const handleBatchToggleHide = async (hideState: boolean) => {
    if (selectedAdIds.length === 0) return;
    const actionText = hideState ? 'colocar em Standby (ocultar)' : 'tornar visíveis';
    if (!window.confirm(`Tem a certeza que deseja ${actionText} ${selectedAdIds.length} anúncio(s)?`)) return;

    setBatchLoading(true);
    try {
      await Promise.all(selectedAdIds.map(id => 
        updateDoc(doc(db, 'ads', id), { 
          isHidden: hideState,
          updatedAt: serverTimestamp() 
        })
      ));
      clearHomeCache();
      setAds(prev => prev.map(a => selectedAdIds.includes(a.id) ? { ...a, isHidden: hideState } : a));
      setSelectedAdIds([]);
      alert(`Operação concluída: ${selectedAdIds.length} anúncio(s) atualizado(s).`);
    } catch (err) {
      console.error('Error batch hiding ads:', err);
      alert('Erro ao atualizar os anúncios selecionados.');
    } finally {
      setBatchLoading(false);
    }
  };

  const handleBatchSetCategory = async (category: string) => {
    if (selectedAdIds.length === 0) return;

    const selectedAds = ads.filter(ad => selectedAdIds.includes(ad.id));
    const currentCategories = Array.from(
      new Set(selectedAds.map(ad => String((ad as any).category || '').trim() || '(empty)'))
    );

    const confirmMsg = `Change category to "${category}" for ${selectedAdIds.length} selected listing(s)?\n\nCurrent categor${currentCategories.length === 1 ? 'y' : 'ies'}: ${currentCategories.join(', ')}`;
    if (!window.confirm(confirmMsg)) return;

    setBatchLoading(true);
    try {
      await Promise.all(selectedAdIds.map(id =>
        updateDoc(doc(db, 'ads', id), {
          category,
          updatedAt: serverTimestamp(),
        })
      ));

      clearHomeCache();
      setAds(prev => prev.map(ad =>
        selectedAdIds.includes(ad.id) ? ({ ...ad, category } as Ad) : ad
      ));
      if (selectedAd && selectedAdIds.includes(selectedAd.id)) {
        setSelectedAd(prev => prev ? ({ ...prev, category } as Ad) : null);
      }

      const updatedCount = selectedAdIds.length;
      setSelectedAdIds([]);
      alert(`${updatedCount} listing(s) changed to ${category}.`);
    } catch (err) {
      console.error('Error changing category in batch:', err);
      alert('Could not change the category of the selected listings.');
    } finally {
      setBatchLoading(false);
    }
  };

  const handleBatchDelete = async () => {
    if (selectedAdIds.length === 0) return;
    if (!window.confirm(`Are you sure you want to permanently delete the ${selectedAdIds.length} selected listings? This action is irreversible.`)) return;

    setBatchLoading(true);
    let successCount = 0;
    let failCount = 0;
    const successfulIds: string[] = [];
    const failureMessages: string[] = [];

    const promises = selectedAdIds.map(async (id) => {
      try {
        const ad = ads.find(item => item.id === id);
        if (!ad) throw new Error('Listing not found in the current administrative view.');
        await permanentlyDeleteListing(ad);
        successCount++;
        successfulIds.push(id);
      } catch (err: any) {
        console.error(`Error deleting listing ${id}:`, err);
        failCount++;
        failureMessages.push(`${id}: ${err?.message || 'unknown error'}`);
      }
    });

    await Promise.all(promises);
    clearHomeCache();
    setAds(prev => prev.filter(ad => !successfulIds.includes(ad.id)));
    if (selectedAd && successfulIds.includes(selectedAd.id)) setSelectedAd(null);
    setSelectedAdIds([]);
    setBatchLoading(false);
    alert(`Batch deletion completed: ${successCount} successfully deleted.${failCount > 0 ? ` Failures: ${failCount}.\n${failureMessages.join('\n')}` : ''}`);
  };

  const handleBatchAction = async (status: 'approved' | 'rejected') => {
    if (selectedAdIds.length === 0) return;
    const actionLabel = status === 'approved' ? 'approve' : 'reject';
    const confirmMsg = `Are you sure you want to ${actionLabel} the ${selectedAdIds.length} selected listings in batch?`;
    if (!window.confirm(confirmMsg)) return;

    setBatchLoading(true);
    let successCount = 0;
    let failCount = 0;

    const promises = selectedAdIds.map(async (id) => {
      const res = await handleAdAction(id, status);
      if (res) {
        successCount++;
      } else {
        failCount++;
      }
    });

    await Promise.all(promises);
    setBatchLoading(false);
    setSelectedAdIds([]);
    alert(`Batch operation completed: ${successCount} listings updated.${failCount > 0 ? ` Failures: ${failCount}` : ''}`);
  };

  const handleRenewAd = async (adId: string) => {
    setRenewingId(adId);
    try {
      const adToRenew = ads.find(ad => ad.id === adId);
      if (!adToRenew) throw new Error('Listing not found for renewal.');
      const newExpirationDate = addPlanDuration(new Date(), getPlanDurationDays(settings, adToRenew.plan || adToRenew.planType, adToRenew.category, (adToRenew as any).partnerVoucherDurationDays));
      await updateDoc(doc(db, 'ads', adId), {
        status: 'approved',
        adStatus: 'active',
        expirationDate: newExpirationDate,
        planStartedAt: new Date(),
        planExpiresAt: newExpirationDate,
        ...(adToRenew.isFeatured ? { featuredActivatedAt: new Date(), featuredUntil: newExpirationDate } : {}),
        updatedAt: serverTimestamp(),
        userNotified: true
      });
      clearHomeCache();
      
      const mockTimestamp = { toDate: () => newExpirationDate };
      
      setAds(prevAds => prevAds.map(ad => ad.id === adId ? { 
        ...ad, 
        status: 'approved', 
        adStatus: 'active',
        expirationDate: mockTimestamp 
      } as Ad : ad));
      
      alert(`Listing successfully renewed for ${getPlanDurationDays(settings, adToRenew.plan || adToRenew.planType, adToRenew.category, (adToRenew as any).partnerVoucherDurationDays)} days!`);
    } catch (err) {
      console.error('Renew error:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${adId}`);
    } finally {
      setRenewingId(null);
    }
  };

  const handleMakeClaimable = async (adId: string) => {
    if (!adId) return;
    setClaimActionLoading(true);
    try {
      const adToUpdate = ads.find(a => a.id === adId) || (selectedAd?.id === adId ? selectedAd : null);
      if (!adToUpdate) return;

      const updates = {
        ...buildOwnerClaimFields(adToUpdate as Record<string, any>),
        updatedAt: serverTimestamp()
      };

      await updateDoc(doc(db, 'ads', adId), updates);
      clearHomeCache();

      setAds(prevAds => prevAds.map(ad => ad.id === adId ? { ...ad, ...updates } as Ad : ad));
      setSelectedAd(prev => prev && prev.id === adId ? { ...prev, ...updates } as any : prev);

      alert('Listing successfully set as Claimable Business!');
    } catch (err) {
      console.error('Error making claimable:', err);
      alert('Error updating listing: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setClaimActionLoading(false);
    }
  };

  const handleRemoveClaimable = async (adId: string) => {
    if (!adId) return;
    setClaimActionLoading(true);
    try {
      const adToUpdate = ads.find(a => a.id === adId) || (selectedAd?.id === adId ? selectedAd : null);
      if (!adToUpdate) return;

      if (adToUpdate.claimStatus === 'claimed') {
        alert('Cannot remove claim status from an already approved and claimed business listing.');
        return;
      }

      const updates = {
        ...buildRemoveOwnerClaimFields(),
        updatedAt: serverTimestamp()
      };

      await updateDoc(doc(db, 'ads', adId), updates);
      clearHomeCache();

      setAds(prevAds => prevAds.map(ad => ad.id === adId ? { ...ad, ...updates } as Ad : ad));
      setSelectedAd(prev => prev && prev.id === adId ? { ...prev, ...updates } as any : prev);

      alert('Claim status removed successfully!');
    } catch (err) {
      console.error('Error removing claimable:', err);
      alert('Error updating listing: ' + (err instanceof Error ? err.message : String(err)));
    } finally {
      setClaimActionLoading(false);
    }
  };

  const handleResendPaymentEmail = async (adId: string) => {
    setResendingEmailId(adId);
    try {
      if (!user) {
        throw new Error('Authentication required.');
      }

      const idToken = await user.getIdToken();

      const res = await fetch('/api/admin/resend-payment-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${idToken}`
        },
        body: JSON.stringify({ adId })
      });

      let data: any = {};
      try {
        data = await res.json();
      } catch (jsonErr) {
        alert(`Erro na resposta do servidor (HTTP ${res.status} ${res.statusText}). O servidor não retornou JSON válido.`);
        return;
      }

      if (res.ok && data.success) {
        alert(data.message || 'E-mail de confirmação de pagamento enviado com sucesso!');
        setAds(prev => prev.map(a => a.id === adId ? {
          ...a,
          paymentConfirmationEmailSent: true,
          paymentConfirmationEmailStatus: 'sent',
          paymentConfirmationEmailError: null
        } as any : a));
        if (selectedAd?.id === adId) {
          setSelectedAd(prev => prev ? {
            ...prev,
            paymentConfirmationEmailSent: true,
            paymentConfirmationEmailStatus: 'sent',
            paymentConfirmationEmailError: null
          } as any : null);
        }
      } else {
        const errorMsg = data.errorMessage || data.error || `HTTP ${res.status} - ${res.statusText}`;
        alert(`Falha no envio do e-mail (HTTP ${res.status}): ${errorMsg}`);
      }
    } catch (err: any) {
      console.error('Error resending payment email:', err);
      alert(`Erro de ligação ao servidor: ${err?.message || 'Indisponibilidade de rede ou servidor'}`);
    } finally {
      setResendingEmailId(null);
    }
  };

  const OFFICIAL_CONNECTBOAT_CATEGORIES = [
    'Boats for Sale',
    'Boats for Hire',
    'Boat Parts',
    'Boat Engines',
    'Marine Electronics',
    'Trailers',
    'Marinas',
    'Boat Services',
    'Accessories',
    'Wanted',
  ];

  const getAdminCategoryLabel = (category: unknown): string => {
    const storedCategory = String(category ?? '').trim();
    if (!storedCategory) return 'Uncategorised';

    // These are the same legacy hire aliases already recognised by the
    // ConnectBoat listing-type filters. Unknown legacy values remain visible
    // exactly as stored instead of being silently rewritten.
    const legacyCategoryLabels: Record<string, string> = {
      'Aluguer de Barcos': 'Boats for Hire',
      'Boat Hire & Charters': 'Boats for Hire',
    };
    return legacyCategoryLabels[storedCategory] || storedCategory;
  };

  const handleRestoreArchivedAd = async (ad: Ad) => {
    if (!window.confirm('Restore this listing? Its original plan, payment and expiry date will be preserved.')) return;
    try {
      await updateDoc(doc(db, 'ads', ad.id), {
        isArchived: false,
        restoredAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      clearHomeCache();
      const localUpdates = { isArchived: false, restoredAt: new Date() };
      setAds(prev => prev.map(item => item.id === ad.id ? ({ ...item, ...localUpdates } as Ad) : item));
      setSelectedAd(prev => prev?.id === ad.id ? ({ ...prev, ...localUpdates } as Ad) : prev);
      alert('Listing restored without changing its plan, payment or expiry date.');
    } catch (err) {
      console.error('Error restoring archived listing:', err);
      handleFirestoreError(err, OperationType.UPDATE, `ads/${ad.id}`);
    }
  };

  const categoryFilterOptions = Array.from(
    new Set([
      ...(categories || []),
      ...ads.map(ad => ad.category).filter((category): category is string => Boolean(category?.trim()))
    ])
  );

  // Imported/legacy listings can exist without a category field at all,
  // or with null / an empty string. Keep a dedicated admin filter for them.
  const adsWithoutCategoryCount = ads.filter(ad => !String(ad.category ?? '').trim()).length;

  // Listings whose category exists but is not one of the 10 official ConnectBoat categories.
  // This exposes old/imported values such as legacy marketplace categories so they can be corrected.
  const adsInvalidLegacyCategoryCount = ads.filter(ad => {
    const category = String(ad.category ?? '').trim();
    return Boolean(category) && !OFFICIAL_CONNECTBOAT_CATEGORIES.includes(category);
  }).length;

  const filteredAds = ads.filter(ad => {
    // 1. Status Filter
    const matchesFilter = adFilter === 'all' 
      ? true 
      : adFilter === 'hidden'
        ? ad.isHidden === true
        : adFilter === 'duplicates' 
          ? ad.isDuplicate === true 
          : adFilter === 'paid'
            ? isPaidAd(ad)
            : adFilter === 'archived'
              ? isCurrentlyArchived(ad)
            : adFilter === 'external_promotion_allowed'
              ? (ad as any).externalPromotionConsent === true
            : adFilter === 'awaiting_activation'
              ? (
                  isPaidAd(ad) &&
                  (ad as any).paymentFlow === 'admin_assisted' &&
                  (ad as any).awaitingAdminActivation === true
                )
              : (ad.status === adFilter || ad.adStatus === adFilter);

    // 2. Country Filter
    const adCountry = ad.country || 'Portugal';
    const matchesCountry = countryFilter === 'all'
      ? true
      : adCountry.toLowerCase() === countryFilter.toLowerCase();

    // 3. Listing Type Filter
    const isHireListing =
      (ad as any).listingIntent === 'hire' ||
      ad.category === 'Boats for Hire' ||
      ad.category === 'Aluguer de Barcos' ||
      ad.category === 'Boat Hire & Charters' ||
      (ad as any).listingType === 'hire' ||
      (ad as any).listingType === 'rent';

    const matchesListingType =
      listingTypeFilter === 'all'
        ? true
        : listingTypeFilter === 'hire'
          ? isHireListing
          : !isHireListing;

    // 4. Category Filter
    const normalizedCategory = String(ad.category ?? '').trim();
    const matchesCategory = categoryFilter === 'all'
      ? true
      : categoryFilter === '__without_category__'
        ? !normalizedCategory
        : categoryFilter === '__invalid_legacy_category__'
          ? Boolean(normalizedCategory) && !OFFICIAL_CONNECTBOAT_CATEGORIES.includes(normalizedCategory)
          : normalizedCategory === categoryFilter;

    // 5. Period Filter
    let matchesPeriod = true;
    if (periodFilter !== 'all') {
      const createDate = ad.createdAt?.toDate ? ad.createdAt.toDate() : (ad.createdAt ? new Date(ad.createdAt) : null);
      if (!createDate) {
        matchesPeriod = false;
      } else {
        const createTime = createDate.getTime();
        const nowTime = new Date().getTime();
        const diffDays = (nowTime - createTime) / (1000 * 60 * 60 * 24);
        if (periodFilter === 'today' && diffDays > 1) matchesPeriod = false;
        else if (periodFilter === '7days' && diffDays > 7) matchesPeriod = false;
        else if (periodFilter === '30days' && diffDays > 30) matchesPeriod = false;
      }
    }

    // 6. Global Search Term matching: title, description, seller, city, country, or ad ID
    let matchesSearch = true;
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase().trim();
      const title = (ad.title || '').toLowerCase();
      const description = (ad.description || '').toLowerCase();
      const seller = (ad.sellerName || '').toLowerCase();
      const city = (ad.city || '').toLowerCase();
      const country = (ad.country || '').toLowerCase();
      const id = (ad.id || '').toLowerCase();
      const partner = `${ad.partnerName || ''} ${ad.partnerCode || ''}`.toLowerCase();

      matchesSearch = title.includes(term) ||
                      description.includes(term) ||
                      partner.includes(term) ||
                      seller.includes(term) ||
                      city.includes(term) ||
                      country.includes(term) ||
                      id.includes(term);
    }

    return matchesFilter && matchesCountry && matchesListingType && matchesCategory && matchesPeriod && matchesSearch;
  });

  const totalPages = Math.ceil(filteredAds.length / pageSize) || 1;

  // Keep pagination valid when an action (for example approving a pending listing)
  // removes the last item from the current filtered page. Without this, currentPage
  // can point past totalPages and the list area appears blank until a full refresh.
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const pagedAds = filteredAds.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const stats = {
    total: ads.length,
    pending: ads.filter(a => a.status === 'pending').length,
    approved: ads.filter(a => !isCurrentlyArchived(a) && (a.status === 'approved' || a.adStatus === 'active')).length,
    paid: ads.filter(a => isPaidAd(a)).length,
    awaitingActivation: ads.filter(
      a =>
        isPaidAd(a) &&
        (a as any).paymentFlow === 'admin_assisted' &&
        (a as any).awaitingAdminActivation === true
    ).length,
    expired: ads.filter(a => a.status === 'expired' || a.adStatus === 'expired').length,
    archived: ads.filter(isCurrentlyArchived).length,
  };

  const showPendingAds = () => {
    if (stats.pending <= 0) return;

    setAdFilter('pending');
    setSearchTerm('');
    setCountryFilter('all');
    setListingTypeFilter('all');
    setCategoryFilter('all');
    setPeriodFilter('all');
    setSelectedAdIds([]);
    setCurrentPage(1);

    window.requestAnimationFrame(() => {
      filtersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-black text-slate-900 tracking-tight">Manage Listings</h1>
          <p className="text-slate-500 font-medium">Approve, reject or moderate platform listings.</p>
        </div>
        {(isAdmin || profile?.role === 'admin') && (
          <button
            type="button"
            onClick={() => navigate('/create-ad?prospect=1')}
            className="px-5 py-3 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black rounded-2xl shadow-sm transition-colors"
          >
            + Create Prospect Listing
          </button>
        )}
      </div>

      <AdminTimestampAudit />

      {/* Stats Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {[
          { label: 'Total', value: stats.total, color: 'bg-slate-100 text-slate-600' },
          { label: 'Pending', value: stats.pending, color: stats.pending > 0 ? 'animate-pending-highlight text-amber-950 border-amber-300' : 'bg-amber-50 text-amber-600' },
          { label: 'Approved', value: stats.approved, color: 'bg-emerald-50 text-emerald-600' },
          { label: 'Paid', value: stats.paid, color: 'bg-emerald-100 text-emerald-800 border border-emerald-200' },
          {
            label: 'Awaiting Activation',
            value: stats.awaitingActivation,
            color: stats.awaitingActivation > 0
              ? 'bg-cyan-100 text-cyan-900 border border-cyan-300'
              : 'bg-cyan-50 text-cyan-600'
          },
          { label: 'Expired', value: stats.expired, color: 'bg-red-50 text-red-600' },
        ].map((stat, idx) => {
          const cardContent = (
            <>
              <p className="text-[10px] font-black uppercase tracking-widest opacity-70">{stat.label}</p>
              <p className="text-2xl font-black mt-1">{stat.value}</p>
            </>
          );
          const isClickablePending = stat.label === 'Pending' && stats.pending > 0;

          return isClickablePending ? (
            <button
              key={idx}
              type="button"
              onClick={showPendingAds}
              aria-label={`Show ${stats.pending} listings pending approval`}
              title="Show listings pending approval"
              className={`p-4 rounded-2xl border border-slate-100 shadow-sm transition-all text-left cursor-pointer hover:scale-[1.02] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 ${stat.color}`}
            >
              {cardContent}
            </button>
          ) : (
            <div key={idx} className={`p-4 rounded-2xl border border-slate-100 shadow-sm transition-all ${stat.color}`}>
              {cardContent}
            </div>
          );
        })}
      </div>

      {/* Advanced Filters & Search Toolbar */}
      <div ref={filtersSectionRef} className="bg-white p-5 rounded-3xl shadow-sm border border-slate-200 space-y-4 scroll-mt-6">
        {/* Top Controls: Search Bar & View Mode Toggle */}
        <div className="flex flex-col lg:flex-row gap-4 items-stretch lg:items-center justify-between">
          {/* Expanded Global Search */}
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
            <input 
              type="text"
              placeholder="Search by listing title, description, seller, city or ID..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1); // reset to page 1 on active search
              }}
              className="w-full pl-11 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all placeholder:text-slate-400"
            />
          </div>

          {/* View Mode Toggle Pill */}
          <div className="flex items-center bg-slate-100 p-1 rounded-2xl self-start lg:self-auto gap-1">
            <button
              onClick={() => {
                setViewMode('cards');
                localStorage.setItem('admin_ads_view_mode', 'cards');
              }}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${
                viewMode === 'cards'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <LayoutGrid size={15} />
              <span>Cards</span>
            </button>
            <button
              onClick={() => {
                setViewMode('table');
                localStorage.setItem('admin_ads_view_mode', 'table');
              }}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-bold transition-all ${
                viewMode === 'table'
                  ? 'bg-white text-indigo-600 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <List size={15} />
              <span>Table</span>
            </button>
          </div>
        </div>

        {/* Filters Grid */}
        <div className="grid grid-cols-1 md:grid-cols-12 xl:grid-cols-[repeat(14,minmax(0,1fr))] gap-4 pt-2 border-t border-slate-100">
          {/* Status Segmented Filter - 5 columns */}
          <div className="md:col-span-5 flex flex-col gap-1.5">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Filter by Status</label>
            <div className="flex gap-1 overflow-x-auto pb-1 md:pb-0 scrollbar-none">
              {[
                { id: 'all', label: 'All' },
                { id: 'pending', label: 'Pending' },
                { id: 'duplicates', label: 'Duplicates⚠️' },
                { id: 'approved', label: 'Active' },
                { id: 'hidden', label: 'Standby / Ocultos 👁️‍🗨️' },
                { id: 'paid', label: 'Paid listings' },
                { id: 'external_promotion_allowed', label: `External Promotion ✓ (${ads.filter(a => (a as any).externalPromotionConsent === true).length})` },
                { id: 'awaiting_activation', label: `Awaiting Activation (${stats.awaitingActivation})` },
                { id: 'expired', label: 'Expired' },
                { id: 'rejected', label: 'Rejected' },
                { id: 'archived', label: `Archived (${stats.archived})` }
              ].map((filter) => (
                <button
                  key={filter.id}
                  onClick={() => {
                    setAdFilter(filter.id);
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-[10px] font-bold uppercase tracking-wide whitespace-nowrap transition-all ${
                    adFilter === filter.id 
                      ? 'bg-indigo-600 text-white shadow-sm' 
                      : 'bg-slate-50 text-slate-500 hover:bg-slate-100 border border-slate-100'
                  }`}
                >
                  {filter.label}
                </button>
              ))}
            </div>
          </div>

          {/* Country Select Filter - 2 columns */}
          <div className="md:col-span-2 flex flex-col gap-1.5">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Country</label>
            <select
              value={countryFilter}
              onChange={(e) => {
                setCountryFilter(e.target.value as any);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-150 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-705 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all cursor-pointer"
            >
              <option value="all">🌍 All Countries</option>
              <option value="Portugal">🇵🇹 Portugal</option>
              <option value="Reino Unido">🇬🇧 United Kingdom</option>
            </select>
          </div>

          {/* Listing Type Select Filter - 2 columns */}
          <div className="md:col-span-2 flex flex-col gap-1.5">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Listing Type</label>
            <select
              value={listingTypeFilter}
              onChange={(e) => {
                setListingTypeFilter(e.target.value as 'all' | 'sale' | 'hire');
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-150 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-705 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all cursor-pointer"
            >
              <option value="all">⛵ All Listings</option>
              <option value="sale">🏷️ Boats for Sale</option>
              <option value="hire">🛥️ Boats for Hire</option>
            </select>
          </div>

          {/* Category Select Filter - 3 columns */}
          <div className="md:col-span-3 flex flex-col gap-1.5">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Category</label>
            <select
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-150 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-705 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all cursor-pointer"
            >
              <option value="all">📂 All Categories</option>
              <option value="__without_category__">⚠️ Without Category ({adsWithoutCategoryCount})</option>
              <option value="__invalid_legacy_category__">⚠️ Invalid / Legacy Category ({adsInvalidLegacyCategoryCount})</option>
              {categoryFilterOptions.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
          </div>

          {/* Period Select Filter - 2 columns */}
          <div className="md:col-span-2 flex flex-col gap-1.5">
            <label className="text-[10px] font-black uppercase tracking-wider text-slate-400">Creation Date</label>
            <select
              value={periodFilter}
              onChange={(e) => {
                setPeriodFilter(e.target.value as any);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-150 rounded-xl px-3 py-1.5 text-xs font-semibold text-slate-705 focus:outline-none focus:ring-2 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all cursor-pointer"
            >
              <option value="all">📅 All Time</option>
              <option value="today">Today (last 24h)</option>
              <option value="7days">Last 7 days</option>
              <option value="30days">Last 30 days</option>
            </select>
          </div>
         </div>
        
        {/* Visible Columns Selector */}
        {viewMode === 'table' && (
          <div className="pt-3.5 border-t border-slate-100 space-y-2">
            <h4 className="text-[10px] font-black uppercase tracking-wider text-slate-400">Visible columns</h4>
            <div className="flex flex-wrap gap-x-4 gap-y-2 bg-slate-50 p-3 rounded-xl border border-slate-150">
              {ALL_COLUMNS.map((col) => {
                const isMandatory = col.mandatory;
                const isChecked = isColVisible(col.id);
                return (
                  <label 
                    key={col.id} 
                    className={`flex items-center gap-2 text-xs font-semibold select-none transition-all ${
                      isMandatory 
                        ? 'text-indigo-600/70 cursor-not-allowed opacity-80' 
                        : isChecked 
                          ? 'text-slate-800 hover:text-indigo-600 cursor-pointer' 
                          : 'text-slate-400 hover:text-slate-600 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={isMandatory}
                      onChange={() => {
                        if (isMandatory) return;
                        if (isChecked) {
                          setVisibleColumns(prev => prev.filter(id => id !== col.id));
                        } else {
                          setVisibleColumns(prev => [...prev, col.id]);
                        }
                      }}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500/20 w-3.5 h-3.5 cursor-pointer disabled:cursor-not-allowed"
                    />
                    <span>
                      {col.label} 
                      {isMandatory && <span className="text-[8px] text-indigo-500 font-black tracking-wider uppercase ml-1">(Required)</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Info label about scope */}
        <div className="flex flex-wrap justify-between items-center gap-2 text-[10px] text-slate-400 font-medium bg-slate-50 p-2.5 rounded-xl border border-slate-100">
          <span>Searching locally in {ads.length} loaded listings.</span>
          <button 
            onClick={handleLoadMore}
            disabled={loading}
            className="text-indigo-600 hover:text-indigo-800 font-black uppercase tracking-wider transition-colors flex items-center gap-1 cursor-pointer"
          >
            <span>Fetch more listings from server (+100)</span>
          </button>
        </div>
      </div>

      {/* Batch Actions Bar */}
      <AnimatePresence>
        {selectedAdIds.length > 0 && (
          <motion.div 
            initial={{ opacity: 0, height: 0, y: -10 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -10 }}
            className="overflow-hidden mb-4"
          >
            <div className="bg-amber-50 border border-amber-200 p-4 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 shadow-sm">
              <div className="flex items-center gap-2">
                <div className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse" />
                <span className="text-xs font-black uppercase tracking-wider text-amber-900">
                  {selectedAdIds.length} {selectedAdIds.length === 1 ? 'listing selected' : 'listings selected'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <div className="flex items-center gap-2 h-9 px-2 bg-white rounded-xl border border-indigo-200 shadow-sm">
                  <Tag size={14} className="text-indigo-600 shrink-0" />
                  <select
                    value={batchCategorySelection}
                    onChange={(e) => setBatchCategorySelection(e.target.value)}
                    disabled={batchLoading}
                    className="h-7 min-w-[170px] bg-transparent text-xs font-bold text-slate-800 outline-none cursor-pointer disabled:cursor-not-allowed"
                    title="Choose the category for the selected listings"
                  >
                    {OFFICIAL_CONNECTBOAT_CATEGORIES.map((category) => (
                      <option key={category} value={category}>{category}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleBatchSetCategory(batchCategorySelection)}
                    disabled={batchLoading || !batchCategorySelection}
                    className="h-7 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-[11px] font-black transition-all cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                    title={`Set selected listings to ${batchCategorySelection}`}
                  >
                    Apply category
                  </button>
                </div>
                <button
                  onClick={() => handleBatchToggleHide(true)}
                  disabled={batchLoading}
                  className="flex-1 sm:flex-initial h-9 px-4 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-xs font-bold transition-all shadow-sm flex items-center justify-center gap-1.5 cursor-pointer"
                  title="Colocar anúncios selecionados em Standby (Ocultar)"
                >
                  <EyeOff size={14} />
                  <span>Ocultar (Standby)</span>
                </button>
                <button
                  onClick={() => handleBatchToggleHide(false)}
                  disabled={batchLoading}
                  className="flex-1 sm:flex-initial h-9 px-4 bg-white hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border border-slate-200"
                  title="Tornar anúncios selecionados visíveis no site"
                >
                  <Eye size={14} />
                  <span>Tornar Visíveis</span>
                </button>
                <button
                  onClick={() => handleBatchAction('approved')}
                  disabled={batchLoading}
                  className="flex-1 sm:flex-initial h-9 px-4 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold transition-all shadow-sm shadow-emerald-100 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle size={14} />
                  <span>Approve Selected</span>
                </button>
                <button
                  onClick={() => handleBatchAction('rejected')}
                  disabled={batchLoading}
                  className="flex-1 sm:flex-initial h-9 px-4 bg-red-50 hover:bg-red-100 text-red-600 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer border border-red-100"
                >
                  <XCircle size={14} />
                  <span>Reject Selected</span>
                </button>
                <button
                  onClick={handleBatchDelete}
                  disabled={batchLoading}
                  className="flex-1 sm:flex-initial h-9 px-4 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-sm shadow-red-100"
                >
                  <Trash2 size={14} />
                  <span>Delete Selected</span>
                </button>
                <button
                  onClick={() => setSelectedAdIds([])}
                  disabled={batchLoading}
                  className="h-9 px-3.5 bg-white border border-slate-200 text-slate-500 hover:text-slate-700 rounded-xl text-xs font-bold transition-all flex items-center justify-center cursor-pointer"
                >
                  Deselect All
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {loading ? (
        <div className="text-center py-20 text-slate-400 font-bold animate-pulse">Loading listings...</div>
      ) : filteredAds.length === 0 ? (
        <div className="text-center py-20 bg-white rounded-3xl border border-slate-200">
          <AlertCircle className="mx-auto text-slate-300 mb-4" size={48} />
          <p className="text-slate-500 font-bold">No listings found matching the selected filters.</p>
        </div>
      ) : viewMode === 'cards' ? (
        /* --- VIEW MODE: CARDS --- */
        <div className="grid grid-cols-1 gap-4">
          {pagedAds.map((ad, idx) => (
            <motion.div
              key={`${ad.id}-${idx}`}
              layout
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden hover:border-indigo-200 transition-all flex flex-col"
            >
              {/* Card Header Info */}
              <div className="p-4 sm:p-5 flex gap-4 items-start relative">
                {/* Seleção Multipla Checkbox */}
                <div className="pt-2 sm:pt-4 self-center shrink-0">
                  <input 
                    type="checkbox"
                    checked={selectedAdIds.includes(ad.id)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedAdIds(prev => [...prev, ad.id]);
                      } else {
                        setSelectedAdIds(prev => prev.filter(id => id !== ad.id));
                      }
                    }}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500/20 w-4.5 h-4.5 cursor-pointer"
                  />
                </div>
                {/* Image Container */}
                <div className="relative w-20 h-20 sm:w-24 sm:h-24 shrink-0 rounded-xl overflow-hidden bg-slate-50 border border-slate-100 flex items-center justify-center">
                  <OptimizedImage 
                    src={ad.imageUrl} 
                    alt={ad.title} 
                    className="w-full h-full object-cover" 
                    containerClassName="w-full h-full"
                  />
                  {ad.status === 'pending' && (
                    <div className="absolute top-1 left-1 w-5 h-5 bg-amber-500 text-white rounded-full flex items-center justify-center border border-white animate-pulse z-10">
                      <Clock size={10} />
                    </div>
                  )}
                </div>

                {/* Primary Metadata */}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 mb-1 bg-white">
                    <span className={`inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider ${
                      ad.status === 'approved' ? 'bg-emerald-50 text-emerald-600 border border-emerald-100' : 
                      ad.status === 'pending' ? 'bg-amber-50 text-amber-600 border border-amber-100' : 
                      'bg-red-50 text-red-600 border border-red-100'
                    }`}>
                      {isCurrentlyArchived(ad) ? 'archived' : ad.status}
                    </span>
                    {!isCurrentlyArchived(ad) && ad.adStatus && ad.adStatus !== ad.status && !(ad.status === 'pending' && ad.adStatus === 'active') && (
                      <span className={`inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider ${
                        ad.adStatus === 'active' ? 'bg-indigo-50 text-indigo-600 border border-indigo-100' : 
                        ad.adStatus === 'expired' ? 'bg-red-50 text-red-600 border border-red-100' : 
                        'bg-amber-50 text-amber-600 border border-amber-100'
                      }`}>
                        {ad.adStatus}
                      </span>
                    )}
                    {ad.isHidden && (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-amber-500 text-white shadow-xs">
                        🙈 Standby (Oculto)
                      </span>
                    )}
                    {(ad as any).externalPromotionConsent === true ? (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200" title="Seller authorised ConnectBoat to promote this listing outside ConnectBoat">
                        ✓ External Promotion: Allowed
                      </span>
                    ) : (
                      <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-slate-100 text-slate-500 border border-slate-200" title="No external promotion authorisation recorded">
                        External Promotion: Not allowed
                      </span>
                    )}
                    {/* Paid Status & Plan Badges */}
                    {(() => {
                      const pInfo = getAdPaymentClassification(ad);
                      if (pInfo.type === 'courtesy') {
                        return (
                          <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-violet-100 text-violet-800 border border-violet-200" title="Premium Courtesy Listing • £0">
                            Courtesy • £0
                          </span>
                        );
                      }
                      if (pInfo.isPaid) {
                        return (
                          <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-200" title={`Paid on ${pInfo.formattedDate || 'N/A'}`}>
                            💳 Paid
                          </span>
                        );
                      }
                      if (pInfo.type === 'legacy_free') {
                        return (
                          <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-slate-100 text-slate-600 border border-slate-200" title="Legacy / Free Listing">
                            Legacy / Free Listing
                          </span>
                        );
                      }
                      return (
                        <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-slate-100 text-slate-500 border border-slate-200" title="Payment data unavailable">
                          Payment data unavailable
                        </span>
                      );
                    })()}

                    {(ad as any).paymentFlow === 'admin_assisted' && (ad as any).awaitingAdminActivation === true && isPaidAd(ad) && (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-cyan-50 text-cyan-700 border border-cyan-200">
                        Paid / Awaiting Admin Activation
                      </span>
                    )}

                    <span className="inline-block max-w-full truncate text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-sky-50 text-sky-800 border border-sky-200" title={`Stored category: ${String(ad.category ?? '').trim() || 'Uncategorised'}`}>
                      Category: {getAdminCategoryLabel(ad.category)}
                    </span>

                    <span className={`inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider border ${getAdPlanLabel(ad).color}`}>
                      Plan: {getAdPlanLabel(ad).label}
                    </span>

                    {ad.mediaBoostEnabled && (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-purple-100 text-purple-800 border border-purple-200">
                        ⚡ Media Boost
                      </span>
                    )}

                    {getAdPaymentClassification(ad).type === 'courtesy' ? null : ad.paymentConfirmationEmailStatus === 'sent' || ad.paymentConfirmationEmailSent ? (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200" title="E-mail de recibo enviado ao anunciante">
                        ✉️ Email: Sent
                      </span>
                    ) : ad.paymentConfirmationEmailStatus === 'failed' ? (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-red-50 text-red-700 border border-red-200" title={ad.paymentConfirmationEmailError || 'Falha ao enviar e-mail'}>
                        ✉️ Email: Failed
                      </span>
                    ) : (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-slate-100 text-slate-600 border border-slate-200" title="E-mail de confirmação não enviado">
                        ✉️ Email: Not sent
                      </span>
                    )}
                  </div>

                  <h3 className="font-bold text-slate-900 text-sm sm:text-base leading-snug line-clamp-2 break-all mb-1.5" title={ad.title}>
                    {ad.title}
                  </h3>

                  {ad.isDuplicate && (
                    <div className="mb-2 bg-amber-50 text-amber-800 border border-amber-100 rounded-lg p-2 text-[10px] font-semibold flex items-start gap-1">
                      <AlertCircle size={12} className="shrink-0 text-amber-600 mt-0.5" />
                      <div>
                        <span>Suspected Duplicate: {ad.duplicateReason}</span>
                      </div>
                    </div>
                  )}

                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-sm sm:text-base font-black text-indigo-600">
                      {(ad as any).priceOnRequest ? 'Price on Request' : ad.category === '💚 Doações & Solidariedade' ? 'Free 💚' : formatPrice(ad.price, ad.country)}
                    </span>
                    <span className="text-xs text-slate-400 font-medium whitespace-nowrap">
                      • Seller: <span className="text-slate-600 font-semibold">{ad.sellerName || 'ValtailAdmin'}</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Card Meta Row (Dates & Clicks) */}
              <div className="px-4 pb-3 sm:px-5 flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] font-medium text-slate-400 border-b border-dashed border-slate-100 bg-white">
                <div className="flex items-center gap-1" title="Creation Date">
                  <Clock size={13} className="text-indigo-400" />
                  <span>Created: {ad.createdAt?.toDate ? format(ad.createdAt.toDate(), 'dd MMM yyyy') : 'Recently'}</span>
                </div>
                <div className="flex items-center gap-1" title="Payment Date">
                  <CreditCard size={13} className="text-emerald-500" />
                  <span>{getAdPaymentClassification(ad).type === 'courtesy' ? <strong className="text-violet-700">Courtesy • £0</strong> : <>Payment Date: {isPaidAd(ad) && (formatUKDate(ad.paidAt) || formatUKDate((ad as any).paymentCompletedAt)) ? <strong className="text-emerald-700">{formatUKDate(ad.paidAt) || formatUKDate((ad as any).paymentCompletedAt)}</strong> : <span className="text-slate-400 italic">Payment data unavailable</span>}</>}</span>
                </div>
                {(ad.planExpiresAt || ad.featuredUntil || ad.expirationDate) && (
                  <div className="flex items-center gap-1" title="Expiration Date">
                    <AlertCircle size={13} className="text-amber-400" />
                    <span>EXP: {formatUKDate(ad.planExpiresAt || ad.featuredUntil || ad.expirationDate) || 'N/A'}</span>
                  </div>
                )}
                <div className="flex items-center gap-1">
                  <Eye size={13} className="text-slate-400" />
                  <span>{ad.views || 0} views</span>
                </div>
                <div className="flex items-center gap-1">
                  <MessageSquare size={13} className="text-slate-400" />
                  <span>{ad.whatsappClicks || 0} clicks</span>
                </div>
              </div>

              {/* Card Actions Footer */}
              <div className="bg-slate-50/50 p-3 sm:px-5 sm:py-3.5 flex flex-wrap gap-2 items-center justify-between">
                {/* Secondary Navigation Tools */}
                <div className="flex flex-wrap gap-1.5 items-center">
                  <button
                    onClick={() => setSelectedAd(ad)}
                    className="h-9 px-3 flex items-center gap-1.5 text-indigo-600 bg-white hover:bg-indigo-50 border border-indigo-100 rounded-xl transition-all font-bold text-[11px]"
                    title="View Full Listing"
                  >
                    <Eye size={14} />
                    <span>View</span>
                  </button>

                  <button
                    onClick={() => navigate(`/edit-ad/${ad.id}`)}
                    className="h-9 px-3 flex items-center gap-1.5 text-slate-600 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-all font-bold text-[11px]"
                    title="Edit Listing"
                  >
                    <Edit size={14} />
                    <span>Edit</span>
                  </button>

                  {/* Standby / Ocultar Toggle Switch */}
                  <button
                    type="button"
                    onClick={() => handleToggleHideAd(ad.id, ad.isHidden)}
                    className={`h-9 px-3 flex items-center gap-2 rounded-xl border font-bold text-[11px] transition-all cursor-pointer ${
                      ad.isHidden
                        ? 'bg-amber-100 text-amber-900 border-amber-300 hover:bg-amber-200 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                    title={ad.isHidden ? 'Anúncio em Standby (Oculto). Clique para Tornar Visível' : 'Anúncio Visível. Clique para Ocultar (Colocar em Standby)'}
                  >
                    <div className={`w-6 h-3.5 flex items-center rounded-full p-0.5 transition-colors ${
                      ad.isHidden ? 'bg-amber-600' : 'bg-slate-300'
                    }`}>
                      <div className={`w-2.5 h-2.5 bg-white rounded-full shadow-md transform transition-transform ${
                        ad.isHidden ? 'translate-x-2.5' : 'translate-x-0'
                      }`} />
                    </div>
                    <span>{ad.isHidden ? 'Standby' : 'Ocultar'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleTogglePriceOnRequest(ad.id, (ad as any).priceOnRequest)}
                    className={`h-9 px-3 flex items-center gap-1.5 rounded-xl border font-bold text-[11px] transition-all ${
                      (ad as any).priceOnRequest
                        ? 'bg-violet-100 text-violet-800 border-violet-300 hover:bg-violet-200'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                    title={(ad as any).priceOnRequest ? 'Disable Price on Request' : 'Show Price on Request instead of a numeric price'}
                  >
                    <Tag size={14} />
                    <span>{(ad as any).priceOnRequest ? 'Price on Request ✓' : 'Price on Request'}</span>
                  </button>

                  {ad.isClaimableBusiness ? (
                    ad.claimStatus === 'claimed' ? (
                      <span className="h-9 px-3 flex items-center gap-1.5 text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl font-bold text-[11px]" title="Verified Owner">
                        <ShieldCheck size={14} className="text-emerald-600" />
                        <span>Verified Owner</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => handleRemoveClaimable(ad.id)}
                        disabled={claimActionLoading}
                        className="h-9 px-3 flex items-center gap-1.5 text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-xl transition-all font-bold text-[11px] disabled:opacity-50"
                        title="Remove Claim Status"
                      >
                        <ShieldAlert size={14} />
                        <span>Remove Claim</span>
                      </button>
                    )
                  ) : (
                    <button
                      onClick={() => handleMakeClaimable(ad.id)}
                      disabled={claimActionLoading}
                      className="h-9 px-3 flex items-center gap-1.5 text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-100 rounded-xl transition-all font-bold text-[11px] disabled:opacity-50"
                      title="Make Claimable Business"
                    >
                      <ShieldCheck size={14} />
                      <span>Make Claimable</span>
                    </button>
                  )}
                </div>

                {!isPaidAd(ad) && getAdPaymentClassification(ad).type !== 'courtesy' && ad.status === 'pending' && (
                  <button
                    onClick={() => openAssistedPayment(ad)}
                    className="h-9 px-3.5 flex items-center gap-1.5 text-cyan-700 bg-cyan-50 hover:bg-cyan-100 border border-cyan-200 rounded-xl transition-all font-bold text-[11px]"
                    title="Generate assisted Stripe payment link and QR code"
                  >
                    <CreditCard size={14} />
                    <span>Payment QR</span>
                  </button>
                )}

                {/* Moderation / State Controls */}
                <div className="flex gap-1.5 items-center ml-auto">
                  {(ad.status === 'expired' || ad.adStatus === 'expired') && (
                    <button
                      onClick={() => {
                        if (window.confirm(`Reactivate this listing for ${getPlanDurationDays(settings, ad.plan || ad.planType, ad.category, (ad as any).partnerVoucherDurationDays)} days?`)) {
                          handleRenewAd(ad.id);
                        }
                      }}
                      disabled={renewingId === ad.id}
                      className={`h-9 px-3.5 flex items-center gap-1.5 rounded-xl transition-all font-bold text-[11px] ${
                        renewingId === ad.id 
                          ? 'bg-slate-100 text-slate-400' 
                          : 'bg-emerald-500 text-white hover:bg-emerald-600 shadow-sm shadow-emerald-100'
                      }`}
                    >
                      {renewingId === ad.id ? (
                        <div className="w-3.5 h-3.5 border-2 border-slate-300 border-t-white rounded-full animate-spin" />
                      ) : (
                        <RefreshCcw size={13} />
                      )}
                      <span>Reactivate</span>
                    </button>
                  )}

                  {ad.status === 'approved' && !ad.adStatus?.includes('expired') && (
                    <div className="flex gap-1.5 items-center">
                      <button
                        onClick={() => {
                          if (window.confirm(`Renew this listing for ${getPlanDurationDays(settings, ad.plan || ad.planType, ad.category, (ad as any).partnerVoucherDurationDays)} days?`)) {
                            handleRenewAd(ad.id);
                          }
                        }}
                        disabled={renewingId === ad.id}
                        className={`h-9 px-3.5 flex items-center gap-1.5 bg-white hover:bg-emerald-50 text-emerald-600 border border-emerald-100 rounded-xl transition-all font-bold text-[11px] ${
                          renewingId === ad.id ? 'opacity-50' : ''
                        }`}
                        title={`Renew listing for ${getPlanDurationDays(settings, ad.plan || ad.planType, ad.category, (ad as any).partnerVoucherDurationDays)} days`}
                      >
                        {renewingId === ad.id ? (
                          <div className="w-3.5 h-3.5 border-2 border-slate-300 border-t-emerald-600 rounded-full animate-spin" />
                        ) : (
                          <RefreshCcw size={13} />
                        )}
                        <span>Renew</span>
                      </button>

                      <button
                        onClick={() => handleAdAction(ad.id, 'archived')}
                        className="h-9 px-3 flex items-center gap-1.5 text-slate-500 bg-white hover:bg-slate-100 border border-slate-200 rounded-xl transition-all font-bold text-[11px]"
                      >
                        <Archive size={14} />
                        <span>Archive</span>
                      </button>
                    </div>
                  )}

                  {ad.status === 'pending' && (
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => handleAdAction(ad.id, 'approved')}
                        className="h-9 px-3.5 bg-emerald-500 text-white hover:bg-emerald-600 rounded-xl transition-all font-bold flex items-center gap-1.5 text-[11px] shadow-sm shadow-emerald-100"
                      >
                        <CheckCircle size={14} />
                        <span>Approve</span>
                      </button>
                      <button
                        onClick={() => handleAdAction(ad.id, 'rejected')}
                        className="h-9 px-3.5 bg-red-50 text-red-600 hover:bg-red-600 hover:text-white rounded-xl transition-all font-bold flex items-center gap-1.5 text-[11px]"
                      >
                        <XCircle size={14} />
                        <span>Reject</span>
                      </button>
                    </div>
                  )}

                  <button
                    onClick={() => handleDeleteAd(ad.id)}
                    className="h-9 w-9 flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 border border-slate-200 hover:border-red-100 rounded-xl transition-all shrink-0 animate-none"
                    title="Permanently delete"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      ) : (
        /* --- VIEW MODE: TABLE --- */
        <div className="space-y-4">
          {/* Desktop/Tablet compact table: all information fits without horizontal scrolling */}
          <div className="hidden md:block bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <table className="w-full table-fixed text-left border-collapse">
              <colgroup>
                <col style={{ width: '3%' }} />
                <col style={{ width: isColVisible('acoes') ? '22%' : '27%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '11%' }} />
                {isColVisible('pagamento') && <col style={{ width: '10%' }} />}
                <col style={{ width: '10%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '7%' }} />
                {isColVisible('acoes') && <col style={{ width: '15%' }} />}
              </colgroup>
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-400 text-[9px] font-black uppercase tracking-wide">
                  <th className="py-2.5 px-2 text-center">
                    <input
                      type="checkbox"
                      checked={pagedAds.length > 0 && pagedAds.every(ad => selectedAdIds.includes(ad.id))}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedAdIds(Array.from(new Set([...selectedAdIds, ...pagedAds.map(ad => ad.id)])));
                        } else {
                          setSelectedAdIds(selectedAdIds.filter(id => !pagedAds.map(a => a.id).includes(id)));
                        }
                      }}
                      className="rounded border-slate-300 text-indigo-650 focus:ring-indigo-500/20 w-4 h-4 cursor-pointer"
                    />
                  </th>
                  <th className="py-2.5 px-2">Listing</th>
                  <th className="py-2.5 px-2">Location</th>
                  <th className="py-2.5 px-2">Price</th>
                  <th className="py-2.5 px-2 text-center">Status</th>
                  {isColVisible('pagamento') && <th className="py-2.5 px-2 text-center">Payment</th>}
                  <th className="py-2.5 px-2">Seller</th>
                  <th className="py-2.5 px-2">Dates</th>
                  <th className="py-2.5 px-2 text-center">Activity</th>
                  {isColVisible('acoes') && <th className="py-2.5 px-2 text-center">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedAds.map((ad, idx) => {
                  const adCountryIcon = ['Reino Unido', 'United Kingdom', 'UK', 'GB'].includes(ad.country || '') ? '🇬🇧' : '🌍';
                  return (
                    <tr key={`${ad.id}-${idx}`} className="hover:bg-slate-50/60 transition-colors align-middle text-[11px]">
                      <td className="py-2.5 px-2 text-center">
                        <input
                          type="checkbox"
                          checked={selectedAdIds.includes(ad.id)}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedAdIds(prev => [...prev, ad.id]);
                            else setSelectedAdIds(prev => prev.filter(id => id !== ad.id));
                          }}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500/20 w-4 h-4 cursor-pointer"
                        />
                      </td>

                      {/* Listing: photo + title + category + ID */}
                      <td className="py-2.5 px-2 min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          {isColVisible('foto') && (
                            <div
                              className="w-10 h-10 shrink-0 rounded-lg overflow-hidden bg-slate-100 border border-slate-200 cursor-pointer shadow-inner"
                              onClick={() => setSelectedAd(ad)}
                            >
                              <img src={ad.imageUrl} alt={ad.title} className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                            </div>
                          )}
                          <div className="min-w-0 leading-tight">
                            {isColVisible('titulo') && (
                              <button
                                type="button"
                                onClick={() => setSelectedAd(ad)}
                                className="block w-full text-left font-extrabold text-slate-900 hover:text-indigo-600 leading-snug line-clamp-2"
                                title={ad.title}
                              >
                                {ad.title}
                              </button>
                            )}
                            <div className="mt-1 flex flex-wrap items-center gap-1">
                              <span className="text-[8px] font-black uppercase tracking-wide text-indigo-500 leading-none">{ad.category || 'No category'}</span>
                              {ad.isDuplicate && <span className="text-[8px] font-black text-amber-700">⚠ Duplicate</span>}
                              {ad.partnerCode && (
                                <span className="text-[8px] font-black text-emerald-700" title={`${ad.partnerName || 'Partner'} — ${ad.promotionSource || 'attribution'}`}>
                                  🤝 {ad.partnerName || ad.partnerCode} · {ad.promotionSource === 'partner_promotion' ? 'partner-funded' : ad.promotionSource === 'first_free_listing' ? 'first-free attributed' : 'attributed'}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 text-[7px] text-slate-300 font-mono truncate" title={ad.id}>ID: {ad.id}</div>
                          </div>
                        </div>
                      </td>

                      {/* Location: country + city */}
                      <td className="py-2.5 px-2 text-slate-700 font-semibold leading-tight break-words">
                        {isColVisible('pais') && <div className="text-[10px] font-black text-slate-500">{adCountryIcon} {ad.country || 'N/A'}</div>}
                        {isColVisible('cidade') && <div className="mt-1">{ad.city || 'N/A'}</div>}
                      </td>

                      <td className="py-2.5 px-2 text-indigo-650 font-black leading-tight break-words">
                        {isColVisible('preco') ? (ad.category === '💚 Doações & Solidariedade' ? 'Free 💚' : formatPrice(ad.price, ad.country)) : '—'}
                      </td>

                      {/* Status is deliberately compact */}
                      <td className="py-2.5 px-1 text-center">
                        {isColVisible('status') ? (
                          <div className="flex flex-col gap-0.5 items-center">
                            <span className={`text-[7px] font-black px-1.5 py-0.5 rounded uppercase leading-none ${
                              ad.status === 'approved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' :
                              ad.status === 'pending' ? 'bg-amber-50 text-amber-700 border border-amber-100' :
                              'bg-red-50 text-red-700 border border-red-100'
                            }`}>{isCurrentlyArchived(ad) ? 'archived' : ad.status}</span>
                            {!isCurrentlyArchived(ad) && ad.adStatus && ad.adStatus !== ad.status && !(ad.status === 'pending' && ad.adStatus === 'active') && (
                              <span className="text-[7px] font-black px-1.5 py-0.5 rounded uppercase bg-indigo-50 text-indigo-600 border border-indigo-100">{ad.adStatus}</span>
                            )}
                            {ad.isHidden && <span className="text-[7px] font-black px-1.5 py-0.5 rounded uppercase bg-amber-100 text-amber-800">Standby</span>}
                            {(ad as any).externalPromotionConsent === true ? (
                              <span className="text-[7px] font-black px-1.5 py-0.5 rounded uppercase bg-emerald-50 text-emerald-700 border border-emerald-100" title="External promotion authorised">✓ Promo allowed</span>
                            ) : (
                              <span className="text-[7px] font-bold px-1.5 py-0.5 rounded uppercase bg-slate-100 text-slate-500" title="No external promotion authorisation recorded">Promo not allowed</span>
                            )}
                            {getAdPaymentClassification(ad).type !== 'courtesy' && <span className={`text-[7px] font-black px-1.5 py-0.5 rounded uppercase ${
                              ad.paymentConfirmationEmailStatus === 'sent' || ad.paymentConfirmationEmailSent
                                ? 'bg-emerald-50 text-emerald-700'
                                : ad.paymentConfirmationEmailStatus === 'failed'
                                  ? 'bg-red-50 text-red-700'
                                  : 'bg-slate-100 text-slate-600'
                            }`}>
                              ✉ {ad.paymentConfirmationEmailStatus === 'sent' || ad.paymentConfirmationEmailSent ? 'Sent' : ad.paymentConfirmationEmailStatus === 'failed' ? 'Failed' : 'Not sent'}
                            </span>}
                          </div>
                        ) : '—'}
                      </td>

                      {isColVisible('pagamento') && (
                        <td className="py-2.5 px-1 text-center leading-tight">
                          {(() => {
                            const pInfo = getAdPaymentClassification(ad);
                            return (
                              <div className="flex flex-col items-center gap-0.5">
                                <span className={`text-[7px] font-black px-1.5 py-0.5 rounded uppercase border ${pInfo.isPaid ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : pInfo.type === 'courtesy' ? 'bg-violet-100 text-violet-800 border-violet-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                                  {pInfo.isPaid ? 'Paid' : pInfo.type === 'courtesy' ? 'Courtesy • £0' : pInfo.type === 'legacy_free' ? 'Legacy / Free' : 'Data N/A'}
                                </span>
                                <span className={`text-[7px] font-black px-1 py-0.5 rounded uppercase border ${getAdPlanLabel(ad).color}`}>{getAdPlanLabel(ad).label}</span>
                                <span className="text-[7px] text-slate-400">{pInfo.type === 'courtesy' ? '£0' : isPaidAd(ad) && formatUKDate(ad.paidAt) ? formatUKDate(ad.paidAt) : 'N/A'}</span>
                              </div>
                            );
                          })()}
                        </td>
                      )}

                      <td className="py-2.5 px-2 leading-tight break-words">
                        {isColVisible('vendedor') ? (
                          <>
                            <div className="font-bold text-slate-800 line-clamp-2">{ad.sellerName || 'ValtailAdmin'}</div>
                            <div className="text-[7px] mt-1 text-slate-400 font-mono truncate" title={ad.sellerId}>ID: {ad.sellerId ? `${ad.sellerId.substring(0, 6)}...` : 'N/A'}</div>
                          </>
                        ) : '—'}
                      </td>

                      {/* Dates: creation and expiration together */}
                      <td className="py-2.5 px-2 leading-tight text-slate-500">
                        {isColVisible('criacao') && (
                          <div><span className="text-[7px] font-black uppercase text-slate-400">Created</span><br />{ad.createdAt?.toDate ? format(ad.createdAt.toDate(), 'dd MMM yy') : 'Recently'}</div>
                        )}
                        {isColVisible('expiracao') && (
                          <div className="mt-1"><span className="text-[7px] font-black uppercase text-slate-400">Expiry</span><br />{formatUKDate(ad.planExpiresAt || ad.featuredUntil || ad.expirationDate) || 'N/A'}</div>
                        )}
                      </td>

                      {/* Activity: views and clicks together */}
                      <td className="py-2.5 px-1 text-center leading-tight">
                        {isColVisible('vistas') && <div><span className="text-[7px] font-black text-slate-400 uppercase">Views</span><div className="font-black text-slate-800">{ad.views || 0}</div></div>}
                        {isColVisible('cliques') && <div className="mt-1"><span className="text-[7px] font-black text-slate-400 uppercase">Clicks</span><div className="font-black text-slate-800">{ad.whatsappClicks || 0}</div></div>}
                      </td>

                      {isColVisible('acoes') && (
                        <td className="py-2.5 px-1 text-center">
                          <div className="flex flex-wrap gap-1 justify-center">
                            <button onClick={() => setSelectedAd(ad)} className="px-1.5 py-1 text-[8px] font-bold text-indigo-600 bg-indigo-50 border border-indigo-100 rounded-md">View</button>
                            <button onClick={() => navigate(`/edit-ad/${ad.id}`)} className="px-1.5 py-1 text-[8px] font-bold text-slate-600 bg-slate-50 border border-slate-200 rounded-md">Edit</button>
                            <button
                              type="button"
                              onClick={() => handleToggleHideAd(ad.id, ad.isHidden)}
                              className={`px-1.5 py-1 text-[8px] font-bold rounded-md border ${ad.isHidden ? 'bg-amber-100 text-amber-800 border-amber-200' : 'bg-slate-50 text-slate-600 border-slate-200'}`}
                            >{ad.isHidden ? 'Show' : 'Hide'}</button>
                            <button
                              type="button"
                              onClick={() => handleTogglePriceOnRequest(ad.id, (ad as any).priceOnRequest)}
                              className={`px-1.5 py-1 text-[8px] font-bold rounded-md border ${
                                (ad as any).priceOnRequest
                                  ? 'bg-violet-100 text-violet-800 border-violet-200'
                                  : 'bg-slate-50 text-slate-600 border-slate-200'
                              }`}
                              title={(ad as any).priceOnRequest ? 'Disable Price on Request' : 'Enable Price on Request'}
                            >
                              {(ad as any).priceOnRequest ? 'On Request ✓' : 'On Request'}
                            </button>
                            {ad.status === 'pending' && (
                              <>
                                <button onClick={() => handleAdAction(ad.id, 'approved')} className="p-1 text-white bg-emerald-500 rounded-md" title="Approve"><CheckCircle size={12} /></button>
                                <button onClick={() => handleAdAction(ad.id, 'rejected')} className="p-1 text-red-650 bg-red-50 rounded-md" title="Reject"><XCircle size={12} /></button>
                              </>
                            )}
                            {(ad.status === 'expired' || ad.adStatus === 'expired') && (
                              <button onClick={() => window.confirm('Reactivate this listing for a further 30 days?') && handleRenewAd(ad.id)} disabled={renewingId === ad.id} className="px-1.5 py-1 text-[8px] font-bold text-emerald-600 bg-emerald-50 border border-emerald-100 rounded-md">Reactivate</button>
                            )}
                            {ad.status === 'approved' && !ad.adStatus?.includes('expired') && (
                              <button onClick={() => window.confirm('Renew this listing for a further 30 days?') && handleRenewAd(ad.id)} disabled={renewingId === ad.id} className="p-1 text-emerald-600 bg-emerald-50 rounded-md" title="Renew (+30 days)"><RefreshCcw size={11} className={renewingId === ad.id ? 'animate-spin' : ''} /></button>
                            )}
                            <button onClick={() => handleDeleteAd(ad.id)} className="p-1 text-slate-400 hover:text-red-600 bg-slate-50 border border-slate-200 rounded-md" title="Permanently delete"><Trash2 size={11} /></button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile representation under TabelaMode */}
          <div className="block md:hidden bg-white p-2.5 rounded-2xl border border-slate-200 shadow-sm divide-y divide-slate-100">
            {pagedAds.map((ad, idx) => {
              const countryIcon = ad.country === 'Reino Unido' ? '🇬🇧' : '🇵🇹';
              return (
                <div key={`${ad.id}-${idx}`} className="py-3 flex gap-3.5 items-center">
                  <input 
                    type="checkbox"
                    checked={selectedAdIds.includes(ad.id)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedAdIds(prev => [...prev, ad.id]);
                      } else {
                        setSelectedAdIds(prev => prev.filter(id => id !== ad.id));
                      }
                    }}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500/20 w-4 h-4 cursor-pointer shrink-0"
                  />
                  <img 
                    src={ad.imageUrl} 
                    alt={ad.title} 
                    className="w-12 h-12 object-cover rounded-lg bg-slate-50 border border-slate-200 shrink-0 cursor-pointer" 
                    onClick={() => setSelectedAd(ad)}
                  />
                  <div className="flex-1 min-w-0">
                    <h4 
                      className="font-bold text-slate-900 text-xs truncate hover:text-indigo-600 cursor-pointer"
                      onClick={() => setSelectedAd(ad)}
                    >
                      {ad.title}
                    </h4>
                    <p className="text-[10px] text-slate-500 mt-0.5">
                      {countryIcon} {ad.city} • <span className="font-extrabold text-indigo-600">{(ad as any).priceOnRequest ? 'Price on Request' : ad.category === '💚 Doações & Solidariedade' ? 'Free 💚' : formatPrice(ad.price, ad.country)}</span>
                    </p>
                    <div className="flex gap-1 mt-1">
                      <span className={`inline-block text-[8px] font-black px-1.5 py-0.2 rounded uppercase ${
                        ad.status === 'approved' ? 'bg-emerald-50 text-emerald-600' : 
                        ad.status === 'pending' ? 'bg-amber-50 text-amber-600 animate-pulse' : 
                        'bg-red-50 text-red-650'
                      }`}>
                        {isCurrentlyArchived(ad) ? 'archived' : ad.status}
                      </span>
                    </div>
                  </div>
                  <div className="flex gap-1 items-center shrink-0">
                    <button
                      onClick={() => setSelectedAd(ad)}
                      className="p-1 px-1.5 bg-indigo-50 text-indigo-600 border border-indigo-100 transition-colors text-[9px] font-extrabold rounded-md"
                    >
                      View
                    </button>
                    <button
                      onClick={() => navigate(`/edit-ad/${ad.id}`)}
                      className="p-1 px-1.5 bg-slate-50 text-slate-600 border border-slate-200 transition-colors text-[9px] font-bold rounded-md"
                    >
                      Edit
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Pagination & Load More Controls Row */}
      {filteredAds.length > 0 && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-100 bg-none">
          {/* Page Info */}
          <p className="text-xs text-slate-500 font-bold">
            Showing <span className="text-slate-800">{(currentPage - 1) * pageSize + 1}</span> to{' '}
            <span className="text-slate-800">
              {Math.min(currentPage * pageSize, filteredAds.length)}
            </span>{' '}
            of <span className="text-slate-800">{filteredAds.length}</span> filtered results ({ads.length} loaded)
          </p>

          {/* Pagination Controls */}
          <div className="flex gap-2">
            <button
              onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
              disabled={currentPage === 1}
              className="px-3.5 py-1.5 bg-white border border-slate-200 text-xs font-bold rounded-xl text-slate-600 disabled:opacity-40 disabled:pointer-events-none hover:bg-slate-50 transition-all cursor-pointer"
            >
              Previous
            </button>
            <span className="px-3.5 py-1.5 bg-slate-50 text-xs font-bold rounded-xl text-slate-700 border border-slate-150">
              Page {currentPage} of {totalPages}
            </span>
            <button
              onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
              disabled={currentPage === totalPages}
              className="px-3.5 py-1.5 bg-white border border-slate-200 text-xs font-bold rounded-xl text-slate-600 disabled:opacity-40 disabled:pointer-events-none hover:bg-slate-50 transition-all cursor-pointer"
            >
              Next
            </button>
          </div>

          {/* Database Load More Button */}
          <button
            onClick={handleLoadMore}
            disabled={loading}
            className="flex items-center gap-2 bg-slate-100 hover:bg-indigo-50 border border-slate-200 hover:text-indigo-700 text-slate-700 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
          >
            {loading ? (
              <div className="w-4 h-4 border-2 border-indigo-700 border-t-transparent rounded-full animate-spin" />
            ) : (
              <RefreshCcw size={14} className="text-indigo-650" />
            )}
            <span>Load More from Database</span>
          </button>
        </div>
      )}

      {/* Detail Modal */}
      <AnimatePresence>
        {selectedAd && (
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center z-[9999] p-4 overflow-hidden">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white rounded-3xl shadow-2xl border border-slate-100 max-w-2xl w-full max-h-[90vh] overflow-y-auto flex flex-col"
            >
              {/* Header */}
              <div className="p-6 border-b border-slate-100 flex items-center justify-between sticky top-0 bg-white z-10">
                <div>
                  <h2 className="text-xl font-black text-slate-900 truncate max-w-[280px] sm:max-w-[450px]" title={selectedAd.title}>
                    {selectedAd.title}
                  </h2>
                  <p className="text-xs text-slate-500 font-medium mt-1">
                    Listing ID: <span className="font-mono">{selectedAd.id}</span>
                  </p>
                </div>
                <button
                  onClick={() => setSelectedAd(null)}
                  className="h-10 w-10 flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-50 rounded-xl transition-all"
                  aria-label="Close"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Content */}
              <div className="p-6 space-y-6">
                {/* Image Gallery */}
                <div className="space-y-3">
                  <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-slate-50 border border-slate-100 flex items-center justify-center">
                    <OptimizedImage
                      src={selectedAd.imageUrl}
                      alt={selectedAd.title}
                      className="max-h-[300px] w-full object-contain"
                    />
                  </div>
                  {selectedAd.images && selectedAd.images.length > 1 && (
                    <div className="grid grid-cols-4 gap-2">
                      {selectedAd.images.map((img, i) => (
                        <div key={i} className="aspect-video bg-slate-50 rounded-xl overflow-hidden border border-slate-100 flex items-center justify-center">
                          <img
                            src={img}
                            alt={`Image ${i + 1}`}
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Image Framing Adjustment */}
                <div className="p-4 bg-slate-50 border border-slate-200/60 rounded-2xl space-y-4">
                  <h4 className="text-xs font-black text-slate-800 uppercase tracking-wide flex items-center gap-1.5 pb-2 border-b border-slate-200">
                    <ImageIcon size={14} className="text-indigo-500" />
                    Image Framing (Admin Adjustment)
                  </h4>
                  
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                    {/* Live Preview Box */}
                    <div className="flex flex-col items-center">
                      <p className="text-[10px] font-bold text-slate-400 uppercase mb-2">Live Preview (Card/Cover)</p>
                      <div className="w-28 h-28 bg-slate-200 rounded-xl overflow-hidden border border-slate-300 relative shadow-inner">
                        <img 
                          src={selectedAd.imageUrl} 
                          alt="Framing preview" 
                          className="w-full h-full object-cover transition-all duration-75"
                          style={{
                            objectPosition: `${adminImagePositionX}% ${adminImagePositionY}%`,
                            transform: `scale(${adminImageZoom}) translate(${
                              adminImageZoom > 1
                                ? (adminImagePositionX - 50) * (adminImageZoom - 1) / adminImageZoom
                                : 0
                            }%, ${
                              adminImageZoom > 1
                                ? (adminImagePositionY - 50) * (adminImageZoom - 1) / adminImageZoom
                                : 0
                            }%)`
                          }}
                          referrerPolicy="no-referrer"
                        />
                      </div>
                    </div>

                    {/* Sliders and Action Buttons */}
                    <div className="space-y-3">
                      <div>
                        <div className="flex justify-between text-[11px] font-bold text-slate-600 mb-0.5">
                          <span>Horizontal</span>
                          <span className="font-mono text-indigo-600">{adminImagePositionX}%</span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={adminImagePositionX}
                          onChange={(e) => setAdminImagePositionX(Number(e.target.value))}
                          className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-ew-resize accent-indigo-600 focus:outline-none"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] font-bold text-slate-600 mb-0.5">
                          <span>Vertical</span>
                          <span className="font-mono text-indigo-600">{adminImagePositionY}%</span>
                        </div>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={adminImagePositionY}
                          onChange={(e) => setAdminImagePositionY(Number(e.target.value))}
                          className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-ns-resize accent-indigo-600 focus:outline-none"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-[11px] font-bold text-slate-600 mb-0.5">
                          <span>Zoom</span>
                          <span className="font-mono text-indigo-600">{adminImageZoom.toFixed(2)}x</span>
                        </div>
                        <input
                          type="range"
                          min="1"
                          max="1.8"
                          step="0.05"
                          value={adminImageZoom}
                          onChange={(e) => setAdminImageZoom(Number(e.target.value))}
                          className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-zoom-in accent-indigo-600 focus:outline-none"
                        />
                      </div>

                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setAdminImagePositionX(50);
                            setAdminImagePositionY(50);
                          }}
                          className="flex-1 py-1.5 px-2 bg-indigo-50 border border-indigo-100/70 hover:bg-indigo-100/60 text-[10px] font-bold text-indigo-600 rounded-lg transition-colors cursor-pointer text-center"
                        >
                          Centre
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAdminImagePositionX(50);
                            setAdminImagePositionY(50);
                            setAdminImageZoom(1);
                          }}
                          className="flex-1 py-1.5 px-2 bg-slate-100 border border-slate-200 hover:bg-slate-200/60 text-[10px] font-bold text-slate-600 rounded-lg transition-colors cursor-pointer text-center"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end pt-1 bg-none">
                    <button
                      type="button"
                      disabled={savingPosition || savedPositionSuccess}
                      onClick={handleSaveEnquadramento}
                      className={`w-full font-black text-xs py-2 px-3 rounded-xl transition-all shadow-sm cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1 ${
                        savedPositionSuccess 
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-100' 
                          : 'bg-slate-900 hover:bg-indigo-600 text-white'
                      }`}
                    >
                      {savingPosition ? 'Saving...' : savedPositionSuccess ? '✓ Saved Successfully!' : 'Save Framing'}
                    </button>
                  </div>
                </div>

                {/* Badges Info */}
                <div className="flex flex-wrap gap-2">
                  <span className={`inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap ${
                    selectedAd.status === 'approved' ? 'bg-emerald-50 text-emerald-600' : 
                    selectedAd.status === 'pending' ? 'bg-amber-50 text-amber-600' : 
                    'bg-red-50 text-red-600'
                  }`}>
                    Status: {isCurrentlyArchived(selectedAd) ? 'archived' : selectedAd.status}
                  </span>
                  {!isCurrentlyArchived(selectedAd) && selectedAd.adStatus && selectedAd.adStatus !== selectedAd.status && !(selectedAd.status === 'pending' && selectedAd.adStatus === 'active') && (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-indigo-50 text-indigo-600 font-sans">
                      Cycle: {selectedAd.adStatus}
                    </span>
                  )}
                  {selectedAd.isHidden && (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-amber-500 text-white font-sans shadow-xs">
                      🙈 Standby (Oculto)
                    </span>
                  )}
                  {selectedAd.plan && (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-purple-50 text-purple-600 font-sans">
                      Plan: {selectedAd.plan}
                    </span>
                  )}
                  {/* Payment Email Status Badge */}
                  {getAdPaymentClassification(selectedAd).type === 'courtesy' ? null : selectedAd.paymentConfirmationEmailStatus === 'sent' || selectedAd.paymentConfirmationEmailSent ? (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-emerald-50 text-emerald-700 border border-emerald-200" title="E-mail de recibo enviado ao anunciante">
                      ✉️ Email: Sent
                    </span>
                  ) : selectedAd.paymentConfirmationEmailStatus === 'failed' ? (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-red-50 text-red-700 border border-red-200" title={selectedAd.paymentConfirmationEmailError || 'Falha ao enviar e-mail'}>
                      ✉️ Email: Failed
                    </span>
                  ) : (
                    <span className="inline-block text-xs font-black px-3 py-1.5 rounded-lg uppercase whitespace-nowrap bg-slate-100 text-slate-600 border border-slate-200">
                      ✉️ Email: Not sent
                    </span>
                  )}
                </div>

                {/* Primary Details Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100/50">
                    <p className="text-[10px] font-black uppercase text-indigo-600 tracking-wider">Price</p>
                    <p className="text-2xl font-black text-slate-950 mt-1">
                      {(selectedAd as any).priceOnRequest ? 'Price on Request' : selectedAd.category === '💚 Doações & Solidariedade' ? 'Free 💚' : formatPrice(selectedAd.price, selectedAd.country)}
                    </p>
                    <button
                      type="button"
                      onClick={() => handleTogglePriceOnRequest(selectedAd.id, (selectedAd as any).priceOnRequest)}
                      className={`mt-3 inline-flex items-center gap-2 px-3 py-2 rounded-xl border text-[11px] font-black transition-all ${
                        (selectedAd as any).priceOnRequest
                          ? 'bg-violet-100 text-violet-800 border-violet-300 hover:bg-violet-200'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Tag size={14} />
                      {(selectedAd as any).priceOnRequest ? 'Price on Request enabled' : 'Enable Price on Request'}
                    </button>
                  </div>

                  <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100">
                    <p className="text-[10px] font-black uppercase text-slate-500 tracking-wider">Location & Category</p>
                    <div className="space-y-1.5 mt-2">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                        <MapPin size={14} className="text-red-500 shrink-0" />
                        <span>{selectedAd.country === 'Reino Unido' ? '🇬🇧' : '🇵🇹'} {selectedAd.city}, {selectedAd.country || 'Portugal'}</span>
                      </div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                        <Tag size={14} className="text-indigo-500 shrink-0" />
                        <span>{selectedAd.category}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Payment Information Card */}
                <div className="bg-emerald-50/40 p-4 rounded-2xl border border-emerald-100/80 space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-black text-emerald-800 uppercase tracking-wider flex items-center gap-1.5">
                      <CreditCard size={15} className="text-emerald-600" />
                      <span>Payment & Plan Information</span>
                    </h4>
                    {(() => {
                      if (getAdPaymentClassification(selectedAd).type === 'courtesy') {
                        return (
                          <span className="px-2 py-0.5 bg-violet-100 text-violet-800 text-[10px] font-black uppercase rounded-md border border-violet-200">
                            Courtesy Credit
                          </span>
                        );
                      }
                      const pInfo = getAdPaymentClassification(selectedAd);
                      if (pInfo.isPaid) {
                        return (
                          <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase rounded-md border border-emerald-200">
                            💳 Paid
                          </span>
                        );
                      }
                      if (pInfo.type === 'legacy_free') {
                        return (
                          <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase rounded-md border border-slate-200">
                            Legacy / Free Listing
                          </span>
                        );
                      }
                      return (
                        <span className="px-2 py-0.5 bg-slate-100 text-slate-500 text-[10px] font-semibold uppercase rounded-md border border-slate-200">
                          Payment data unavailable
                        </span>
                      );
                    })()}
                    {(selectedAd as any).paymentFlow === 'admin_assisted' && (selectedAd as any).awaitingAdminActivation === true && isPaidAd(selectedAd) && (
                      <span className="px-2 py-0.5 bg-cyan-50 text-cyan-700 text-[10px] font-black uppercase rounded-md border border-cyan-200">
                        Awaiting Admin Activation
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
                    <div>
                      <span className="text-slate-500 font-medium">Acquired Plan:</span>{' '}
                      <span className="font-bold text-slate-900">{getAdPlanLabel(selectedAd).label}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 font-medium">Payment Date (UK):</span>{' '}
                      <span className="font-bold text-slate-900">
                        {getAdPaymentClassification(selectedAd).type === 'courtesy' ? (
                          formatUKDateTime((selectedAd as any).courtesyUsedAt) || formatUKDate((selectedAd as any).courtesyUsedAt) || 'Credit reserved'
                        ) : isPaidAd(selectedAd) && (formatUKDateTime(selectedAd.paidAt) || formatUKDate(selectedAd.paidAt)) ? (
                          formatUKDateTime(selectedAd.paidAt) || formatUKDate(selectedAd.paidAt)
                        ) : (
                          <span className="text-slate-400 italic font-normal">Payment data unavailable</span>
                        )}
                      </span>
                    </div>
                    {selectedAd.stripeCheckoutSessionId && (
                      <div className="sm:col-span-2">
                        <span className="text-slate-500 font-medium">Stripe Session ID:</span>{' '}
                        <span className="font-mono text-[11px] text-slate-800 bg-emerald-100/50 px-1.5 py-0.5 rounded select-all break-all">
                          {selectedAd.stripeCheckoutSessionId}
                        </span>
                      </div>
                    )}
                    {isCurrentlyArchived(selectedAd) && (
                      <span className="inline-block text-[9px] font-black px-1.5 py-0.5 rounded uppercase whitespace-nowrap tracking-wider bg-slate-800 text-white" title={`Archived ${formatSellerDate(selectedAd.archivedAt)}`}>
                        Archived{(() => {
                          const archivedDate = selectedAd.archivedAt?.toDate ? selectedAd.archivedAt.toDate() : selectedAd.archivedAt ? new Date(selectedAd.archivedAt) : null;
                          if (!archivedDate || Number.isNaN(archivedDate.getTime())) return '';
                          const months = Math.floor((Date.now() - archivedDate.getTime()) / (30.4375 * 24 * 60 * 60 * 1000));
                          return months >= 3 ? ` • ${months} months` : '';
                        })()}
                      </span>
                    )}
                    {getAdPaymentClassification(selectedAd).type === 'courtesy' && (
                      <div className="sm:col-span-2 rounded-lg bg-violet-50 p-3 text-violet-950">
                        <strong>Courtesy Listing Credit:</strong> {(selectedAd as any).courtesyReason || 'Other'}
                        <span className="mt-1 block break-all text-[11px]">Credit ID: {(selectedAd as any).courtesyCreditId || '—'}</span>
                      </div>
                    )}
                    {selectedAd.brokerId && (
                      <div className="sm:col-span-2 rounded-lg bg-sky-50 p-3 text-sky-950">
                        <strong>Broker discount:</strong> {selectedAd.brokerDiscountPercent}% (tier {selectedAd.brokerTier}%) · Normal plan £{Number(selectedAd.brokerNormalPrice || 0).toFixed(2)} · Discount £{Number(selectedAd.brokerDiscountAmount || 0).toFixed(2)} · Charged plan £{Number(selectedAd.brokerFinalPlanPrice || 0).toFixed(2)}
                        <span className="mt-1 block break-all text-[11px]">Broker account: {selectedAd.brokerId}</span>
                      </div>
                    )}
                  </div>
                </div>

                {selectedAd.isDuplicate && (
                  <div className="bg-amber-50 text-amber-900 border-2 border-amber-200 rounded-2xl p-4 text-xs font-semibold space-y-2">
                    <div className="flex items-center justify-between font-bold text-amber-800">
                      <div className="flex items-center gap-1.5">
                        <AlertCircle size={16} className="text-amber-600 shrink-0" />
                        <span>
                          {selectedAd.duplicateLevel === 'confirmed' ? 'EXACT DUPLICATE LISTING ALERT' : 'POSSIBLE DUPLICATE ALERT'}
                        </span>
                      </div>
                      {selectedAd.duplicateScore !== undefined && (
                        <span className="px-2 py-0.5 bg-amber-200 text-amber-900 rounded-full text-[10px] font-black">
                          {selectedAd.duplicateScore}% Confidence
                        </span>
                      )}
                    </div>
                    <p className="text-slate-700 leading-relaxed font-medium">
                      The system identified similarity with an existing listing from the seller.
                    </p>
                    <p className="text-slate-900 font-black bg-amber-100/50 p-2.5 rounded-xl select-text">
                      Reason: {selectedAd.duplicateReason}
                    </p>
                    {selectedAd.duplicateMatchedFields && selectedAd.duplicateMatchedFields.length > 0 && (
                      <div className="flex flex-wrap gap-1 items-center pt-1">
                        <span className="text-[10px] text-slate-500 font-bold uppercase mr-1">Matched Fields:</span>
                        {selectedAd.duplicateMatchedFields.map(f => (
                          <span key={f} className="px-2 py-0.5 bg-amber-200/60 text-amber-900 text-[10px] font-extrabold rounded-md uppercase">
                            {f.replace(/_/g, ' ')}
                          </span>
                        ))}
                      </div>
                    )}
                    {selectedAd.duplicateUserChoice && (
                      <div className="text-[11px] font-bold text-indigo-700 bg-indigo-50 p-2 rounded-lg border border-indigo-100">
                        User Decision: {selectedAd.duplicateUserChoice === 'continued_different_boat' ? 'User confirmed this is a different boat and proceeded' : selectedAd.duplicateUserChoice}
                      </div>
                    )}
                  </div>
                )}

                {/* Description */}
                <div className="space-y-2">
                  <h4 className="text-xs font-black text-slate-500 uppercase tracking-wider">Full Description</h4>
                  <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 text-sm text-slate-700 font-medium whitespace-pre-wrap break-words overflow-hidden leading-relaxed">
                    {selectedAd.description || 'No description provided.'}
                  </div>
                </div>

                {/* Seller / Account Info */}
                <div className="p-4 rounded-2xl border border-indigo-100 bg-indigo-50/40 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h4 className="text-xs font-black text-indigo-700 uppercase tracking-wider flex items-center gap-1.5">
                        <UserRound size={15} />
                        Seller / Account Information
                      </h4>
                      <p className="text-[11px] text-slate-500 font-medium mt-1">Private support information visible in the Admin panel only.</p>
                    </div>
                    {selectedAd.sellerId && (
                      <button
                        type="button"
                        onClick={() => {
                          const sellerId = selectedAd.sellerId.trim();
                          setSelectedAd(null);
                          navigate(`/admin/users?seller=${encodeURIComponent(sellerId)}`);
                        }}
                        className="h-9 px-3 bg-indigo-600 hover:bg-indigo-700 text-white font-black text-[11px] rounded-xl transition-all flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <ExternalLink size={14} />
                        Open User Profile
                      </button>
                    )}
                  </div>

                  {sellerProfileLoading ? (
                    <div className="flex items-center gap-2 text-xs font-bold text-indigo-700 py-2">
                      <div className="w-4 h-4 border-2 border-indigo-300 border-t-indigo-700 rounded-full animate-spin" />
                      Loading account details...
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Name</span>
                          <p className="text-slate-900 font-bold mt-1">{sellerProfile?.name || selectedAd.sellerName || 'Not available'}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400 flex items-center gap-1"><Mail size={11} /> Email</span>
                          <p className="text-slate-900 font-bold mt-1 break-all select-all">{sellerProfile?.email || selectedAd.contactEmail || 'Not available'}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400 flex items-center gap-1"><Phone size={11} /> Phone / WhatsApp</span>
                          <p className="text-slate-900 font-bold mt-1 select-all">{sellerProfile?.phone || selectedAd.sellerPhone || 'Not available'}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Location</span>
                          <p className="text-slate-900 font-bold mt-1">
                            {[sellerProfile?.city, sellerProfile?.country].filter(Boolean).join(', ') || selectedAd.city || 'Not available'}
                          </p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Account role</span>
                          <p className="text-slate-900 font-bold mt-1 capitalize">{sellerProfile?.role || 'user'}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Listings by this user</span>
                          <p className="text-slate-900 font-bold mt-1">{sellerAdsCount ?? 'Not available'}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Account created / terms accepted</span>
                          <p className="text-slate-900 font-bold mt-1">{formatSellerDate(sellerProfile?.acceptedTermsAt)}</p>
                        </div>
                        <div className="bg-white rounded-xl border border-indigo-100 p-3">
                          <span className="text-[10px] font-black uppercase text-slate-400">Last login</span>
                          <p className="text-slate-900 font-bold mt-1">{formatSellerDate(sellerProfile?.lastLoginAt)}</p>
                        </div>
                      </div>

                      <div className="bg-white rounded-xl border border-indigo-100 p-3">
                        <span className="text-[10px] font-black uppercase text-slate-400">User UID</span>
                        <p className="text-slate-950 font-mono text-[11px] mt-1 select-all break-all">{selectedAd.sellerId || 'Not available'}</p>
                      </div>

                      {sellerProfileError && (
                        <div className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
                          {sellerProfileError} The listing-level seller information above remains available.
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div className="border-t border-slate-100 bg-sky-50/60 p-6">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-black text-slate-900">Listing plan and benefit</h4>
                    <p className="mt-1 text-xs text-slate-600">Granting a courtesy updates the listing directly and never starts Stripe Checkout.</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRemovePlanBenefit}
                    disabled={courtesySaving}
                    className="rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                  >
                    Remove benefit
                  </button>
                </div>

                <div className="mb-4 grid grid-cols-2 gap-3 text-xs lg:grid-cols-5">
                  <div className="rounded-xl border border-sky-100 bg-white p-3"><span className="block text-[10px] font-black uppercase text-slate-400">Current plan</span><strong className="mt-1 block capitalize text-slate-900">{selectedAd.planType || selectedAd.plan || 'standard'}</strong></div>
                  <div className="rounded-xl border border-sky-100 bg-white p-3"><span className="block text-[10px] font-black uppercase text-slate-400">Started</span><strong className="mt-1 block text-slate-900">{formatSellerDate(selectedAd.planStartedAt || (selectedAd as any).featuredActivatedAt)}</strong></div>
                  <div className="rounded-xl border border-sky-100 bg-white p-3"><span className="block text-[10px] font-black uppercase text-slate-400">Expires</span><strong className="mt-1 block text-slate-900">{formatSellerDate(selectedAd.planExpiresAt || selectedAd.featuredUntil || selectedAd.expirationDate)}</strong></div>
                  <div className="rounded-xl border border-sky-100 bg-white p-3"><span className="block text-[10px] font-black uppercase text-slate-400">Courtesy</span><strong className="mt-1 block text-slate-900">{selectedAd.isCourtesy ? 'Yes' : 'No'}</strong></div>
                  <div className="col-span-2 rounded-xl border border-sky-100 bg-white p-3 lg:col-span-1"><span className="block text-[10px] font-black uppercase text-slate-400">Reason</span><strong className="mt-1 block break-words text-slate-900">{selectedAd.courtesyReason || '—'}</strong></div>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <select value={courtesyPlan} onChange={(e) => setCourtesyPlan(e.target.value as 'standard' | 'featured' | 'premium')} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-800">
                    <option value="standard">Standard Listing</option>
                    <option value="featured">Featured Listing</option>
                    <option value="premium">Premium Featured</option>
                  </select>
                  <select value={courtesyDuration} onChange={(e) => setCourtesyDuration(e.target.value as '7' | '30' | '60' | 'custom')} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-800">
                    <option value="7">7 days</option>
                    <option value="30">30 days</option>
                    <option value="60">60 days</option>
                    <option value="custom">Custom date</option>
                  </select>
                  {courtesyDuration === 'custom' ? (
                    <input type="date" value={courtesyCustomDate} onChange={(e) => setCourtesyCustomDate(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-800" />
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-500">Expires {format(addDays(new Date(), Number(courtesyDuration)), 'dd MMM yyyy')}</div>
                  )}
                  <input type="text" value={courtesyReason} onChange={(e) => setCourtesyReason(e.target.value)} placeholder="Courtesy reason" className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-800" />
                </div>
                <button type="button" onClick={handleGrantCourtesy} disabled={courtesySaving} className="mt-3 w-full rounded-xl bg-sky-600 px-4 py-3 text-sm font-black text-white hover:bg-sky-700 disabled:opacity-50">
                  {courtesySaving ? 'Saving…' : 'Grant courtesy plan'}
                </button>
              </div>

              {/* Actions Footer */}
              <div className="p-6 border-t border-slate-100 bg-slate-50/80 flex flex-wrap gap-3 items-center justify-between">
                <div>
                  <p className="text-[10px] font-black uppercase text-slate-400">Created on</p>
                  <p className="text-xs font-bold text-slate-700 mt-1 flex items-center gap-1">
                    <Clock size={12} />
                    {selectedAd.createdAt?.toDate ? format(selectedAd.createdAt.toDate(), 'dd MMM yyyy HH:mm') : 'Recently'}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {isCurrentlyArchived(selectedAd) && (
                    <button
                      onClick={() => handleRestoreArchivedAd(selectedAd)}
                      className="h-10 px-4 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-xs rounded-xl transition-all flex items-center gap-2"
                      title="Restore without changing plan, payment or expiry"
                    >
                      <RefreshCcw size={16} />
                      <span>Restore</span>
                    </button>
                  )}
                  {getAdPaymentClassification(selectedAd).type !== 'courtesy' && <button
                    onClick={() => handleResendPaymentEmail(selectedAd.id)}
                    disabled={resendingEmailId === selectedAd.id}
                    className="h-10 px-4 bg-sky-500 hover:bg-sky-600 text-white font-bold text-xs rounded-xl transition-all flex items-center gap-2 shadow-sm shadow-sky-100 disabled:opacity-50"
                    title="Reenviar E-mail de Recibo/Pagamento ao Anunciante"
                  >
                    {resendingEmailId === selectedAd.id ? (
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <MessageSquare size={16} />
                    )}
                    <span>Reenviar E-mail Pagamento</span>
                  </button>}
                  <button
                    onClick={() => {
                      setSelectedAd(null);
                      navigate(`/edit-ad/${selectedAd.id}`);
                    }}
                    className="h-10 px-4 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 font-bold text-xs rounded-xl transition-all flex items-center gap-2"
                    title="Edit Listing"
                  >
                    <Edit size={16} />
                    <span>Edit</span>
                  </button>
                  {!isPaidAd(selectedAd) && getAdPaymentClassification(selectedAd).type !== 'courtesy' && selectedAd.status === 'pending' && (
                    <button
                      onClick={() => openAssistedPayment(selectedAd)}
                      className="h-10 px-4 bg-cyan-50 hover:bg-cyan-100 text-cyan-700 border border-cyan-200 font-bold text-xs rounded-xl transition-all flex items-center gap-2"
                      title="Generate assisted Stripe payment link and QR code"
                    >
                      <CreditCard size={16} />
                      <span>Payment QR</span>
                    </button>
                  )}
                  {selectedAd.status === 'pending' && (
                    <>
                      <button
                        onClick={async () => {
                          const success = await handleAdAction(selectedAd.id, 'approved');
                          if (success) {
                            setSelectedAd(null);
                            alert('Listing approved successfully!');
                          }
                        }}
                        className="h-10 px-4 bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-xs rounded-xl transition-all flex items-center gap-2 shadow-sm shadow-emerald-100"
                      >
                        <CheckCircle size={16} />
                        <span>Approve</span>
                      </button>
                      <button
                        onClick={async () => {
                          const success = await handleAdAction(selectedAd.id, 'rejected');
                          if (success) {
                            setSelectedAd(null);
                            alert('Listing rejected successfully!');
                          }
                        }}
                        className="h-10 px-4 bg-red-50 hover:bg-red-100 text-red-600 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
                      >
                        <XCircle size={16} />
                        <span>Reject</span>
                      </button>
                    </>
                  )}
                  {selectedAd.isClaimableBusiness ? (
                    selectedAd.claimStatus === 'claimed' ? (
                      <span className="h-10 px-4 bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-xs rounded-xl flex items-center gap-2" title="Verified Owner">
                        <ShieldCheck size={16} className="text-emerald-600" />
                        <span>Verified Owner</span>
                      </span>
                    ) : (
                      <button
                        onClick={() => handleRemoveClaimable(selectedAd.id)}
                        disabled={claimActionLoading}
                        className="h-10 px-4 bg-amber-50 hover:bg-amber-100 text-amber-700 font-bold text-xs rounded-xl transition-all flex items-center gap-2 disabled:opacity-50"
                        title="Remove Claim Status"
                      >
                        <ShieldAlert size={16} />
                        <span>Remove Claim</span>
                      </button>
                    )
                  ) : (
                    <button
                      onClick={() => handleMakeClaimable(selectedAd.id)}
                      disabled={claimActionLoading}
                      className="h-10 px-4 bg-indigo-50 hover:bg-indigo-100 text-indigo-600 font-bold text-xs rounded-xl transition-all flex items-center gap-2 disabled:opacity-50"
                      title="Make Claimable Business"
                    >
                      <ShieldCheck size={16} />
                      <span>Make Claimable</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleToggleHideAd(selectedAd.id, selectedAd.isHidden)}
                    className={`h-10 px-4 font-bold text-xs rounded-xl transition-all flex items-center gap-2 border cursor-pointer ${
                      selectedAd.isHidden
                        ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 shadow-xs'
                        : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                    title={selectedAd.isHidden ? 'Anúncio em Standby (Oculto). Clique para tornar visível' : 'Anúncio Visível. Clique para colocar em Standby'}
                  >
                    <div className={`w-7 h-4 flex items-center rounded-full p-0.5 transition-colors ${selectedAd.isHidden ? 'bg-amber-600' : 'bg-slate-300'}`}>
                      <div className={`w-3 h-3 bg-white rounded-full shadow-md transform transition-transform ${selectedAd.isHidden ? 'translate-x-3' : 'translate-x-0'}`} />
                    </div>
                    <span>{selectedAd.isHidden ? 'Standby (Oculto)' : 'Ocultar (Standby)'}</span>
                  </button>

                  <button
                    onClick={() => handleDeleteAd(selectedAd.id)}
                    className="h-10 px-4 bg-red-50 hover:bg-red-600 hover:text-white text-red-600 font-bold text-xs rounded-xl transition-all flex items-center gap-1.5"
                    title="Permanently delete"
                  >
                    <Trash2 size={16} />
                    <span>Delete</span>
                  </button>
                  <button
                    onClick={() => setSelectedAd(null)}
                    className="h-10 px-4 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-xs rounded-xl transition-all"
                  >
                    Close
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
        {assistedPaymentAd && (
          <div className="fixed inset-0 z-[100] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
              <div className="p-5 border-b border-slate-100 flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-black text-slate-900">Generate Payment QR</h3>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{assistedPaymentAd.title}</p>
                  <p className="text-[10px] text-slate-400 font-mono mt-1">{assistedPaymentAd.id}</p>
                </div>
                <button
                  onClick={closeAssistedPayment}
                  className="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center"
                  title="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="p-5 space-y-4">
                {!assistedPaymentUrl ? (
                  <>
                    <div>
                      <label className="block text-xs font-black text-slate-700 uppercase tracking-wider mb-2">Choose plan</label>
                      <div className="grid grid-cols-1 gap-2">
                        {([
                          ['standard', 'Standard Listing', `£${assistedPlanPrices.standard.toFixed(2)}`],
                          ['featured', 'Featured Listing', `£${assistedPlanPrices.featured.toFixed(2)}`],
                          ['premium', 'Premium Featured', `£${assistedPlanPrices.premium.toFixed(2)}`],
                        ] as const).map(([value, label, price]) => (
                          <button
                            key={value}
                            type="button"
                            onClick={() => setAssistedPaymentPlan(value)}
                            className={`w-full p-3 rounded-xl border text-left flex items-center justify-between transition-all ${
                              assistedPaymentPlan === value
                                ? 'border-cyan-500 bg-cyan-50 ring-2 ring-cyan-100'
                                : 'border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            <span className="font-bold text-sm text-slate-800">{label}</span>
                            <span className="font-black text-sm text-slate-900">{price}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {assistedPaymentError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
                        {assistedPaymentError}
                      </div>
                    )}

                    <button
                      onClick={handleGenerateAssistedPayment}
                      disabled={assistedPaymentLoading}
                      className="w-full h-11 rounded-xl bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white font-black text-sm flex items-center justify-center gap-2"
                    >
                      {assistedPaymentLoading ? (
                        <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      ) : (
                        <CreditCard size={17} />
                      )}
                      <span>{assistedPaymentLoading ? 'Generating...' : 'Generate Stripe Payment'}</span>
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex justify-center py-2">
                      <div className="p-4 bg-white border border-slate-200 rounded-2xl shadow-sm">
                        <QRCodeSVG value={assistedPaymentUrl} size={210} level="M" includeMargin />
                      </div>
                    </div>

                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl break-all text-[11px] text-slate-600 font-mono select-all">
                      {assistedPaymentUrl}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        onClick={copyAssistedPaymentLink}
                        className="h-10 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center justify-center gap-2"
                      >
                        <Copy size={15} />
                        Copy Payment Link
                      </button>
                      <button
                        onClick={() => window.open(assistedPaymentUrl, '_blank', 'noopener,noreferrer')}
                        className="h-10 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center gap-2"
                      >
                        <ExternalLink size={15} />
                        Open Checkout
                      </button>
                    </div>

                    <button
                      onClick={shareAssistedPaymentWhatsApp}
                      className="w-full h-11 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-sm flex items-center justify-center gap-2"
                    >
                      <MessageCircle size={17} />
                      Share via WhatsApp
                    </button>

                    <button
                      onClick={() => {
                        setAssistedPaymentUrl('');
                        setAssistedPaymentError(null);
                      }}
                      className="w-full h-9 rounded-xl text-slate-500 hover:bg-slate-50 font-bold text-xs"
                    >
                      Generate another link
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default AdminAds;

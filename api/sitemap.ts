import { IncomingMessage, ServerResponse } from 'http';
import * as admin from 'firebase-admin';

// Helper interface for our dynamic parsing
interface VercelRequest extends IncomingMessage {
  query?: Record<string, string | string[]>;
}

function escapeXml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function generateSlug(title: string): string {
  if (!title) return '';
  return title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[-\s]+/g, '-');
}

export default async function handler(req: VercelRequest, res: ServerResponse) {
  console.log(`[DYNAMIC SITEMAP] Responding to sitemap.xml request.`);

  const projectId = 'navlink-489413';
  const firestoreDatabaseId = 'ai-studio-boatmarket-b1c69205-2a63-42a8-922c-14b64e4cb382';
  
  interface SitemapItem {
    loc: string;
    lastmod: string;
    changefreq: string;
    priority: string;
  }

  // Get current date formatted as YYYY-MM-DD
  const currentDateISO = new Date().toISOString();
  const currentDateStr = currentDateISO.split('T')[0];

  // Base static items
  const items: SitemapItem[] = [
    { loc: 'https://www.connectboat.co.uk/', lastmod: currentDateStr, changefreq: 'daily', priority: '1.0' },
    { loc: 'https://www.connectboat.co.uk/faq', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.8' },
    { loc: 'https://www.connectboat.co.uk/pricing', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.8' },
    { loc: 'https://www.connectboat.co.uk/boats-for-hire', lastmod: currentDateStr, changefreq: 'daily', priority: '0.9' },
    { loc: 'https://www.connectboat.co.uk/cheap-boats', lastmod: currentDateStr, changefreq: 'daily', priority: '0.8' },
    { loc: 'https://www.connectboat.co.uk/advertise', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.7' },
    { loc: 'https://www.connectboat.co.uk/brokers', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.7' },
    { loc: 'https://www.connectboat.co.uk/suggestions', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.6' },
    { loc: 'https://www.connectboat.co.uk/terms', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.5' },
    { loc: 'https://www.connectboat.co.uk/privacy', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.5' },
    { loc: 'https://www.connectboat.co.uk/cookie-policy', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.5' },
    { loc: 'https://www.connectboat.co.uk/events', lastmod: currentDateStr, changefreq: 'weekly', priority: '0.7' },
    { loc: 'https://www.connectboat.co.uk/links', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.4' },
    { loc: 'https://www.connectboat.co.uk/report', lastmod: currentDateStr, changefreq: 'monthly', priority: '0.3' }
  ];

  let ads: { id: string; title: string; lastmod: string }[] = [];

  // --- METHOD 1: Fetch via public Firestore runQuery REST API (POST) ---
  try {
    const firestoreRestUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${firestoreDatabaseId}/documents:runQuery`;
    console.log(`[DYNAMIC SITEMAP] Fetching approved ads via runQuery (POST) REST API: ${firestoreRestUrl}`);

    const runQueryBody = {
      structuredQuery: {
        from: [
          {
            collectionId: 'ads',
            allDescendants: false
          }
        ],
        // Read-only full collection scan: status/adStatus variants are filtered
        // below so sold listings remain eligible while drafts and hidden ads do not.
        limit: 5000
      }
    };
    
    const restRes = await fetch(firestoreRestUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(runQueryBody)
    });

    if (restRes.ok) {
      const data = await restRes.json();
      console.log(`[DYNAMIC SITEMAP] REST API response is array of size: ${Array.isArray(data) ? data.length : typeof data}`);
      
      if (Array.isArray(data)) {
        for (const result of data) {
          if (result && result.document) {
            const doc = result.document;
            const name = doc.name || '';
            const fields = doc.fields || {};
            const adId = name.split('/').pop() || '';
            const title = fields.title?.stringValue || '';
            const status = fields.status?.stringValue || '';
            const adStatus = fields.adStatus?.stringValue || '';
            const description = fields.description?.stringValue || '';
            const hidden = fields.isHidden?.booleanValue === true;
            const archived = fields.isArchived?.booleanValue === true;
            const deleted = fields.deleted?.booleanValue === true || fields.isDeleted?.booleanValue === true;
            const expirationDate = fields.expirationDate?.timestampValue;
            const isApprovedOrSold = status === 'approved' || status === 'active' || status === 'sold' || adStatus === 'sold';
            const isSold = status === 'sold' || adStatus === 'sold';
            const isExpired = status === 'expired' || adStatus === 'expired' || status === 'archived' || adStatus === 'archived';
            const hasUsefulContent = Boolean(description.trim() || fields.imageUrl?.stringValue || fields.images?.arrayValue?.values?.length);
            
            // Get lastmod date from createdAt or updatedAt timestamp
            let adDate = currentDateStr;
            const timestampValue = fields.createdAt?.timestampValue || fields.updatedAt?.timestampValue;
            if (timestampValue && typeof timestampValue === 'string') {
              adDate = timestampValue.split('T')[0];
            }
            
            const isPublic = isSold
              ? status === 'sold' || adStatus === 'sold'
              : isApprovedOrSold && !isExpired && (!expirationDate || new Date(expirationDate).getTime() > Date.now());

            if (adId && title && isPublic && !hidden && !archived && !deleted && hasUsefulContent) {
              ads.push({ id: adId, title, lastmod: adDate });
            }
          }
        }
        console.log(`[DYNAMIC SITEMAP] Successfully parsed ${ads.length} approved ads from Firestore REST API.`);
      }
    } else {
      const errorText = await restRes.text().catch(() => '');
      console.warn(`[DYNAMIC SITEMAP] REST API returned status code ${restRes.status}, error details: ${errorText}. Fallback to Firebase Admin SDK.`);
    }
  } catch (err) {
    console.error("[DYNAMIC SITEMAP] Error fetching from REST API:", err);
  }

  // --- METHOD 2 (FALLBACK): Fetch via Firebase Admin SDK ---
  if (ads.length === 0) {
    try {
      console.log(`[DYNAMIC SITEMAP] Fallback execution with SDK Firebase Admin...`);
      
      if (!admin.apps.length) {
        const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
        if (serviceAccountJson) {
          try {
            const serviceAccount = JSON.parse(serviceAccountJson);

            if (typeof serviceAccount.private_key === 'string') {
              serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, '\n');
            }

            admin.initializeApp({
              credential: admin.credential.cert(serviceAccount),
              projectId: projectId,
            });
          } catch (e) {
            admin.initializeApp({ projectId: projectId });
          }
        } else {
          admin.initializeApp({ projectId: projectId });
        }
      }

      const db = admin.firestore();
      if (firestoreDatabaseId) {
        try {
          db.settings({ databaseId: firestoreDatabaseId });
        } catch (settingsError) {
          console.warn('[DYNAMIC SITEMAP] Firestore database settings already initialised:', settingsError);
        }
      }

      const adsSnap = await db.collection('ads').limit(5000).get();
      adsSnap.forEach(adDoc => {
        const adData = adDoc.data();
        const status = adData?.status;
        const adStatus = adData?.adStatus;
        const isSold = status === 'sold' || adStatus === 'sold';
        const isApproved = status === 'approved' || status === 'active';
        const expirationDate = adData?.expirationDate?.toDate?.() || (adData?.expirationDate ? new Date(adData.expirationDate) : null);
        const useful = Boolean(adData?.description?.trim() || adData?.imageUrl || adData?.images?.length);
        const isPublic = isSold
          ? status === 'sold' || adStatus === 'sold'
          : isApproved && adData?.adStatus !== 'expired' && adData?.adStatus !== 'archived' && status !== 'expired' && status !== 'archived' && (!expirationDate || expirationDate > new Date());
        if (adData && isPublic && !adData.isHidden && !adData.isArchived && !adData.deleted && !adData.isDeleted &&
            useful) {
          let adDate = currentDateStr;
          if (adData.createdAt) {
            if (adData.createdAt.toDate && typeof adData.createdAt.toDate === 'function') {
              adDate = adData.createdAt.toDate().toISOString().split('T')[0];
            } else if (typeof adData.createdAt === 'string') {
              adDate = adData.createdAt.split('T')[0];
            } else if (adData.createdAt.seconds) {
              adDate = new Date(adData.createdAt.seconds * 1000).toISOString().split('T')[0];
            }
          }
          ads.push({
            id: adDoc.id,
            title: adData.title || '',
            lastmod: adDate
          });
        }
      });
      console.log(`[DYNAMIC SITEMAP] Successfully parsed ${ads.length} approved ads via Firebase Admin.`);
    } catch (err) {
      console.error("[DYNAMIC SITEMAP] Fallback Firebase Admin failed:", err);
    }
  }

  // Process and append ads to items list
  let adsCount = 0;
  for (const ad of ads) {
    const slug = generateSlug(ad.title);
    const loc = `https://www.connectboat.co.uk/anuncio/${slug ? `${slug}-` : ''}${ad.id}`;
    items.push({
      loc,
      lastmod: ad.lastmod,
      changefreq: 'weekly',
      priority: '0.7'
    });
    adsCount++;
  }
  console.log(`[DYNAMIC SITEMAP] Added ${adsCount} ad URLs to sitemap.`);

  // Construct XML response
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  xml += '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
  
  for (const item of items) {
    xml += '  <url>\n';
    xml += `    <loc>${escapeXml(item.loc)}</loc>\n`;
    xml += `    <lastmod>${escapeXml(item.lastmod)}</lastmod>\n`;
    xml += `    <changefreq>${escapeXml(item.changefreq)}</changefreq>\n`;
    xml += `    <priority>${escapeXml(item.priority)}</priority>\n`;
    xml += '  </url>\n';
  }
  
  xml += '</urlset>\n';

  res.writeHead(200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=600'
  });
  return res.end(xml);
}

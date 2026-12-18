import { IncomingMessage, ServerResponse } from 'http';
import * as admin from 'firebase-admin';
import { getAdUrl, isPubliclyIndexableAd } from '../src/utils.ts';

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
  let collectionReadSucceeded = false;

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
        collectionReadSucceeded = true;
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
            const hasUsefulContent = Boolean(description.trim() || fields.imageUrl?.stringValue || fields.images?.arrayValue?.values?.length);
            const isPublic = isPubliclyIndexableAd({
              status,
              adStatus,
              isHidden: fields.isHidden?.booleanValue === true,
              isArchived: fields.isArchived?.booleanValue === true,
              deleted: fields.deleted?.booleanValue === true,
              isDeleted: fields.isDeleted?.booleanValue === true,
              expirationDate: fields.expirationDate?.timestampValue,
            });

            // Prefer the most recent ad update timestamp for lastmod.
            let adDate = currentDateStr;
            const timestampValue = fields.updatedAt?.timestampValue || fields.createdAt?.timestampValue;
            if (timestampValue && typeof timestampValue === 'string') {
              adDate = timestampValue.split('T')[0];
            }

            if (adId && title && isPublic && hasUsefulContent) {
              ads.push({ id: adId, title, lastmod: adDate });
            }
          }
        }
        console.log(`[DYNAMIC SITEMAP] Successfully parsed ${ads.length} approved ads from Firestore REST API.`);
      } else {
        console.warn('[DYNAMIC SITEMAP] REST API returned an unexpected response; trying Firebase Admin SDK.');
      }
    } else {
      const errorText = await restRes.text().catch(() => '');
      console.warn(`[DYNAMIC SITEMAP] REST API returned status code ${restRes.status}, error details: ${errorText}. Fallback to Firebase Admin SDK.`);
    }
  } catch (err) {
    console.error("[DYNAMIC SITEMAP] Error fetching from REST API:", err);
  }

  // --- METHOD 2 (FALLBACK): Fetch via Firebase Admin SDK ---
  if (!collectionReadSucceeded) {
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
      collectionReadSucceeded = true;
      adsSnap.forEach(adDoc => {
        const adData = adDoc.data();
        const useful = Boolean(adData?.description?.trim() || adData?.imageUrl || adData?.images?.length);
        if (adData && isPubliclyIndexableAd(adData) && useful) {
          let adDate = currentDateStr;
          const timestamp = adData.updatedAt || adData.createdAt;
          if (timestamp) {
            if (timestamp.toDate && typeof timestamp.toDate === 'function') {
              adDate = timestamp.toDate().toISOString().split('T')[0];
            } else if (typeof timestamp === 'string') {
              adDate = timestamp.split('T')[0];
            } else if (timestamp.seconds) {
              adDate = new Date(timestamp.seconds * 1000).toISOString().split('T')[0];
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

  if (!collectionReadSucceeded) {
    res.writeHead(503, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': '30',
      'Cache-Control': 'no-store',
    });
    return res.end('Sitemap temporarily unavailable. Please retry shortly.');
  }

  // Process and append ads to items list
  let adsCount = 0;
  for (const ad of ads) {
    const loc = `https://www.connectboat.co.uk${getAdUrl({ id: ad.id, title: ad.title })}`;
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
